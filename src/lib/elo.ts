// System poziomów ELO.
//  • 400–1200: Stockfish nie schodzi poniżej ~1320 ELO, więc stosujemy własny model początkującego.
//    Każdy ruch to jeden z trzech trybów: "myślę" (płytka ocena Stockfisha wszystkich ruchów + losowanie),
//    "ślepota" (nie sprawdza odpowiedzi przeciwnika – chciwe bicia i nawyki, więc wystawia figury)
//    albo "na chybił trafił". Brak wiedzy debiutowej – zamiast niej nawyki początkującego.
//  • 1400–2800: natywne ograniczenie siły Stockfisha (UCI_LimitStrength + UCI_Elo).
//  • MAX: pełna siła, bez ograniczeń.
import { Chess } from 'chess.js';
import type { SearchInfo, UciEngine } from '../engine/uci';
import { sideToMove, uciToSan, VALUE } from './board';
import { moverCp } from './score';

export type EloLevel = number | 'MAX';
export const ELO_LEVELS: EloLevel[] = [400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500, 2800, 'MAX'];

export interface EloProfile {
  level: EloLevel;
  method: 'human-model' | 'uci-limit' | 'full';
  depth: number; // jak głęboko liczy Stockfish dla trybu "myślę"
  temperature: number; // cp – rozrzut wyboru w trybie "myślę"
  blindChance: number; // szansa, że w tym ruchu gracz nie patrzy na odpowiedź przeciwnika (tylko chciwe bicia + nawyki)
  randomChance: number; // szansa na ruch "na chybił trafił" (ważony nawykami początkującego)
  habits: number; // siła nawyków debiutowych początkującego (Hh5, Gc4, piony brzegowe…)
  seesMateIn1: boolean;
  movetime?: number;
  description: string;
}

type HumanParams = Omit<EloProfile, 'level' | 'method' | 'description'>;
const HUMAN: Record<number, HumanParams> = {
  400: { depth: 1, temperature: 220, blindChance: 0.68, randomChance: 0.2, habits: 1.4, seesMateIn1: false },
  600: { depth: 1, temperature: 130, blindChance: 0.4, randomChance: 0.08, habits: 1.1, seesMateIn1: false },
  800: { depth: 2, temperature: 95, blindChance: 0.3, randomChance: 0.06, habits: 0.8, seesMateIn1: true },
  1000: { depth: 3, temperature: 85, blindChance: 0.23, randomChance: 0.045, habits: 0.5, seesMateIn1: true },
  1200: { depth: 4, temperature: 55, blindChance: 0.12, randomChance: 0.015, habits: 0.3, seesMateIn1: true },
  // poniżej: tylko gdy silnik nie obsługuje UCI_Elo
  1400: { depth: 6, temperature: 40, blindChance: 0.07, randomChance: 0.01, habits: 0.15, seesMateIn1: true },
  1600: { depth: 7, temperature: 30, blindChance: 0.045, randomChance: 0, habits: 0.1, seesMateIn1: true },
  1800: { depth: 8, temperature: 22, blindChance: 0.03, randomChance: 0, habits: 0, seesMateIn1: true },
  2000: { depth: 10, temperature: 15, blindChance: 0.015, randomChance: 0, habits: 0, seesMateIn1: true },
  2200: { depth: 12, temperature: 10, blindChance: 0.005, randomChance: 0, habits: 0, seesMateIn1: true },
  2500: { depth: 14, temperature: 5, blindChance: 0, randomChance: 0, habits: 0, seesMateIn1: true },
  2800: { depth: 16, temperature: 2, blindChance: 0, randomChance: 0, habits: 0, seesMateIn1: true },
};

export function eloProfile(level: EloLevel, engineEloMin = 1320, hasLimit = true): EloProfile {
  const zero = { depth: 0, temperature: 0, blindChance: 0, randomChance: 0, habits: 0, seesMateIn1: true };
  if (level === 'MAX') {
    return { level, method: 'full', ...zero, description: 'Pełna siła Stockfisha – zawsze najlepszy ruch na zadanej głębokości.' };
  }
  if (level >= engineEloMin && hasLimit) {
    const movetime = Math.round(250 + ((level - 1400) / 1400) * 900);
    return {
      level, method: 'uci-limit', ...zero, movetime,
      description: `Natywne ograniczenie siły Stockfisha: UCI_LimitStrength=true, UCI_Elo=${level}, czas ${movetime} ms na ruch.`,
    };
  }
  const p = HUMAN[level];
  const pct = (x: number) => Math.round(x * 100);
  return {
    level, method: 'human-model', ...p,
    description: `Model początkującego: w ${pct(p.blindChance)}% ruchów nie sprawdza odpowiedzi przeciwnika (bierze, co się da zbić, i potrafi zostawić figurę), w ${pct(p.randomChance)}% gra na chybił trafił, a w pozostałych liczy tylko ${p.depth} półruch(y) w głąb (rozrzut T=${p.temperature} cp). Nie zna teorii debiutów – gra nawykami.`,
  };
}

