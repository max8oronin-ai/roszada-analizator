// System poziomów ELO.
//  • 400–1600: Stockfish nie schodzi poniżej ~1320 ELO, a tuż powyżej gra nieludzko, więc stosujemy własny model człowieka.
//    Gracz patrzy TYLKO na jeden ruch "na oko": czy coś bije, czy pole jest bezpieczne, czy jego figura
//    jest atakowana. Każde z tych sprawdzeń robi z pewnym prawdopodobieństwem (zależnym od ELO), a dalekich
//    kombinacji i ataków na kilka ruchów nie widzi wcale. Od 600 ELO część ruchów to płytkie liczenie Stockfisha.
//  • 1800–2800: natywne ograniczenie siły Stockfisha (UCI_LimitStrength + UCI_Elo).
//  • MAX: pełna siła, bez ograniczeń.
import { Chess } from 'chess.js';
import type { SearchInfo, UciEngine } from '../engine/uci';
import { attackers, gridFromFen, hangingPieces, other, sideToMove, sqIdx, uciToSan, VALUE } from './board';
import { moverCp } from './score';

export type EloLevel = number | 'MAX';
export const ELO_LEVELS: EloLevel[] = [400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500, 2800, 'MAX'];

export interface EloProfile {
  level: EloLevel;
  method: 'human-model' | 'uci-limit' | 'full';
  thinkChance: number; // szansa, że ruch jest wybrany płytkim liczeniem Stockfisha (reszta: "na oko")
  depth: number; // głębokość tego liczenia
  temperature: number; // cp – rozrzut wyboru przy liczeniu
  noticeCapture: number; // szansa zauważenia zwykłego bicia (wymiany)
  seeFree: number; // szansa zauważenia DARMOWEJ figury (niebronionej lub droższej od bijącej)
  farVision: number; // mnożnik dla bić z daleka (goniec/wieża/hetman o 3+ pola)
  checkSafety: number; // szansa sprawdzenia, czy pole docelowe jest bezpieczne
  seeThreats: number; // szansa zauważenia, że własna figura jest atakowana
  seeMate: number; // szansa zauważenia mata w 1
  noise: number; // cp – przypadkowość wyboru "na oko"
  habits: number;
  movetime?: number;
  description: string;
}

type HumanParams = Omit<EloProfile, 'level' | 'method' | 'description' | 'movetime'>;
/** Do tego poziomu gra model człowieka. UCI_Elo=1400 przegrywało w testach z modelem 1200 i przegapiało darmowe figury. */
const HUMAN_MAX = 1600;
/** Wartość UCI_Elo dla poziomów z natywnym ograniczeniem – podniesiona, bo w testach UCI_Elo=1800 przegrywało z modelem 1600. */
const UCI_FOR: Record<number, number> = { 1800: 2450, 2000: 2600, 2200: 2750, 2500: 2950, 2800: 3150 };
export const uciEloFor = (level: number) => UCI_FOR[level] ?? level;
const HUMAN: Record<number, HumanParams> = {
  400: { thinkChance: 0, depth: 1, temperature: 150, noticeCapture: 0.6, seeFree: 0.75, farVision: 0.7, checkSafety: 0.3, seeThreats: 0.3, seeMate: 0.3, noise: 80, habits: 1 },
  600: { thinkChance: 0.1, depth: 1, temperature: 80, noticeCapture: 0.72, seeFree: 0.87, farVision: 0.82, checkSafety: 0.6, seeThreats: 0.58, seeMate: 0.5, noise: 58, habits: 1 },
  800: { thinkChance: 0.32, depth: 2, temperature: 52, noticeCapture: 0.86, seeFree: 0.95, farVision: 0.92, checkSafety: 0.8, seeThreats: 0.77, seeMate: 0.8, noise: 42, habits: 0.8 },
  1000: { thinkChance: 0.5, depth: 2, temperature: 38, noticeCapture: 0.93, seeFree: 0.98, farVision: 0.96, checkSafety: 0.9, seeThreats: 0.88, seeMate: 0.92, noise: 34, habits: 0.6 },
  1200: { thinkChance: 0.75, depth: 3, temperature: 30, noticeCapture: 0.97, seeFree: 0.995, farVision: 0.985, checkSafety: 0.95, seeThreats: 0.94, seeMate: 0.97, noise: 28, habits: 0.4 },
  1400: { thinkChance: 0.88, depth: 4, temperature: 26, noticeCapture: 0.99, seeFree: 1, farVision: 0.99, checkSafety: 0.97, seeThreats: 0.97, seeMate: 1, noise: 25, habits: 0.3 },
  1600: { thinkChance: 0.94, depth: 5, temperature: 25, noticeCapture: 1, seeFree: 1, farVision: 1, checkSafety: 0.99, seeThreats: 0.99, seeMate: 1, noise: 20, habits: 0.2 },
  // poniżej: tylko gdy silnik nie obsługuje UCI_Elo
  1800: { thinkChance: 0.88, depth: 8, temperature: 22, noticeCapture: 1, seeFree: 1, farVision: 1, checkSafety: 0.97, seeThreats: 0.96, seeMate: 1, noise: 25, habits: 0 },
  2000: { thinkChance: 0.94, depth: 10, temperature: 15, noticeCapture: 1, seeFree: 1, farVision: 1, checkSafety: 1, seeThreats: 1, seeMate: 1, noise: 20, habits: 0 },
  2200: { thinkChance: 1, depth: 12, temperature: 10, noticeCapture: 1, seeFree: 1, farVision: 1, checkSafety: 1, seeThreats: 1, seeMate: 1, noise: 10, habits: 0 },
  2500: { thinkChance: 1, depth: 14, temperature: 5, noticeCapture: 1, seeFree: 1, farVision: 1, checkSafety: 1, seeThreats: 1, seeMate: 1, noise: 5, habits: 0 },
  2800: { thinkChance: 1, depth: 16, temperature: 2, noticeCapture: 1, seeFree: 1, farVision: 1, checkSafety: 1, seeThreats: 1, seeMate: 1, noise: 2, habits: 0 },
};

