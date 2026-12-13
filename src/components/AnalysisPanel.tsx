import { useMemo } from 'react';
import type { Color } from 'chess.js';
import type { PvLine, SearchInfo } from '../engine/uci';
import { pvToSan, SIDE, sideToMove } from '../lib/board';
import { type EloChoice, levelLabel, type EloLevel } from '../lib/elo';
import { explainMistake, explainMove, uciToSanSafe } from '../lib/explain';
import { positionalReport } from '../lib/positional';
import { CLASS_INFO, confidence, describeScore, formatNodes, formatScore, type MoveVerdict, moverCp } from '../lib/score';
import { MOTIF_LABEL, positionTactics, pvMotifs } from '../lib/tactics';
import { Btn, Card, Chip, ScoreBadge } from './ui';

export type Mode = 'best' | 'elo' | 'tactical' | 'positional' | 'blunder' | 'full';
export const MODES: { id: Mode; label: string; icon: string; hint: string }[] = [
  { id: 'best', label: 'Best Move', icon: '★', hint: 'Najlepszy ruch silnika z uzasadnieniem' },
  { id: 'elo', label: 'ELO Mode', icon: '◎', hint: 'Ruch dobrany do wybranego poziomu' },
  { id: 'tactical', label: 'Tactical', icon: '⚔', hint: 'Maty, widełki, związania, odkryte ataki' },
  { id: 'positional', label: 'Positional', icon: '♟', hint: 'Struktura, aktywność, centrum, król' },
  { id: 'blunder', label: 'Blunder Detector', icon: '⚠', hint: 'Błędy w partii i lepsze ruchy' },
  { id: 'full', label: 'Full Analysis', icon: '∑', hint: 'Warianty obu stron, ocena, plan' },
];

export interface HistMove {
  san: string;
  uci: string;
  from: string;
  to: string;
  color: Color;
  fenBefore: string;
  fenAfter: string;
  by: 'user' | 'bot' | 'line';
}

interface Props {
  mode: Mode;
  fen: string;
  live: SearchInfo | null;
  threat: SearchInfo | null;
  targetDepth: number;
  engineName: string;
  terminal: string | null;
  eloLevel: EloLevel;
  eloChoice: EloChoice | null;
  onReroll: () => void;
  moves: HistMove[];
  cursor: number;
  verdicts: (MoveVerdict | null)[];
  cache: Record<string, SearchInfo>;
  reviewProgress: { done: number; total: number };
  onPlayLine: (fen: string, pv: string[], plies: number) => void;
  onJump: (cursor: number) => void;
}

export function AnalysisPanel(p: Props) {
  const live = p.live && p.live.fen === p.fen ? p.live : null;
  const top = live?.lines[0];
  const conf = confidence(live?.done ? live : live && live.depth >= 10 ? live : null);
  return (
    <div className="flex flex-col gap-3">
      <EngineHeader {...p} live={live} conf={conf} />
      {p.terminal ? null : (
        <>
          {p.mode === 'best' && <BestMoveView {...p} live={live} />}
          {p.mode === 'elo' && <EloView {...p} live={live} />}
          {p.mode === 'tactical' && <TacticalView {...p} live={live} />}
          {p.mode === 'positional' && <PositionalView {...p} live={live} />}
          {p.mode === 'full' && <FullView {...p} live={live} />}
        </>
      )}
      {p.mode === 'blunder' && <BlunderView {...p} live={live} />}
      {top && !p.terminal && p.mode !== 'full' && p.mode !== 'blunder' && <Continuation fen={p.fen} line={top} onPlayLine={p.onPlayLine} />}
    </div>
  );
}

