// Statyczna (heurystyczna) analiza pozycyjna. Liczby są policzone z ustawienia figur,
// a ogólną ocenę zawsze podaje Stockfish – te cechy tłumaczą, SKĄD może brać się przewaga.
import type { Color } from 'chess.js';
import {
  attackers, attacksFrom, fileOf, gridFromFen, idxSq, kingSq, material, other, rankOf, sqIdx, type Grid,
} from './board';

export interface SideFeatures {
  material: number;
  bishopPair: boolean;
  doubled: string[];
  isolated: string[];
  passed: string[];
  islands: number;
  mobility: number;
  centerControl: number;
  centerOccupancy: number;
  developed: number;
  undeveloped: string[];
  castled: boolean;
  canCastle: boolean;
  kingShield: number;
  kingZoneAttacks: number;
  openFileRooks: string[];
  rookOn7th: boolean;
  space: number;
}

const CENTER = ['d4', 'e4', 'd5', 'e5'].map(sqIdx);
const FILES = 'abcdefgh';

function pawnFiles(g: Grid, c: Color) {
  const files: number[][] = Array.from({ length: 8 }, () => []);
  g.forEach((p, i) => { if (p?.type === 'p' && p.color === c) files[fileOf(i)].push(rankOf(i)); });
  return files;
}

function side(g: Grid, c: Color, castling: string): SideFeatures {
  const op = other(c);
  const my = pawnFiles(g, c), their = pawnFiles(g, op);
  const doubled: string[] = [], isolated: string[] = [], passed: string[] = [];
  let islands = 0, inIsland = false;
  for (let f = 0; f < 8; f++) {
    if (my[f].length) { if (!inIsland) islands++; inIsland = true; } else inIsland = false;
    if (my[f].length > 1) doubled.push(FILES[f]);
    if (my[f].length && !(my[f - 1]?.length) && !(my[f + 1]?.length)) isolated.push(FILES[f]);
    for (const r of my[f]) {
      const ahead = (rr: number) => (c === 'w' ? rr > r : rr < r);
      const blocked = [f - 1, f, f + 1].some((ff) => ff >= 0 && ff < 8 && their[ff].some(ahead));
      if (!blocked) passed.push(FILES[f] + (r + 1));
    }
  }

  let mobility = 0, centerControl = 0, space = 0;
  for (let i = 0; i < 64; i++) {
    const p = g[i];
    if (!p || p.color !== c) continue;
    const att = attacksFrom(g, i);
    if (p.type !== 'p' && p.type !== 'k') mobility += att.filter((j) => g[j]?.color !== c).length;
    centerControl += att.filter((j) => CENTER.includes(j)).length;
    space += att.filter((j) => (c === 'w' ? rankOf(j) >= 4 : rankOf(j) <= 3)).length;
  }
  const centerOccupancy = CENTER.filter((j) => g[j]?.color === c).length;

  const home = c === 'w' ? { n: ['b1', 'g1'], b: ['c1', 'f1'] } : { n: ['b8', 'g8'], b: ['c8', 'f8'] };
  const undeveloped: string[] = [];
  let developed = 0;
  for (const [t, sqs] of Object.entries(home)) {
    for (const s of sqs) {
      const p = g[sqIdx(s)];
      if (p && p.color === c && p.type === t) undeveloped.push(s);
    }
  }
  const minors = g.filter((p) => p && p.color === c && (p.type === 'n' || p.type === 'b')).length;
  developed = Math.max(0, minors - undeveloped.length);

  const k = kingSq(g, c);
  const backRank = c === 'w' ? 0 : 7;
  const castled = k >= 0 && rankOf(k) === backRank && (fileOf(k) >= 6 || fileOf(k) <= 2);
  const canCastle = c === 'w' ? /[KQ]/.test(castling) : /[kq]/.test(castling);
  let kingShield = 0, kingZoneAttacks = 0;
  if (k >= 0) {
    const dir = c === 'w' ? 1 : -1;
    for (let df = -1; df <= 1; df++) {
      for (let dr = 1; dr <= 2; dr++) {
        const f = fileOf(k) + df, r = rankOf(k) + dr * dir;
        if (f < 0 || f > 7 || r < 0 || r > 7) continue;
        const p = g[r * 8 + f];
        if (p?.type === 'p' && p.color === c) { kingShield++; break; }
      }
    }
    for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++) {
      const f = fileOf(k) + df, r = rankOf(k) + dr;
      if (f < 0 || f > 7 || r < 0 || r > 7) continue;
      kingZoneAttacks += attackers(g, r * 8 + f, op).length;
    }
  }

  const openFileRooks: string[] = [];
  let rookOn7th = false;
  g.forEach((p, i) => {
    if (!p || p.color !== c) return;
    if (p.type === 'r' || p.type === 'q') {
      if (p.type === 'r' && !my[fileOf(i)].length) openFileRooks.push(idxSq(i) + (their[fileOf(i)].length ? ' (półotwarta)' : ' (otwarta)'));
      if (rankOf(i) === (c === 'w' ? 6 : 1)) rookOn7th = true;
    }
  });

  return {
    material: material(g, c),
    bishopPair: g.filter((p) => p && p.color === c && p.type === 'b').length >= 2,
    doubled, isolated, passed, islands, mobility, centerControl, centerOccupancy, developed, undeveloped,
    castled, canCastle, kingShield, kingZoneAttacks, openFileRooks, rookOn7th, space,
  };
}

