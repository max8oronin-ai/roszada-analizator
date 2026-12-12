import { Chess, type Color, type PieceSymbol } from 'chess.js';

export type P = { type: PieceSymbol; color: Color };
export type Grid = (P | null)[]; // indeks = rank*8 + file, rank 0 = linia "1"

export const VALUE: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
export const NAME: Record<PieceSymbol, string> = { p: 'pion', n: 'skoczek', b: 'goniec', r: 'wieża', q: 'hetman', k: 'król' };
export const NAME_ACC: Record<PieceSymbol, string> = { p: 'piona', n: 'skoczka', b: 'gońca', r: 'wieżę', q: 'hetmana', k: 'króla' };
export const NAME_GEN: Record<PieceSymbol, string> = { p: 'piona', n: 'skoczka', b: 'gońca', r: 'wieży', q: 'hetmana', k: 'króla' };
export const SIDE = (c: Color) => (c === 'w' ? 'Białe' : 'Czarne');
export const SIDE_GEN = (c: Color) => (c === 'w' ? 'białych' : 'czarnych');

export const sqIdx = (sq: string) => (sq.charCodeAt(1) - 49) * 8 + (sq.charCodeAt(0) - 97);
export const idxSq = (i: number) => String.fromCharCode(97 + (i % 8)) + String.fromCharCode(49 + (i >> 3));
export const fileOf = (i: number) => i % 8;
export const rankOf = (i: number) => i >> 3;
export const other = (c: Color): Color => (c === 'w' ? 'b' : 'w');

export function gridFromFen(fen: string): Grid {
  const g: Grid = new Array(64).fill(null);
  const rows = fen.split(' ')[0].split('/');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r] ?? '') {
      if (/\d/.test(ch)) f += +ch;
      else {
        const color: Color = ch === ch.toUpperCase() ? 'w' : 'b';
        g[(7 - r) * 8 + f] = { type: ch.toLowerCase() as PieceSymbol, color };
        f++;
      }
    }
  }
  return g;
}

const KN = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KG = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
export const ORTHO = [[1, 0], [-1, 0], [0, 1], [0, -1]];
export const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

export function dirsOf(t: PieceSymbol): number[][] {
  if (t === 'r') return ORTHO;
  if (t === 'b') return DIAG;
  if (t === 'q') return [...ORTHO, ...DIAG];
  return [];
}

/** Pola atakowane przez figurę z pola i (z uwzględnieniem blokad). */
export function attacksFrom(g: Grid, i: number): number[] {
  const p = g[i];
  if (!p) return [];
  const f = fileOf(i), r = rankOf(i);
  const out: number[] = [];
  const add = (ff: number, rr: number) => {
    if (ff >= 0 && ff < 8 && rr >= 0 && rr < 8) out.push(rr * 8 + ff);
  };
  switch (p.type) {
    case 'p': {
      const d = p.color === 'w' ? 1 : -1;
      add(f - 1, r + d);
      add(f + 1, r + d);
      break;
    }
    case 'n': KN.forEach(([a, b]) => add(f + a, r + b)); break;
    case 'k': KG.forEach(([a, b]) => add(f + a, r + b)); break;
    default:
      for (const [df, dr] of dirsOf(p.type)) {
        let ff = f + df, rr = r + dr;
        while (ff >= 0 && ff < 8 && rr >= 0 && rr < 8) {
          const j = rr * 8 + ff;
          out.push(j);
          if (g[j]) break;
          ff += df; rr += dr;
        }
      }
  }
  return out;
}

export function attackers(g: Grid, target: number, color: Color): number[] {
  const out: number[] = [];
  for (let i = 0; i < 64; i++) {
    const p = g[i];
    if (p && p.color === color && attacksFrom(g, i).includes(target)) out.push(i);
  }
  return out;
}

/** Figury danego koloru, które są "wiszące": atakowane i niebronione albo atakowane przez tańszą figurę. */
export function hangingPieces(g: Grid, color: Color): { sq: number; piece: P; attackers: number[]; defenders: number[] }[] {
  const out: { sq: number; piece: P; attackers: number[]; defenders: number[] }[] = [];
  for (let i = 0; i < 64; i++) {
    const p = g[i];
    if (!p || p.color !== color || p.type === 'k') continue;
    const att = attackers(g, i, other(color));
    if (!att.length) continue;
    const def = attackers(g, i, color);
    const minAtt = Math.min(...att.map((a) => VALUE[g[a]!.type]));
    if (!def.length || minAtt < VALUE[p.type]) out.push({ sq: i, piece: p, attackers: att, defenders: def });
  }
  return out;
}

export function kingSq(g: Grid, color: Color): number {
  return g.findIndex((p) => p?.type === 'k' && p.color === color);
}

export function material(g: Grid, color: Color): number {
  return g.reduce((s, p) => (p && p.color === color && p.type !== 'k' ? s + VALUE[p.type] : s), 0);
}

export function uciToMove(fen: string, uci: string) {
  try {
    const c = new Chess(fen);
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
    return { move: m, after: c.fen() };
  } catch {
    return null;
  }
}

export function uciToSan(fen: string, uci: string): string {
  return uciToMove(fen, uci)?.move.san ?? uci;
}

/** Wariant UCI -> SAN z numeracją ruchów. */
export function pvToSan(fen: string, pv: string[], max = 99): { san: string[]; text: string; fens: string[] } {
  const c = new Chess(fen);
  const san: string[] = [];
  const fens: string[] = [];
  let text = '';
  const parts = fen.split(' ');
  let num = +parts[5] || 1;
  let turn = parts[1];
  for (let i = 0; i < pv.length && i < max; i++) {
    let m;
    try {
      m = c.move({ from: pv[i].slice(0, 2), to: pv[i].slice(2, 4), promotion: pv[i][4] || undefined });
    } catch {
      break;
    }
    if (turn === 'w') text += `${num}. ${m.san} `;
    else text += i === 0 ? `${num}… ${m.san} ` : `${m.san} `;
    if (turn === 'b') num++;
    turn = turn === 'w' ? 'b' : 'w';
    san.push(m.san);
    fens.push(c.fen());
  }
  return { san, text: text.trim(), fens };
}

/** FEN z odwróconą stroną na posunięciu ("ruch zerowy") – do wykrywania zagrożeń. Null, jeśli strona na ruchu jest w szachu. */
export function nullMoveFen(fen: string): string | null {
  try {
    const c = new Chess(fen);
    if (c.inCheck()) return null;
    const p = fen.split(' ');
    p[1] = p[1] === 'w' ? 'b' : 'w';
    p[3] = '-';
    const nf = p.join(' ');
    new Chess(nf);
    // nowa strona na ruchu nie może móc zbić króla
    const g = gridFromFen(nf);
    const k = kingSq(g, p[1] === 'w' ? 'b' : 'w');
    if (k < 0 || attackers(g, k, p[1] as Color).length) return null;
    return nf;
  } catch {
    return null;
  }
}

export function sideToMove(fen: string): Color {
  return fen.split(' ')[1] === 'b' ? 'b' : 'w';
}
