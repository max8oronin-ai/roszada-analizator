// System poziomów ELO.
//  • 400–1200: Stockfish nie schodzi poniżej ~1320 ELO, więc stosujemy własny "model ludzki":
//    płytkie wyszukiwanie Stockfisha (głębokość 1–6) z wieloma wariantami (MultiPV), a potem losowanie
//    ruchu wg rozkładu softmax po stracie w centypionach + premia za "proste" ruchy + szansa na przeoczenie.
//  • 1400–2800: natywne ograniczenie siły Stockfisha (UCI_LimitStrength + UCI_Elo).
//  • MAX: pełna siła, bez ograniczeń.
import { Chess } from 'chess.js';
import type { SearchInfo, UciEngine } from '../engine/uci';
import { attackers, gridFromFen, sideToMove, sqIdx, uciToSan, VALUE } from './board';
import { moverCp } from './score';

export type EloLevel = number | 'MAX';
export const ELO_LEVELS: EloLevel[] = [400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500, 2800, 'MAX'];

export interface EloProfile {
  level: EloLevel;
  method: 'human-model' | 'uci-limit' | 'full';
  depth: number;
  multipv: number;
  temperature: number; // cp – im wyżej, tym bardziej losowe ruchy
  blunderChance: number;
  simplicity: number; // waga premii za proste/oczywiste ruchy
  seesMateIn1: boolean;
  movetime?: number;
  description: string;
}

export function eloProfile(level: EloLevel, engineEloMin = 1320, hasLimit = true): EloProfile {
  if (level === 'MAX') {
    return { level, method: 'full', depth: 0, multipv: 1, temperature: 0, blunderChance: 0, simplicity: 0, seesMateIn1: true, description: 'Pełna siła Stockfisha – zawsze najlepszy ruch na zadanej głębokości.' };
  }
  const human: Record<number, Omit<EloProfile, 'level' | 'method' | 'description'>> = {
    400: { depth: 1, multipv: 20, temperature: 380, blunderChance: 0.38, simplicity: 1.3, seesMateIn1: false },
    600: { depth: 1, multipv: 10, temperature: 210, blunderChance: 0.24, simplicity: 1.1, seesMateIn1: false },
    800: { depth: 2, multipv: 10, temperature: 165, blunderChance: 0.19, simplicity: 0.9, seesMateIn1: true },
    1000: { depth: 3, multipv: 9, temperature: 135, blunderChance: 0.15, simplicity: 0.7, seesMateIn1: true },
    1200: { depth: 4, multipv: 8, temperature: 100, blunderChance: 0.11, simplicity: 0.45, seesMateIn1: true },
    // używane tylko, gdy silnik nie obsługuje UCI_Elo
    1400: { depth: 7, multipv: 5, temperature: 35, blunderChance: 0.035, simplicity: 0.3, seesMateIn1: true },
    1600: { depth: 8, multipv: 5, temperature: 26, blunderChance: 0.025, simplicity: 0.2, seesMateIn1: true },
    1800: { depth: 9, multipv: 4, temperature: 19, blunderChance: 0.015, simplicity: 0.15, seesMateIn1: true },
    2000: { depth: 10, multipv: 4, temperature: 13, blunderChance: 0.01, simplicity: 0.1, seesMateIn1: true },
    2200: { depth: 12, multipv: 3, temperature: 9, blunderChance: 0.005, simplicity: 0.05, seesMateIn1: true },
    2500: { depth: 14, multipv: 3, temperature: 5, blunderChance: 0.002, simplicity: 0, seesMateIn1: true },
    2800: { depth: 16, multipv: 2, temperature: 2, blunderChance: 0, simplicity: 0, seesMateIn1: true },
  };
  if (level >= engineEloMin && hasLimit) {
    const movetime = Math.round(250 + ((level - 1400) / 1400) * 900);
    return {
      level, method: 'uci-limit', depth: 0, multipv: 1, temperature: 0, blunderChance: 0, simplicity: 0, seesMateIn1: true, movetime,
      description: `Natywne ograniczenie siły Stockfisha: UCI_LimitStrength=true, UCI_Elo=${level}, czas ${movetime} ms na ruch.`,
    };
  }
  const p = human[level];
  return {
    level, method: 'human-model', ...p,
    description: `Model ludzki: Stockfish liczy tylko ${p.depth} półruch(y) w głąb, ${p.multipv} kandydatów, losowanie wg straty (T=${p.temperature} cp), ${Math.round(p.blunderChance * 100)}% szans na przeoczenie, preferencja prostych ruchów.`,
  };
}

