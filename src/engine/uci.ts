// Komunikacja z Stockfishem (WebAssembly) przez protokół UCI w Web Workerze.
// Każdy silnik ma kolejkę zadań: kolejne wyszukiwanie startuje dopiero po "bestmove" poprzedniego.

export type Score = { type: 'cp' | 'mate'; value: number }; // zawsze z perspektywy BIAŁYCH

export interface PvLine {
  multipv: number;
  depth: number;
  score: Score;
  pv: string[];
}

export interface SearchInfo {
  fen: string;
  depth: number;
  seldepth: number;
  nodes: number;
  nps: number;
  time: number;
  lines: PvLine[];
  bestmove?: string;
  bestHistory: string[]; // najlepszy ruch na kolejnych głębokościach (do oceny stabilności)
  aborted?: boolean;
  limitElo?: number | null;
  done?: boolean;
}

export interface SearchParams {
  fen: string;
  depth?: number;
  movetime?: number;
  multipv?: number;
  limitElo?: number | null;
  onUpdate?: (info: SearchInfo) => void;
  signal?: AbortSignal;
}

export const ENGINE_URL = `${import.meta.env.BASE_URL}engine/stockfish-19-lite-single.js`;

export class UciEngine {
  private worker: Worker;
  private listeners = new Set<(line: string) => void>();
  private chain: Promise<unknown> = Promise.resolve();
  ready: Promise<void>;
  name = 'Stockfish';
  eloMin = 1320;
  eloMax = 3190;
  hasLimitStrength = false;

  private label: string;
  private hashMb: number;

  constructor(label: string, hashMb = 32) {
    this.label = label;
    this.hashMb = hashMb;
    this.worker = new Worker(ENGINE_URL);
    this.worker.onmessage = (e: MessageEvent) => {
      const text = typeof e.data === 'string' ? e.data : String(e.data);
      for (const line of text.split('\n')) {
        const l = line.trim();
        if (l) this.listeners.forEach((fn) => fn(l));
      }
    };
    this.worker.onerror = (e) => console.error(`[${this.label}] worker error`, e);
    this.ready = this.init();
  }

  private on(fn: (line: string) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private send(cmd: string) {
    this.worker.postMessage(cmd);
  }

  private waitFor(pred: (l: string) => boolean): Promise<string> {
    return new Promise((resolve) => {
      const off = this.on((l) => {
        if (pred(l)) {
          off();
          resolve(l);
        }
      });
    });
  }

  private async init() {
    const opts: string[] = [];
    const off = this.on((l) => {
      if (l.startsWith('option name')) opts.push(l);
      if (l.startsWith('id name')) this.name = l.slice(8);
    });
    const ok = this.waitFor((l) => l === 'uciok');
    this.send('uci');
    await ok;
    off();
    const elo = opts.find((o) => o.startsWith('option name UCI_Elo '));
    if (elo) {
      const min = /min (\d+)/.exec(elo);
      const max = /max (\d+)/.exec(elo);
      if (min) this.eloMin = +min[1];
      if (max) this.eloMax = +max[1];
    }
    this.hasLimitStrength = opts.some((o) => o.startsWith('option name UCI_LimitStrength'));
    this.send(`setoption name Hash value ${this.hashMb}`);
    await this.isReady();
  }

  private isReady() {
    const p = this.waitFor((l) => l === 'readyok');
    this.send('isready');
    return p;
  }

  search(p: SearchParams): Promise<SearchInfo> {
    const run = async (): Promise<SearchInfo> => {
      await this.ready;
      const info: SearchInfo = {
        fen: p.fen, depth: 0, seldepth: 0, nodes: 0, nps: 0, time: 0, lines: [], bestHistory: [],
        limitElo: p.limitElo ?? null,
      };
      if (p.signal?.aborted) return { ...info, aborted: true, done: true };
      const mpv = Math.max(1, p.multipv ?? 1);
      this.send(`setoption name MultiPV value ${mpv}`);
      if (this.hasLimitStrength) {
        if (p.limitElo) {
          const elo = Math.max(this.eloMin, Math.min(this.eloMax, p.limitElo));
          this.send('setoption name UCI_LimitStrength value true');
          this.send(`setoption name UCI_Elo value ${elo}`);
        } else {
          this.send('setoption name UCI_LimitStrength value false');
        }
      }
      await this.isReady();
      if (p.signal?.aborted) return { ...info, aborted: true, done: true };
      this.send(`position fen ${p.fen}`);
      const whiteToMove = p.fen.split(' ')[1] !== 'b';
      const byPv = new Map<number, PvLine>();
      let lastEmit = 0;

      return new Promise<SearchInfo>((resolve) => {
        const onAbort = () => this.send('stop');
        p.signal?.addEventListener('abort', onAbort);
        const snapshot = (): SearchInfo => ({
          ...info,
          lines: [...byPv.values()].filter((l) => l.multipv <= mpv).sort((a, b) => a.multipv - b.multipv),
          bestHistory: [...info.bestHistory],
        });
        const off = this.on((line) => {
          if (line.startsWith('info ')) {
            const t = line.split(' ');
            let mp = 1, depth = 0, score: Score | null = null, bound = false, pv: string[] | null = null;
            for (let i = 1; i < t.length; i++) {
              switch (t[i]) {
                case 'depth': depth = +t[++i]; break;
                case 'seldepth': info.seldepth = Math.max(info.seldepth, +t[++i]); break;
                case 'multipv': mp = +t[++i]; break;
                case 'nodes': info.nodes = +t[++i]; break;
                case 'nps': info.nps = +t[++i]; break;
                case 'time': info.time = +t[++i]; break;
                case 'lowerbound': case 'upperbound': bound = true; break;
                case 'score': {
                  const type = t[++i] as 'cp' | 'mate';
                  const v = +t[++i];
                  score = { type, value: whiteToMove ? v : -v };
                  break;
                }
                case 'pv': pv = t.slice(i + 1); i = t.length; break;
                case 'string': i = t.length; break;
              }
            }
            if (score && pv && pv.length && !bound) {
              byPv.set(mp, { multipv: mp, depth, score, pv });
              if (mp === 1) {
                if (depth > info.depth) info.bestHistory.push(pv[0]);
                else if (info.bestHistory.length) info.bestHistory[info.bestHistory.length - 1] = pv[0];
                info.depth = Math.max(info.depth, depth);
              }
              const now = performance.now();
              if (p.onUpdate && now - lastEmit > 120) {
                lastEmit = now;
                p.onUpdate(snapshot());
              }
            }
          } else if (line.startsWith('bestmove')) {
            off();
            p.signal?.removeEventListener('abort', onAbort);
            const bm = line.split(' ')[1];
            info.bestmove = bm && bm !== '(none)' ? bm : undefined;
            info.aborted = !!p.signal?.aborted;
            info.done = true;
            const out = snapshot();
            p.onUpdate?.(out);
            resolve(out);
          }
        });
        if (p.movetime) this.send(`go movetime ${p.movetime}`);
        else this.send(`go depth ${p.depth ?? 16}`);
      });
    };
    const job = this.chain.then(run, run);
    this.chain = job.catch(() => undefined);
    return job;
  }
}

let engines: { analysis: UciEngine; review: UciEngine; bot: UciEngine } | null = null;

/** Trzy niezależne instancje: analiza na żywo, przegląd partii (klasyfikacja ruchów), bot ELO. */
export function getEngines() {
  if (!engines) {
    engines = {
      analysis: new UciEngine('analysis', 64),
      review: new UciEngine('review', 16),
      bot: new UciEngine('bot', 16),
    };
  }
  return engines;
}