/**
 * Nawyki początkującego (dodatnie = chętnie grane). Bez wiedzy debiutowej:
 * piony centralne, skoczki, wczesny hetman (Hh5/Hf3), goniec na c4/c5, ruchy pionami brzegowymi.
 */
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
  if (m.piece === 'k' && !m.isKingsideCastle() && !m.isQueensideCastle()) s -= 0.4;
  return s;
}

/**
 * Ocena "na oko" bez patrzenia na odpowiedź przeciwnika (cp, perspektywa wykonującego ruch):
 * zbita figura liczy się w całości, nawet jeśli zaraz przepadnie własna.
 */
function naiveScore(fen: string, uci: string, seesMate: boolean): number {
  const c = new Chess(fen);
  let m;
  try {
    m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
  } catch {
    return -9999;
  }
  let s = 0;
  if (m.captured) s += VALUE[m.captured] * 100;
  if (m.promotion) s += (VALUE[m.promotion] - 1) * 100;
  if (seesMate && c.isCheckmate()) s += 5000;
  return s;
}

export interface EloCandidate { uci: string; san: string; cp: number; loss: number; prob: number; simple: number }

export interface EloChoice {
  fen: string;
  level: EloLevel;
  uci: string;
  san: string;
  profile: EloProfile;
  candidates: EloCandidate[];
  roll: 'model' | 'blind' | 'random' | 'mate' | 'engine';
  search: SearchInfo;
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
        : { fen, movetime: profile.movetime, multipv: 1, limitElo: level as number, signal },
    );
    if (search.aborted || !search.bestmove) return null;
    return { fen, level, uci: search.bestmove, san: uciToSan(fen, search.bestmove), profile, candidates: [], roll: 'engine', search };
  }

  // Ocena WSZYSTKICH legalnych ruchów (MultiPV = liczba ruchów), żeby słaby gracz mógł zagrać naprawdę zły ruch.
  const legal = new Chess(fen).moves({ verbose: true }).map((m) => m.from + m.to + (m.promotion ?? ''));
  if (!legal.length) return null;
  const search = await engine.search({ fen, depth: profile.depth, multipv: Math.min(legal.length, 80), signal });
  if (search.aborted || !search.lines.length) return null;
  const cpOf = new Map(search.lines.filter((l) => l.pv.length).map((l) => [l.pv[0], moverCp(l.score, mover)]));
  const worst = Math.min(...cpOf.values());
  const moves = legal.map((uci) => ({ uci, cp: cpOf.get(uci) ?? worst - 50, habit: habitScore(fen, uci), naive: naiveScore(fen, uci, profile.seesMateIn1) }));
  const best = Math.max(...moves.map((m) => m.cp));

  // trzy "tryby myślenia" gracza i ich rozkłady
  // W debiucie wszyscy słabsi gracze grają "normalnie wyglądające" ruchy (e5, d5, Sc6…) – bez teorii, ale bez a5/h5 co drugą partię.
  const early = +(fen.split(' ')[5] ?? 1) <= 8;
  const hw = (later: number) => (early ? 2 : later);
  const T = early ? Math.min(profile.temperature, 70) : profile.temperature;
  const pThink = softmax(moves.map((m) => -(best - m.cp) / T + hw(0.35 * profile.habits) * m.habit));
  const pBlind = softmax(moves.map((m) => m.naive / 90 + hw(profile.habits) * m.habit));
  const pRandom = softmax(moves.map((m) => hw(0.5 * profile.habits) * m.habit));
  const wThink = 1 - profile.blindChance - profile.randomChance;
  const mix = moves.map((_, i) => wThink * pThink[i] + profile.blindChance * pBlind[i] + profile.randomChance * pRandom[i]);

  let idx: number;
  let roll: EloChoice['roll'];
  const mate1 = search.lines.find((l) => l.score.type === 'mate' && Math.abs(l.score.value) === 1 && (l.score.value > 0) === (mover === 'w'));
  const r = Math.random();
  if (mate1 && profile.seesMateIn1) {
    idx = moves.findIndex((m) => m.uci === mate1.pv[0]);
    roll = 'mate';
  } else if (r < profile.randomChance) {
    idx = sample(pRandom);
    roll = 'random';
  } else if (r < profile.randomChance + profile.blindChance) {
    idx = sample(pBlind);
    roll = 'blind';
  } else {
    idx = sample(pThink);
    roll = 'model';
  }
  const candidates: EloCandidate[] = moves.map((m, i) => ({ uci: m.uci, san: uciToSan(fen, m.uci), cp: m.cp, loss: best - m.cp, prob: mix[i], simple: m.habit }));
  const pick = candidates[idx];
  candidates.sort((a, b) => b.prob - a.prob);
  return { fen, level, uci: pick.uci, san: pick.san, profile, candidates, roll, search };
}

export const levelLabel = (l: EloLevel) => (l === 'MAX' ? 'MAX' : `${l}`);