export function eloProfile(level: EloLevel, engineEloMin = 1320, hasLimit = true): EloProfile {
  const zero: HumanParams = { thinkChance: 1, depth: 0, temperature: 0, noticeCapture: 1, seeFree: 1, farVision: 1, checkSafety: 1, seeThreats: 1, seeMate: 1, noise: 0, habits: 0 };
  if (level === 'MAX') {
    return { level, method: 'full', ...zero, description: 'Pełna siła Stockfisha – zawsze najlepszy ruch na zadanej głębokości.' };
  }
  if (level > HUMAN_MAX && level >= engineEloMin && hasLimit) {
    const movetime = Math.round(250 + ((level - 1400) / 1400) * 900);
    return {
      level, method: 'uci-limit', ...zero, movetime,
      description: `Natywne ograniczenie siły Stockfisha: UCI_LimitStrength=true, UCI_Elo=${uciEloFor(level)}, czas ${movetime} ms na ruch.`,
    };
  }
  const p = HUMAN[level];
  const pct = (x: number) => Math.round(x * 100);
  return {
    level, method: 'human-model', ...p,
    description: `Model człowieka: patrzy tylko jeden ruch do przodu, nie widzi dalekich ataków ani kombinacji. ` +
      `Zauważa darmową figurę w ${pct(p.seeFree)}% przypadków (z daleka w ${pct(p.seeFree * p.farVision)}%), sprawdza, czy pole jest bezpieczne, w ${pct(p.checkSafety)}%, ` +
      `widzi atak na swoją figurę w ${pct(p.seeThreats)}%, mata w 1 w ${pct(p.seeMate)}%.` +
      (p.thinkChance ? ` W ${pct(p.thinkChance)}% ruchów liczy płytko (Stockfish, głębokość ${p.depth}).` : ' Nie używa Stockfisha do wyboru ruchu.') +
      ' Nie zna teorii debiutów – gra nawykami.',
  };
}

export function habitScore(fen: string, uci: string): number {
  const c = new Chess(fen);
  let m;
  try {
    m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
  } catch {
    return 0;
  }
  const moveNo = +(fen.split(' ')[5] ?? 1);
  const early = moveNo <= 10;
  let s = 0;
  if (c.inCheck()) s += 0.7; // szachy kuszą
  if (m.captured) s += 0.4;
  if (early) {
    if (m.piece === 'p' && ['d', 'e'].includes(m.from[0])) s += 1.3;
    if (m.piece === 'p' && ['a', 'h'].includes(m.from[0])) s += 0.05;
    if (m.piece === 'p' && ['b', 'c', 'g'].includes(m.from[0])) s -= 0.2; // np. Sycylijska c5 – teoria, której 400 nie zna
    if (m.piece === 'p' && m.from[0] === 'f') s -= 0.3;
    if (m.piece === 'n' && ['c3', 'f3', 'c6', 'f6'].includes(m.to)) s += 0.8;
    if (m.piece === 'n' && ['a3', 'h3', 'a6', 'h6'].includes(m.to)) s -= 0.3;
    if (m.piece === 'q' && ['h5', 'f3', 'h4', 'f6', 'g5', 'g4'].includes(m.to)) s += 0.6;
    if (m.piece === 'b' && ['c4', 'c5', 'b5', 'b4'].includes(m.to)) s += 0.6;
  }
  if (m.isKingsideCastle() || m.isQueensideCastle()) s += 0.3;
  if (m.piece === 'k' && !m.isKingsideCastle() && !m.isQueensideCastle()) s -= early ? 1.5 : 0.4;
  return s;
}

