// System poziomów ELO (co 100 punktów).
//  • 400–2800: model człowieka dopasowany do prawdziwych partii z Chess.com (rapid; od 2200 także blitz).
//    Dla każdego ratingu zmierzono u ludzi średnią stratę, częstość błędów różnej wielkości, branie darmowych figur,
//    podstawianie, maty w 1 i częstość bić, a parametry w eloLevels.ts dobrano tak, żeby bot miał te same liczby.
//    Ruch powstaje jednym z trzech sposobów: rzut oka (1 ruch do przodu), płytkie liczenie albo skupienie.
//    Potem siłę wyrównano meczami i podniesiono po partiach z prawdziwym graczem, więc boty mylą się rzadziej niż ludzie z tym ratingiem.
//  • MAX: pełna siła Stockfisha.
import { Chess } from 'chess.js';
import type { Score, SearchInfo, UciEngine } from '../engine/uci';
import { LEVEL_PARAMS } from './eloLevels';
import { attackers, gridFromFen, hangingPieces, other, sideToMove, sqIdx, uciToSan, VALUE } from './board';

export type EloLevel = number | 'MAX';
export const ELO_LEVELS: EloLevel[] = [...Array.from({ length: 25 }, (_, i) => 400 + i * 100), 'MAX'];

export interface EloProfile {
  level: EloLevel;
  method: 'human-model' | 'full';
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
  captureBias: number; // skłonność do bicia przy liczeniu
  focusChance: number; // jaka część liczenia to "skupienie" – głębiej i dokładniej
  focusDepth: number;
  focusTemp: number;
  description: string;
}

export type HumanParams = Omit<EloProfile, 'level' | 'method' | 'description'>;