export interface PositionalReport {
  w: SideFeatures;
  b: SideFeatures;
  openFiles: string[];
  phase: 'debiut' | 'gra środkowa' | 'końcówka';
  verdicts: { category: string; leader: Color | null; text: string }[];
  plan: Record<Color, string[]>;
}

export function positionalReport(fen: string): PositionalReport {
  const g = gridFromFen(fen);
  const castling = fen.split(' ')[2] ?? '-';
  const moveNo = +(fen.split(' ')[5] ?? 1);
  const w = side(g, 'w', castling), b = side(g, 'b', castling);
  const wp = pawnFiles(g, 'w'), bp = pawnFiles(g, 'b');
  const openFiles = [...FILES].filter((_, f) => !wp[f].length && !bp[f].length);
  const nonPawn = g.filter((p) => p && p.type !== 'p' && p.type !== 'k').length;
  const phase = moveNo <= 10 && nonPawn >= 12 ? 'debiut' : nonPawn <= 6 ? 'końcówka' : 'gra środkowa';

  const cmp = (category: string, a: number, bb: number, text: (l: Color) => string, threshold = 1) => {
    const leader: Color | null = a - bb >= threshold ? 'w' : bb - a >= threshold ? 'b' : null;
    return { category, leader, text: leader ? text(leader) : 'równowaga' };
  };
  const sideName = (c: Color) => (c === 'w' ? 'białe' : 'czarne');
  const structW = w.doubled.length + w.isolated.length - w.passed.length * 1.5;
  const structB = b.doubled.length + b.isolated.length - b.passed.length * 1.5;
  const safetyW = w.kingShield * 2 - w.kingZoneAttacks + (w.castled ? 2 : 0);
  const safetyB = b.kingShield * 2 - b.kingZoneAttacks + (b.castled ? 2 : 0);

  const verdicts = [
    cmp('Materiał', w.material, b.material, (l) => `${sideName(l)} mają więcej materiału (${Math.abs(w.material - b.material)} pkt)`),
    cmp('Struktura pionków', structB, structW, (l) => `zdrowsza struktura: ${sideName(l)}`, 1),
    cmp('Aktywność figur', w.mobility, b.mobility, (l) => `${sideName(l)} mają aktywniejsze figury (ruchliwość ${w.mobility} : ${b.mobility})`, 4),
    cmp('Kontrola centrum', w.centerControl + w.centerOccupancy * 2, b.centerControl + b.centerOccupancy * 2, (l) => `${sideName(l)} lepiej kontrolują centrum`, 2),
    cmp('Bezpieczeństwo króla', safetyW, safetyB, (l) => `bezpieczniejszy król: ${sideName(l)}`, 2),
    cmp('Przestrzeń', w.space, b.space, (l) => `${sideName(l)} mają więcej przestrzeni`, 4),
    cmp('Rozwój', w.developed, b.developed, (l) => `${sideName(l)} są lepiej rozwinięte`, 1),
  ];

  const plan: Record<Color, string[]> = { w: [], b: [] };
  for (const c of ['w', 'b'] as Color[]) {
    const me = c === 'w' ? w : b, op = c === 'w' ? b : w;
    const P = plan[c];
    if (me.material - op.material >= 2) P.push('Masz przewagę materialną – upraszczaj grę wymianami figur i unikaj kontrgry.');
    if (op.material - me.material >= 2) P.push('Brakuje Ci materiału – szukaj aktywnej gry i komplikacji zamiast wymian.');
    if (phase !== 'końcówka' && me.undeveloped.length) P.push(`Dokończ rozwój: figury lekkie stoją jeszcze na ${me.undeveloped.join(', ')}.`);
    if (!me.castled && me.canCastle && phase !== 'końcówka') P.push('Zrób roszadę – król w centrum jest narażony na atak.');
    if (me.passed.length) P.push(`Wolny pion na ${me.passed.join(', ')} – wspieraj go figurami i przesuwaj do przodu.`);
    if (op.isolated.length) P.push(`Pion izolowany przeciwnika na linii ${op.isolated.join(', ')} – zablokuj pole przed nim i atakuj go.`);
    if (op.doubled.length) P.push(`Zdublowane piony przeciwnika (linia ${op.doubled.join(', ')}) to trwała słabość do atakowania w końcówce.`);
    const freeOpen = openFiles.filter((f) => !me.openFileRooks.some((r) => r.startsWith(f)));
    if (freeOpen.length && phase !== 'debiut') P.push(`Zajmij otwartą linię ${freeOpen.join(', ')} wieżą.`);
    if (op.kingShield <= 1 && op.kingZoneAttacks >= 2 && phase !== 'końcówka') P.push('Król przeciwnika jest osłabiony – kieruj figury do ataku na niego.');
    if (me.mobility + 4 < op.mobility) P.push('Twoje figury są bierne – przestaw je na aktywniejsze pola.');
    if (me.bishopPair && !op.bishopPair) P.push('Masz parę gońców – otwieraj pozycję, aby zyskały siłę.');
    if (phase === 'końcówka') P.push('W końcówce aktywuj króla – przyprowadź go do centrum.');
    if (me.centerControl + 2 < op.centerControl && phase !== 'końcówka') P.push('Przeciwnik dominuje w centrum – zaatakuj je pionami (np. c/f) lub figurami.');
    if (!P.length) P.push('Pozycja zrównoważona – poprawiaj najgorzej ustawioną figurę i unikaj osłabień.');
  }
  return { w, b, openFiles, phase, verdicts, plan };
}