/** Stałe cechy ruchu widziane "na oko" (tylko jeden ruch do przodu). */
interface MoveFeat {
  uci: string;
  capVal: number; // wartość zbijanej figury
  free: boolean; // bicie za darmo: figura niebroniona albo droższa od bijącej
  far: boolean; // daleki ruch gońca/wieży/hetmana – trudniej zauważyć
  unsafe: number; // ile traci ruszona figura, jeśli pole jest atakowane (1 ruch do przodu)
  hangingAfter: number; // suma wartości własnych figur, które po ruchu dalej wiszą
  hangingNow: number;
  mates: boolean;
  checks: boolean;
  promo: number;
  habit: number;
}

function features(fen: string): MoveFeat[] {
  const c0 = new Chess(fen);
  const me = c0.turn();
  const op = other(me);
  const hangNow = hangingPieces(gridFromFen(fen), me).reduce((s, h) => s + VALUE[h.piece.type], 0);
  return c0.moves({ verbose: true }).map((m) => {
    const c = new Chess(fen);
    c.move({ from: m.from, to: m.to, promotion: m.promotion });
    const g = gridFromFen(c.fen());
    const to = sqIdx(m.to);
    const dist = Math.max(Math.abs(m.from.charCodeAt(0) - m.to.charCodeAt(0)), Math.abs(+m.from[1] - +m.to[1]));
    let unsafe = 0;
    if (m.piece !== 'k') {
      const att = attackers(g, to, op);
      if (att.length) {
        const def = attackers(g, to, me).length;
        const minAtt = Math.min(...att.map((a) => VALUE[g[a]!.type]));
        if (!def) unsafe = VALUE[m.piece];
        else if (minAtt < VALUE[m.piece]) unsafe = VALUE[m.piece] - minAtt;
      }
    }
    const hangingAfter = hangingPieces(g, me).filter((h) => h.sq !== to).reduce((s, h) => s + VALUE[h.piece.type], 0);
    return {
      uci: m.from + m.to + (m.promotion ?? ''),
      capVal: m.captured ? VALUE[m.captured] : 0,
      free: !!m.captured && VALUE[m.captured] > unsafe,
      far: ['b', 'r', 'q'].includes(m.piece) && dist >= 3,
      unsafe, hangingAfter, hangingNow: hangNow,
      mates: c.isCheckmate(), checks: c.inCheck(),
      promo: m.promotion ? VALUE[m.promotion] - 1 : 0,
      habit: habitScore(fen, m.from + m.to + (m.promotion ?? '')),
    };
  });
}

interface Glance { safety: boolean; threats: boolean; mate: boolean; missedFree: number }

/** Jeden "rzut oka": losuje, co gracz w tym ruchu sprawdził, i zwraca indeks wybranego ruchu. */
function glance(f: MoveFeat[], p: EloProfile, early: boolean): { idx: number; g: Glance } {
  const g: Glance = { safety: Math.random() < p.checkSafety, threats: Math.random() < p.seeThreats, mate: Math.random() < p.seeMate, missedFree: 0 };
  const hw = early ? 1.6 : p.habits;
  let best = -Infinity, idx = 0;
  f.forEach((m, i) => {
    let v = m.habit * 60 * hw + m.promo * 100 + (m.checks ? 25 : 0);
    if (m.capVal) {
      if (Math.random() < (m.free ? p.seeFree : p.noticeCapture) * (m.far ? p.farVision : 1)) v += m.capVal * 100;
      else if (m.free) g.missedFree = Math.max(g.missedFree, m.capVal - m.unsafe);
    }
    if (g.mate && m.mates) v += 5000;
    if (g.safety) v -= m.unsafe * 100;
    if (g.threats) v -= m.hangingAfter * 100;
    v += p.noise * -Math.log(-Math.log(Math.random() + 1e-12) + 1e-12); // szum Gumbela
    if (v > best) { best = v; idx = i; }
  });
  return { idx, g };
}

export interface EloCandidate { uci: string; san: string; cp: number | null; loss: number | null; prob: number; simple: number }