export function eloProfile(level: EloLevel): EloProfile {
  if (level === 'MAX') {
    const zero: HumanParams = { thinkChance: 1, depth: 0, temperature: 0, noticeCapture: 1, seeFree: 1, farVision: 1, checkSafety: 1, seeThreats: 1, seeMate: 1, noise: 0, habits: 0, captureBias: 0, focusChance: 0, focusDepth: 0, focusTemp: 0 };
    return { level, method: 'full', ...zero, description: 'Pełna siła Stockfisha – zawsze najlepszy ruch na zadanej głębokości.' };
  }
  const p = LEVEL_PARAMS[level];
  const pct = (x: number) => Math.round(x * 100);
  return {
    level, method: 'human-model', ...p,
    description: `Model człowieka dopasowany do prawdziwych partii graczy ~${level} z Chess.com` +
      ', a potem wzmocniony po partiach z prawdziwym graczem. Myli się trochę rzadziej niż ludzie, bo jego błędy są przypadkowe i łatwiej je wykorzystać. ' +
      `${pct(1 - p.thinkChance)}% ruchów wybiera „na oko”, ${pct(p.thinkChance * (1 - p.focusChance))}% płytkim liczeniem (głębokość ${p.depth}), ` +
      `${pct(p.thinkChance * p.focusChance)}% w skupieniu (głębokość ${p.focusDepth}). Mata w 1 widzi w ${pct(p.seeMate)}% przypadków. Nie zna teorii debiutów.`,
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
export interface MoveFeat {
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

export function features(fen: string): MoveFeat[] {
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

export interface Glance { safety: boolean; threats: boolean; mate: boolean; missedFree: number }

/** Jeden "rzut oka": losuje, co gracz w tym ruchu sprawdził, i zwraca indeks wybranego ruchu. */
export function glance(f: MoveFeat[], p: HumanParams, early: boolean): { idx: number; g: Glance } {
  const g: Glance = { safety: Math.random() < p.checkSafety, threats: Math.random() < p.seeThreats, mate: Math.random() < p.seeMate, missedFree: 0 };
  const hw = p.habits * (early ? 1.6 : 1);
  let best = -Infinity, idx = 0;
  f.forEach((m, i) => {
    let v = m.habit * 60 * hw + m.promo * 100 + (m.checks ? 25 : 0);
    if (m.capVal) {
      if (Math.random() < (m.free ? p.seeFree : p.noticeCapture) * (m.far ? p.farVision : 1)) v += m.capVal * 100;
      else if (m.free) g.missedFree = Math.max(g.missedFree, m.capVal - m.unsafe);
    }
    if (m.mates) v += g.mate ? 5000 : -5000;
    if (g.safety) v -= m.unsafe * 100;
    if (g.threats) v -= m.hangingAfter * 100;
    v += p.noise * -Math.log(-Math.log(Math.random() + 1e-12) + 1e-12); // szum Gumbela
    if (v > best) { best = v; idx = i; }
  });
  return { idx, g };
}

/**
 * Użyteczność oceny dla człowieka: różnice wokół równej pozycji liczą się najbardziej, a w wygranej/przegranej
 * pozycji ludzie grają luźniej (oparte na szansach wygranej, w skali zbliżonej do centypionów przy 0).
 */
export function humanUtility(cp: number) {
  const squash = 1087 * (1 / (1 + Math.exp(-0.00368208 * cp)) - 0.5);
  const clip = Math.max(-2000, Math.min(2000, cp));
  return 0.8 * squash + 0.2 * clip + (cp > 9000 ? 300 : cp < -9000 ? -300 : 0);
}

/** Rozkład wyboru przy płytkim liczeniu. cps = oceny wszystkich legalnych ruchów z perspektywy grającego. */
export function thinkProbs(f: MoveFeat[], p: HumanParams, early: boolean, cps: number[], temperature = p.temperature): number[] {
  const u = cps.map(humanUtility);
  const best = Math.max(...u);
  return softmax(u.map((x, i) => -(best - x) / temperature + p.habits * (early ? 1.2 : 0.3) * f[i].habit + (f[i].capVal ? p.captureBias : 0)));
}

export interface EloCandidate { uci: string; san: string; cp: number | null; loss: number | null; prob: number; simple: number }

export interface EloChoice {
  fen: string;
  level: EloLevel;
  uci: string;
  san: string;
  profile: EloProfile;
  candidates: EloCandidate[];
  roll: 'glance' | 'model' | 'focus' | 'mate' | 'engine';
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
  const profile = eloProfile(level);
  const mover = sideToMove(fen);

  if (profile.method === 'full') {
    const search = await engine.search({ fen, depth: fullDepth, multipv: 1, signal });
    if (search.aborted || !search.bestmove) return null;
    return { fen, level, uci: search.bestmove, san: uciToSan(fen, search.bestmove), profile, candidates: [], roll: 'engine', missed: [], search };
  }

  const all = features(fen);
  if (!all.length) return null;
  const early = +(fen.split(' ')[5] ?? 1) <= 8;

  // Mat w 1: gracz albo go widzi i gra, albo przeocza (wtedy wybiera spośród pozostałych ruchów).
  const mates = all.filter((m) => m.mates);
  const rest = all.filter((m) => !m.mates);
  const pMate = mates.length ? (rest.length ? profile.seeMate : 1) : 0;
  const seesMate = Math.random() < pMate;
  const feats = rest.length ? rest : all;

  // Liczenie Stockfishem: zwykłe (płytkie) i w skupieniu (głębiej, z mniejszym rozrzutem).
  let search: SearchInfo | null = null;
  let pShallow: number[] | null = null;
  let pFocus: number[] | null = null;
  const cpOf = new Map<string, number>();
  const think = async (depth: number, temperature: number) => {
    const res = await engine.search({ fen, depth, multipv: all.length, signal });
    if (res.aborted) return null;
    const own = new Map(res.lines.filter((l) => l.pv.length).map((l) => [l.pv[0], mateAwareCp(l.score, mover)]));
    if (!own.size) return null;
    own.forEach((v, k) => cpOf.set(k, v)); // w panelu pokazujemy oceny z głębszego liczenia
    search = res;
    const worst = Math.min(...own.values());
    return thinkProbs(feats, profile, early, feats.map((m) => own.get(m.uci) ?? worst), temperature);
  };
  const wShallow = profile.thinkChance * (1 - profile.focusChance);
  const wFocus = profile.thinkChance * profile.focusChance;
  if (!seesMate) {
    const plan: ['s' | 'f', number][] = [['s', profile.depth], ['f', profile.focusDepth]];
    plan.sort((a, b) => a[1] - b[1]);
    for (const [kind] of plan) {
      if (kind === 's' && wShallow > 0.001) pShallow = await think(profile.depth, profile.temperature);
      if (kind === 'f' && wFocus > 0.001) pFocus = await think(profile.focusDepth, profile.focusTemp);
      if (signal?.aborted) return null;
    }
  }

  // rozkład "na oko" szacowany próbkami
  const counts = new Array(feats.length).fill(0);
  const N = 300;
  for (let k = 0; k < N; k++) counts[glance(feats, profile, early).idx]++;
  const ws = pShallow ? wShallow : 0;
  const wf = pFocus ? wFocus : 0;
  const mix = feats.map((_, i) => (1 - pMate) * ((1 - ws - wf) * (counts[i] / N) + ws * (pShallow?.[i] ?? 0) + wf * (pFocus?.[i] ?? 0)));

  let uci: string;
  let roll: EloChoice['roll'];
  const missed: string[] = [];
  if (seesMate) {
    uci = mates[Math.floor(Math.random() * mates.length)].uci;
    roll = 'mate';
  } else {
    if (mates.length) missed.push('nie zauważył mata w 1');
    const x = Math.random();
    if (pFocus && x < wf) {
      uci = feats[sample(pFocus)].uci;
      roll = 'focus';
    } else if (pShallow && x < wf + ws) {
      uci = feats[sample(pShallow)].uci;
      roll = 'model';
    } else {
      const { idx, g } = glance(feats, profile, early);
      const f = feats[idx];
      uci = f.uci;
      roll = 'glance';
      if (!g.safety && f.unsafe > 0) missed.push('nie sprawdził, czy pole jest bezpieczne');
      if (!g.threats && f.hangingAfter > 0) missed.push('nie zauważył ataku na swoją figurę');
      if (g.missedFree >= 3 && f.capVal - f.unsafe < g.missedFree) missed.push('nie zauważył darmowej figury');
    }
  }
  const bestCp = cpOf.size ? Math.max(...cpOf.values()) : null;
  const cand = (m: MoveFeat, prob: number): EloCandidate => {
    const cp = cpOf.get(m.uci) ?? null;
    return { uci: m.uci, san: uciToSan(fen, m.uci), cp, loss: cp !== null && bestCp !== null ? bestCp - cp : null, prob, simple: m.habit };
  };
  const candidates = [...feats.map((m, i) => cand(m, mix[i])), ...(rest.length ? mates.map((m) => cand(m, pMate / mates.length)) : [])];
  candidates.sort((a, b) => b.prob - a.prob);
  return { fen, level, uci, san: uciToSan(fen, uci), profile, candidates, roll, missed, search };
}

/** Ocena z perspektywy grającego; mat = ±10000 (bliższy mat = większa wartość) – tak samo jak przy dopasowaniu do ludzi. */
function mateAwareCp(s: Score, mover: 'w' | 'b') {
  const v = s.type === 'mate' ? (s.value > 0 ? 10000 - s.value : -10000 - s.value) : Math.max(-9000, Math.min(9000, s.value));
  return mover === 'w' ? v : -v;
}

export const levelLabel = (l: EloLevel) => (l === 'MAX' ? 'MAX' : `${l}`);