/** Jak "oczywisty" jest ruch dla słabszego gracza (dodatni = łatwy do znalezienia). */
export function simplicityScore(fen: string, uci: string): number {
  const c = new Chess(fen);
  let m;
  try {
    m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
  } catch {
    return 0;
  }
  const g = gridFromFen(c.fen());
  const to = sqIdx(m.to);
  const moveNo = +(fen.split(' ')[5] ?? 1);
  let s = 0;
  if (m.captured) {
    s += 1;
    if (VALUE[m.captured] >= VALUE[m.piece]) s += 0.6;
  }
  if (c.inCheck()) s += 0.6;
  if (m.isKingsideCastle() || m.isQueensideCastle()) s += 0.9;
  const backRank = m.color === 'w' ? '1' : '8';
  if ((m.piece === 'n' || m.piece === 'b') && m.from[1] === backRank && moveNo <= 15) s += 0.6;
  if (m.piece === 'p' && ['d', 'e'].includes(m.from[0]) && moveNo <= 8) s += 0.5;
  if (m.piece === 'q' && moveNo <= 8) s += 0.2; // początkujący lubią wcześnie wyprowadzać hetmana
  const forward = m.color === 'w' ? +m.to[1] - +m.from[1] : +m.from[1] - +m.to[1];
  if (forward < 0 && !m.captured) s -= 0.5; // odwroty są trudne do zobaczenia
  if (m.piece === 'k' && !m.isKingsideCastle() && !m.isQueensideCastle()) s -= 0.6;
  // ofiary materiału są dla słabszych graczy "niewidoczne"
  const att = attackers(g, to, m.color === 'w' ? 'b' : 'w');
  if (att.length && m.piece !== 'p') {
    const minAtt = Math.min(...att.map((a) => VALUE[g[a]!.type]));
    const def = attackers(g, to, m.color).length;
    if ((minAtt < VALUE[m.piece] || !def) && VALUE[m.piece] - (m.captured ? VALUE[m.captured] : 0) >= 2) s -= 1;
  }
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
  roll: 'model' | 'blunder' | 'mate' | 'engine';
  search: SearchInfo;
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

  const search = await engine.search({ fen, depth: profile.depth, multipv: profile.multipv, signal });
  if (search.aborted || !search.lines.length) return null;
  const lines = search.lines.filter((l) => l.pv.length);
  const cps = lines.map((l) => moverCp(l.score, mover));
  const best = Math.max(...cps);
  const raw = lines.map((l, i) => {
    const loss = best - cps[i];
    const simple = simplicityScore(fen, l.pv[0]);
    return { uci: l.pv[0], san: uciToSan(fen, l.pv[0]), cp: cps[i], loss, simple, u: -loss / profile.temperature + profile.simplicity * simple };
  });
  const maxU = Math.max(...raw.map((r) => r.u));
  const exps = raw.map((r) => Math.exp(r.u - maxU));
  const sum = exps.reduce((a, b) => a + b, 0);
  const candidates: EloCandidate[] = raw.map((r, i) => ({
    uci: r.uci, san: r.san, cp: r.cp, loss: r.loss, simple: r.simple,
    prob: (1 - profile.blunderChance) * (exps[i] / sum) + profile.blunderChance / raw.length,
  }));

  // mat w 1 – od 800 ELO zawsze zauważany
  const mate1 = lines.find((l) => l.score.type === 'mate' && Math.abs(l.score.value) === 1 && (l.score.value > 0) === (mover === 'w'));
  let pick: EloCandidate;
  let roll: EloChoice['roll'] = 'model';
  if (mate1 && profile.seesMateIn1) {
    pick = candidates.find((c) => c.uci === mate1.pv[0])!;
    roll = 'mate';
  } else if (Math.random() < profile.blunderChance) {
    pick = candidates[Math.floor(Math.random() * candidates.length)];
    roll = 'blunder';
  } else {
    let r = Math.random() * sum;
    let idx = 0;
    for (; idx < exps.length - 1; idx++) {
      r -= exps[idx];
      if (r <= 0) break;
    }
    pick = candidates[idx];
  }
  candidates.sort((a, b) => b.prob - a.prob);
  return { fen, level, uci: pick.uci, san: pick.san, profile, candidates, roll, search };
}

export const levelLabel = (l: EloLevel) => (l === 'MAX' ? 'MAX' : `${l}`);