export interface EloChoice {
  fen: string;
  level: EloLevel;
  uci: string;
  san: string;
  profile: EloProfile;
  candidates: EloCandidate[];
  roll: 'glance' | 'model' | 'mate' | 'engine';
  missed: string[]; // czego gracz nie sprawdził w tym ruchu
  search: SearchInfo | null;
}

function softmax(u: number[]) {
  const max = Math.max(...u);
  const e = u.map((x) => Math.exp(x - max));
  const sum = e.reduce((a, b) => a + b, 0);
  return e.map((x) => x / sum);
}

function sample(p: number[]) {
  let r = Math.random();
  for (let i = 0; i < p.length; i++) {
    r -= p[i];
    if (r <= 0) return i;
  }
  return p.length - 1;
}

export async function chooseEloMove(engine: UciEngine, fen: string, level: EloLevel, fullDepth: number, signal?: AbortSignal): Promise<EloChoice | null> {
  await engine.ready;
  const profile = eloProfile(level, engine.eloMin, engine.hasLimitStrength);
  const mover = sideToMove(fen);

  if (profile.method === 'full' || profile.method === 'uci-limit') {
    const search = await engine.search(
      profile.method === 'full'
        ? { fen, depth: fullDepth, multipv: 1, signal }
        : { fen, movetime: profile.movetime, multipv: 1, limitElo: uciEloFor(level as number), signal },
    );
    if (search.aborted || !search.bestmove) return null;
    return { fen, level, uci: search.bestmove, san: uciToSan(fen, search.bestmove), profile, candidates: [], roll: 'engine', missed: [], search };
  }

  const feats = features(fen);
  if (!feats.length) return null;
  const early = +(fen.split(' ')[5] ?? 1) <= 8;

  // płytkie liczenie Stockfisha – tylko gdy poziom w ogóle go używa
  let search: SearchInfo | null = null;
  let pThink: number[] | null = null;
  const cpOf = new Map<string, number>();
  if (profile.thinkChance > 0) {
    search = await engine.search({ fen, depth: profile.depth, multipv: Math.min(feats.length, 80), signal });
    if (search.aborted) return null;
    search.lines.filter((l) => l.pv.length).forEach((l) => cpOf.set(l.pv[0], moverCp(l.score, mover)));
    const worst = Math.min(...cpOf.values());
    const cps = feats.map((m) => cpOf.get(m.uci) ?? worst - 50);
    const best = Math.max(...cps);
    pThink = softmax(cps.map((cp, i) => -(best - cp) / profile.temperature + (early ? 1.2 : 0.3 * profile.habits) * feats[i].habit));
  } else if (signal?.aborted) return null;

  // rozkład "na oko" szacowany próbkami
  const counts = new Array(feats.length).fill(0);
  const N = 300;
  for (let k = 0; k < N; k++) counts[glance(feats, profile, early).idx]++;
  const mix = feats.map((_, i) => (1 - profile.thinkChance) * (counts[i] / N) + (pThink ? profile.thinkChance * pThink[i] : 0));

  let idx: number;
  let roll: EloChoice['roll'];
  let missed: string[] = [];
  if (pThink && Math.random() < profile.thinkChance) {
    idx = sample(pThink);
    roll = 'model';
  } else {
    const r = glance(feats, profile, early);
    idx = r.idx;
    roll = feats[idx].mates && r.g.mate ? 'mate' : 'glance';
    if (!r.g.safety && feats[idx].unsafe > 0) missed.push('nie sprawdził, czy pole jest bezpieczne');
    if (!r.g.threats && feats[idx].hangingAfter > 0) missed.push('nie zauważył ataku na swoją figurę');
    if (r.g.missedFree >= 3 && feats[idx].capVal - feats[idx].unsafe < r.g.missedFree) missed.push('nie zauważył darmowej figury');
    if (!r.g.mate && feats.some((m) => m.mates)) missed.push('nie zauważył mata w 1');
  }
  const bestCp = cpOf.size ? Math.max(...cpOf.values()) : null;
  const candidates: EloCandidate[] = feats.map((m, i) => {
    const cp = cpOf.get(m.uci) ?? null;
    return { uci: m.uci, san: uciToSan(fen, m.uci), cp, loss: cp !== null && bestCp !== null ? bestCp - cp : null, prob: mix[i], simple: m.habit };
  });
  const pick = candidates[idx];
  candidates.sort((a, b) => b.prob - a.prob);
  return { fen, level, uci: pick.uci, san: pick.san, profile, candidates, roll, missed, search };
}

export const levelLabel = (l: EloLevel) => (l === 'MAX' ? 'MAX' : `${l}`);