function EngineHeader(p: Props & { conf: ReturnType<typeof confidence> }) {
  const live = p.live;
  const top = live?.lines[0];
  const running = live && !live.done;
  return (
    <Card>
      <div className="flex items-start justify-between gap-3 pt-3">
        <div>
          <div className="text-3xl font-bold tabular-nums text-white">{p.terminal ? '—' : top ? formatScore(top.score) : '…'}</div>
          <div className="text-sm text-zinc-400">{p.terminal ?? (top ? describeScore(top.score) : 'Analizuję pozycję…')}</div>
        </div>
        <div className="text-right text-xs text-zinc-400 leading-5">
          <div className="font-semibold text-zinc-300">{p.engineName}</div>
          <div>głębokość <b className="text-zinc-200">{live?.depth ?? 0}</b>/{p.targetDepth}{live?.seldepth ? ` (sel ${live.seldepth})` : ''}</div>
          <div>pozycji: <b className="text-zinc-200">{formatNodes(live?.nodes ?? 0)}</b></div>
          <div>{formatNodes(live?.nps ?? 0)}/s · {((live?.time ?? 0) / 1000).toFixed(1)} s</div>
        </div>
      </div>
      {running && (
        <div className="mt-2 h-1 overflow-hidden rounded bg-white/5">
          <div className="h-full bg-[#81b64c] transition-all" style={{ width: `${Math.min(100, ((live?.depth ?? 0) / p.targetDepth) * 100)}%` }} />
        </div>
      )}
      {!p.terminal && top && top.pv[0] && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-zinc-400">Najlepszy ruch:</span>
          <span className="rounded-md bg-[#81b64c]/20 px-2 py-0.5 font-bold text-[#a3d160]">{uciToSanSafe(p.fen, top.pv[0])}</span>
          {p.conf && (
            <span className="ml-auto text-xs text-zinc-400" title={`Szacunek heurystyczny: ${p.conf.parts.join(', ')}`}>
              pewność: <b className={p.conf.value >= 80 ? 'text-lime-400' : p.conf.value >= 55 ? 'text-yellow-300' : 'text-orange-400'}>{p.conf.label} ({p.conf.value}%)</b>
            </span>
          )}
        </div>
      )}
    </Card>
  );
}

function Lines({ fen, lines, onPlayLine, max = 5 }: { fen: string; lines: PvLine[]; onPlayLine: Props['onPlayLine']; max?: number }) {
  return (
    <div className="flex flex-col gap-1">
      {lines.slice(0, max).map((l, i) => {
        const { text } = pvToSan(fen, l.pv, 12);
        return (
          <button key={l.multipv} onClick={() => onPlayLine(fen, l.pv, 1)} title="Kliknij, aby zagrać pierwszy ruch wariantu"
            className={`flex items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition hover:bg-white/5 ${i === 0 ? 'bg-[#81b64c]/10' : ''}`}>
            <ScoreBadge score={l.score} />
            <span className="line-clamp-2 font-mono text-[12.5px] leading-5 text-zinc-300">{text}</span>
          </button>
        );
      })}
    </div>
  );
}

function Continuation({ fen, line, onPlayLine }: { fen: string; line: PvLine; onPlayLine: Props['onPlayLine'] }) {
  const { text, san } = pvToSan(fen, line.pv, 16);
  return (
    <Card title="Przewidywana kontynuacja" right={<Btn className="!px-2 !py-1 text-xs" onClick={() => onPlayLine(fen, line.pv, Math.min(san.length, 16))}>▶ Odtwórz na szachownicy</Btn>}>
      <p className="font-mono text-[13px] leading-6 text-zinc-300">{text}</p>
    </Card>
  );
}

function BestMoveView({ fen, live, onPlayLine }: Props) {
  const top = live?.lines[0];
  const reasons = useMemo(() => (top?.pv[0] && live?.done ? explainMove(fen, top.pv[0], live) : top?.pv[0] ? explainMove(fen, top.pv[0], null) : []), [fen, top?.pv[0], live?.done]);
  if (!top) return <Card title="Best Move"><p className="text-sm text-zinc-400">Silnik liczy…</p></Card>;
  return (
    <>
      <Card title="Uzasadnienie">
        <ul className="flex flex-col gap-1.5 text-sm text-zinc-200">
          {reasons.map((r, i) => <li key={i} className="flex gap-2"><span className="text-[#81b64c]">›</span>{r}</li>)}
        </ul>
      </Card>
      <Card title="Najlepsze warianty"><Lines fen={fen} lines={live!.lines} onPlayLine={onPlayLine} /></Card>
    </>
  );
}

function EloView({ fen, live, eloChoice, eloLevel, onReroll }: Props) {
  const choice = eloChoice && eloChoice.fen === fen && eloChoice.level === eloLevel ? eloChoice : null;
  const mover = sideToMove(fen);
  const best = live?.lines[0];
  const inFull = choice && live ? live.lines.find((l) => l.pv[0] === choice.uci) : undefined;
  const reasons = useMemo(() => (choice ? explainMove(fen, choice.uci, live?.done ? live : null) : []), [choice?.uci, fen, live?.done]);
  const methodChip = choice?.profile.method === 'human-model'
    ? <Chip color="#5b3f8a">SYMULACJA poziomu</Chip>
    : choice?.profile.method === 'uci-limit' ? <Chip color="#2f5d8a">Stockfish UCI_Elo</Chip> : <Chip color="#45753c">Pełna siła</Chip>;
  return (
    <Card title={`Ruch na poziomie ${levelLabel(eloLevel)} ELO`} right={<Btn className="!px-2 !py-1 text-xs" onClick={onReroll} title="Wylosuj ponownie (ruch jest losowany zgodnie z modelem poziomu)">⟳ Losuj</Btn>}>
      {!choice ? <p className="text-sm text-zinc-400">Dobieram ruch dla poziomu {levelLabel(eloLevel)}…</p> : (
        <div className="flex flex-col gap-3 fade-in">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-sky-500/20 px-2.5 py-1 text-lg font-bold text-sky-300">{choice.san}</span>
            {methodChip}
            {choice.roll === 'glance' && <Chip color="#5b3f8a">„na oko” – 1 ruch do przodu</Chip>}
            {choice.roll === 'model' && <Chip color="#2f5d8a">płytkie liczenie</Chip>}
            {choice.missed.map((m) => <Chip key={m} color="#7a2a20">{m}</Chip>)}
            {choice.roll === 'mate' && <Chip color="#45753c">widzi mata</Chip>}
          </div>
          <p className="text-xs leading-5 text-zinc-400">{choice.profile.description}</p>
          {best && (
            <div className="rounded-lg bg-black/20 p-2.5 text-sm">
              {best.pv[0] === choice.uci ? (
                <span className="text-lime-400">To także najlepszy ruch pełnego silnika.</span>
              ) : inFull ? (
                <span>Według pełnej analizy: <ScoreBadge score={inFull.score} /> – strata <b className="text-orange-300">{Math.round(moverCp(best.score, mover) - moverCp(inFull.score, mover))} cp</b> względem {uciToSanSafe(fen, best.pv[0])}.</span>
              ) : (
                <span className="text-zinc-300">Najlepszy ruch silnika to <b>{uciToSanSafe(fen, best.pv[0])}</b> ({formatScore(best.score)}); wybrany ruch jest poza top {live?.lines.length} wariantów pełnej analizy.</span>
              )}
            </div>
          )}
          <ul className="flex flex-col gap-1 text-sm text-zinc-200">
            {reasons.slice(0, 4).map((r, i) => <li key={i} className="flex gap-2"><span className="text-sky-400">›</span>{r}</li>)}
          </ul>
          {choice.candidates.length > 0 && (
            <div>
              <div className="mb-1 text-xs font-semibold uppercase text-zinc-500">Szansa wyboru ruchu (wszystkie tryby razem)</div>
              <div className="flex flex-col gap-1">
                {choice.candidates.slice(0, 8).map((c) => (
                  <div key={c.uci} className="grid grid-cols-[56px_1fr_70px_44px] items-center gap-2 text-xs">
                    <span className={`font-bold ${c.uci === choice.uci ? 'text-sky-300' : 'text-zinc-300'}`}>{c.san}</span>
                    <div className="h-2 overflow-hidden rounded bg-white/5"><div className="h-full bg-sky-500/70" style={{ width: `${Math.max(2, c.prob * 100)}%` }} /></div>
                    <span className="text-zinc-400">{c.loss === null ? '' : `strata ${Math.round(c.loss)}`}</span>
                    <span className="text-right text-zinc-300">{(c.prob * 100).toFixed(0)}%</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function MotifChips({ kinds }: { kinds: string[] }) {
  return <div className="flex flex-wrap gap-1">{[...new Set(kinds)].map((k) => <Chip key={k} color="#4a3b22" text="#f7c631">{k}</Chip>)}</div>;
}

function TacticalView({ fen, live, threat, onPlayLine }: Props) {
  const lines = live?.lines ?? [];
  const now = useMemo(() => positionTactics(fen), [fen]);
  const lineMotifs = useMemo(() => lines.map((l) => pvMotifs(fen, l.pv, 7)), [fen, live?.done, lines.length]);
  const tf = threat && threat.lines[0] ? threat : null;
  return (
    <>
      <Card title="Motywy taktyczne w wariantach">
        {!lines.length && <p className="text-sm text-zinc-400">Silnik liczy…</p>}
        <div className="flex flex-col gap-3">
          {lines.map((l, i) => {
            const ms = lineMotifs[i] ?? [];
            const { text } = pvToSan(fen, l.pv, 8);
            const mate = l.score.type === 'mate';
            return (
              <div key={l.multipv} className="rounded-lg bg-black/20 p-2.5">
                <button className="flex w-full items-start gap-2 text-left" onClick={() => onPlayLine(fen, l.pv, 1)}>
                  <ScoreBadge score={l.score} />
                  <span className="font-mono text-[12.5px] text-zinc-300">{text}</span>
                </button>
                {mate && <div className="mt-1.5 text-sm font-semibold text-red-400">Wymuszony mat w {Math.abs(l.score.value)}!</div>}
                {ms.length ? (
                  <div className="mt-2 flex flex-col gap-1">
                    <MotifChips kinds={ms.map((m) => MOTIF_LABEL[m.kind])} />
                    <ul className="mt-1 text-xs leading-5 text-zinc-300">
                      {ms.filter((m) => m.kind !== 'castle').slice(0, 6).map((m, j) => <li key={j}><b className="text-zinc-100">{m.san}</b> <span className="text-zinc-500">({SIDE(m.side).toLowerCase()})</span>: {m.text}</li>)}
                    </ul>
                  </div>
                ) : <div className="mt-1 text-xs text-zinc-500">Brak wyraźnych motywów – ruch pozycyjny.</div>}
              </div>
            );
          })}
        </div>
      </Card>
      <Card title="Stan taktyczny pozycji">
        <ul className="flex flex-col gap-1 text-sm text-zinc-300">
          {now.length ? now.map((t, i) => <li key={i} className="flex gap-2"><span className="text-orange-400">!</span>{t.text}</li>) : <li className="text-zinc-500">Brak wiszących i związanych figur.</li>}
          {tf && tf.lines[0].pv[0] && (
            <li className="mt-1 flex gap-2 rounded bg-orange-500/10 p-2">
              <span className="text-orange-400">⚡</span>
              <span>Zagrożenie: gdyby {SIDE(sideToMove(tf.fen)).toLowerCase()} były na ruchu, zagrałyby <b>{uciToSanSafe(tf.fen, tf.lines[0].pv[0])}</b> ({formatScore(tf.lines[0].score)}).</span>
            </li>
          )}
        </ul>
      </Card>
    </>
  );
}

function PositionalView({ fen, live }: Props) {
  const rep = useMemo(() => positionalReport(fen), [fen]);
  const stm = sideToMove(fen);
  const rows: [string, (s: typeof rep.w) => string][] = [
    ['Materiał', (s) => String(s.material)],
    ['Ruchliwość figur', (s) => String(s.mobility)],
    ['Kontrola centrum', (s) => `${s.centerControl} (+${s.centerOccupancy} zajęte)`],
    ['Przestrzeń', (s) => String(s.space)],
    ['Rozwinięte lekkie', (s) => String(s.developed)],
    ['Wolne piony', (s) => s.passed.join(' ') || '—'],
    ['Izolowane / zdublowane', (s) => `${s.isolated.join(',') || '—'} / ${s.doubled.join(',') || '—'}`],
    ['Wyspy pionków', (s) => String(s.islands)],
    ['Osłona króla', (s) => `${s.kingShield}/3, ataki: ${s.kingZoneAttacks}${s.castled ? ', po roszadzie' : ''}`],
    ['Para gońców', (s) => (s.bishopPair ? 'tak' : 'nie')],
    ['Wieże na liniach', (s) => s.openFileRooks.join(', ') || '—'],
  ];
  return (
    <>
      <Card title={`Ocena strategiczna · ${rep.phase}`}>
        <div className="flex flex-col gap-1.5 text-sm">
          {rep.verdicts.map((v) => (
            <div key={v.category} className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">{v.category}</span>
              <span className={`text-right ${v.leader === 'w' ? 'text-zinc-100' : v.leader === 'b' ? 'text-zinc-300' : 'text-zinc-500'}`}>
                {v.leader && <span className={`mr-1.5 inline-block h-2.5 w-2.5 rounded-full ${v.leader === 'w' ? 'bg-white' : 'bg-zinc-900 ring-1 ring-zinc-500'}`} />}
                {v.text}
              </span>
            </div>
          ))}
        </div>
      </Card>
      <Card title="Plan strategiczny">
        {(['w', 'b'] as Color[]).sort((a) => (a === stm ? -1 : 1)).map((c) => (
          <div key={c} className="mb-2">
            <div className="mb-1 text-sm font-semibold text-zinc-200">{SIDE(c)}{c === stm ? ' (na ruchu)' : ''}</div>
            <ul className="flex flex-col gap-1 text-sm text-zinc-300">
              {rep.plan[c].slice(0, 4).map((t, i) => <li key={i} className="flex gap-2"><span className="text-[#81b64c]">›</span>{t}</li>)}
            </ul>
          </div>
        ))}
        {live?.lines[0] && <p className="mt-2 text-xs text-zinc-500">Silnik potwierdza ocenę: {describeScore(live.lines[0].score)} ({formatScore(live.lines[0].score)}).</p>}
      </Card>
      <Card title="Cechy pozycji">
        <table className="w-full text-xs">
          <thead><tr className="text-zinc-500"><th className="text-left font-medium py-1">cecha</th><th className="text-right font-medium">Białe</th><th className="text-right font-medium">Czarne</th></tr></thead>
          <tbody>
            {rows.map(([k, f]) => (
              <tr key={k} className="border-t border-white/5"><td className="py-1 text-zinc-400">{k}</td><td className="text-right text-zinc-200">{f(rep.w)}</td><td className="text-right text-zinc-200">{f(rep.b)}</td></tr>
            ))}
          </tbody>
        </table>
        {rep.openFiles.length > 0 && <p className="mt-2 text-xs text-zinc-400">Otwarte linie: {rep.openFiles.join(', ')}</p>}
      </Card>
    </>
  );
}

function FullView({ fen, live, threat, onPlayLine }: Props) {
  const stm = sideToMove(fen);
  const rep = useMemo(() => positionalReport(fen), [fen]);
  const top = live?.lines[0];
  const motifs = useMemo(() => (top ? pvMotifs(fen, top.pv, 8) : []), [fen, live?.done]);
  const tl = threat?.lines[0];
  return (
    <>
      <Card title={`Warianty – ${SIDE(stm).toLowerCase()} na ruchu`}>
        {live ? <Lines fen={fen} lines={live.lines} onPlayLine={onPlayLine} /> : <p className="text-sm text-zinc-400">Silnik liczy…</p>}
      </Card>
      <Card title={`Najlepsze dla przeciwnika (${SIDE(stm === 'w' ? 'b' : 'w').toLowerCase()})`}>
        {tl && threat ? (
          <div className="text-sm text-zinc-300">
            <p className="mb-1.5 text-xs text-zinc-500">Gdyby przeciwnik mógł zagrać teraz (ruch zerowy) – to jego główna groźba:</p>
            <div className="flex items-start gap-2"><ScoreBadge score={tl.score} /><span className="font-mono text-[12.5px]">{pvToSan(threat.fen, tl.pv, 8).text}</span></div>
          </div>
        ) : <p className="text-sm text-zinc-500">{live?.done ? 'Brak (strona na ruchu jest w szachu albo trwa liczenie).' : 'Czekam na główną analizę…'}</p>}
      </Card>
      {top && (
        <Card title="Przewidywana kontynuacja" right={<Btn className="!px-2 !py-1 text-xs" onClick={() => onPlayLine(fen, top.pv, Math.min(top.pv.length, 16))}>▶ Odtwórz</Btn>}>
          <p className="font-mono text-[13px] leading-6 text-zinc-300">{pvToSan(fen, top.pv, 20).text}</p>
          {motifs.length > 0 && <div className="mt-2"><MotifChips kinds={motifs.map((m) => MOTIF_LABEL[m.kind])} /></div>}
        </Card>
      )}
      <Card title="Plan">
        <ul className="flex flex-col gap-1 text-sm text-zinc-300">
          {rep.plan[stm].slice(0, 3).map((t, i) => <li key={i} className="flex gap-2"><span className="text-[#81b64c]">›</span>{t}</li>)}
        </ul>
      </Card>
    </>
  );
}

function accuracyOf(drops: number[]) {
  if (!drops.length) return null;
  const acc = drops.map((d) => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * d) - 3.1669)));
  return acc.reduce((a, b) => a + b, 0) / acc.length;
}

function BlunderView({ moves, cursor, verdicts, cache, reviewProgress, onJump, fen }: Props) {
  const idx = cursor - 1;
  const last = idx >= 0 ? moves[idx] : null;
  const v = idx >= 0 ? verdicts[idx] : null;
  const before = last ? cache[last.fenBefore] : undefined;
  const afterInfo = last ? cache[last.fenAfter] ?? null : null;
  const reasons = useMemo(() => {
    if (!last || !v || !before) return [];
    if (['inaccuracy', 'miss', 'mistake', 'blunder'].includes(v.cls)) return explainMistake(last.fenBefore, last.uci, before, afterInfo, v.evalAfter);
    return explainMove(last.fenBefore, last.uci, before).slice(0, 3);
  }, [last?.uci, last?.fenBefore, v?.cls, before?.depth, afterInfo?.depth]);

  const summary = useMemo(() => {
    const s: Record<Color, { drops: number[]; counts: Record<string, number> }> = { w: { drops: [], counts: {} }, b: { drops: [], counts: {} } };
    verdicts.forEach((vv, i) => {
      if (!vv) return;
      const c = moves[i].color;
      s[c].drops.push(vv.winDrop);
      s[c].counts[vv.cls] = (s[c].counts[vv.cls] ?? 0) + 1;
    });
    return s;
  }, [verdicts, moves]);
  const errors = verdicts.map((vv, i) => ({ vv, i })).filter(({ vv }) => vv && ['inaccuracy', 'miss', 'mistake', 'blunder'].includes(vv.cls));

  return (
    <>
      <Card title="Ostatni ruch">
        {!last ? <p className="text-sm text-zinc-400">Zagraj ruch lub wczytaj partię – każdy ruch zostanie oceniony przez silnik.</p> : !v ? (
          <p className="text-sm text-zinc-400">Oceniam ruch {last.san}…</p>
        ) : (
          <div className="fade-in">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="text-lg font-bold text-white">{Math.floor(idx / 2) + 1}{last.color === 'w' ? '.' : '…'} {last.san}</span>
              <Chip color={CLASS_INFO[v.cls].color} text="#111">{CLASS_INFO[v.cls].symbol} {CLASS_INFO[v.cls].label}</Chip>
              <span className="text-xs text-zinc-400">spadek szans: {v.winDrop.toFixed(1)} pp · {Math.round(v.cpLoss)} cp</span>
            </div>
            <ul className="flex flex-col gap-1.5 text-sm text-zinc-200">
              {reasons.map((r, i) => <li key={i} className="flex gap-2"><span style={{ color: CLASS_INFO[v.cls].color }}>›</span>{r}</li>)}
            </ul>
          </div>
        )}
      </Card>
      <Card title="Przegląd partii" right={<span className="text-xs normal-case text-zinc-500">{reviewProgress.done}/{reviewProgress.total} pozycji</span>}>
        <div className="grid grid-cols-2 gap-3 text-sm">
          {(['w', 'b'] as Color[]).map((c) => {
            const acc = accuracyOf(summary[c].drops);
            return (
              <div key={c} className="rounded-lg bg-black/20 p-2.5">
                <div className="font-semibold text-zinc-200">{SIDE(c)}</div>
                <div className="text-2xl font-bold text-white">{acc === null ? '—' : acc.toFixed(1) + '%'}</div>
                <div className="text-[11px] text-zinc-500 mb-1">dokładność</div>
                {(['blunder', 'mistake', 'miss', 'inaccuracy', 'best'] as const).map((k) => (
                  <div key={k} className="flex justify-between text-xs"><span style={{ color: CLASS_INFO[k].color }}>{CLASS_INFO[k].label}</span><span>{summary[c].counts[k] ?? 0}</span></div>
                ))}
              </div>
            );
          })}
        </div>
        {errors.length > 0 && (
          <div className="mt-3 flex flex-col gap-1">
            {errors.map(({ vv, i }) => (
              <button key={i} onClick={() => onJump(i + 1)} className="flex items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-white/5">
                <span className="w-5 text-center font-bold" style={{ color: CLASS_INFO[vv!.cls].color }}>{CLASS_INFO[vv!.cls].symbol}</span>
                <span className="text-zinc-200">{Math.floor(i / 2) + 1}{moves[i].color === 'w' ? '.' : '…'} {moves[i].san}</span>
                <span className="ml-auto text-xs text-zinc-500">lepsze: {vv!.bestUci ? uciToSanSafe(moves[i].fenBefore, vv!.bestUci) : '—'}</span>
              </button>
            ))}
          </div>
        )}
        {fen && !moves.length && <p className="mt-2 text-xs text-zinc-500">Brak ruchów w historii.</p>}
      </Card>
    </>
  );
}
