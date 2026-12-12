// Wykrywanie motywów taktycznych na podstawie geometrii szachownicy.
// Silnik dostarcza warianty i ocenę; tutaj nazywamy motywy, które w nich występują.
import { Chess, type Color } from 'chess.js';
import {
  attackers, attacksFrom, dirsOf, fileOf, gridFromFen, hangingPieces, idxSq, kingSq, material, NAME, NAME_ACC, NAME_GEN,
  other, rankOf, SIDE, sqIdx, VALUE, type Grid,
} from './board';

export type MotifKind =
  | 'mate' | 'check' | 'doubleCheck' | 'fork' | 'pin' | 'skewer' | 'discovered' | 'capture' | 'promotion'
  | 'sacrifice' | 'hangingTarget' | 'winMaterial' | 'castle' | 'mateThreat' | 'escape' | 'defend';

export interface Motif {
  kind: MotifKind;
  text: string;
  side: Color;
  ply?: number;
  san?: string;
  squares?: string[];
}

export const MOTIF_LABEL: Record<MotifKind, string> = {
  mate: 'Mat', check: 'Szach', doubleCheck: 'Podwójny szach', fork: 'Widełki', pin: 'Związanie', skewer: 'Rentgen',
  discovered: 'Odkryty atak', capture: 'Bicie', promotion: 'Promocja', sacrifice: 'Ofiara', hangingTarget: 'Atak na niebronioną figurę',
  winMaterial: 'Zysk materiału', castle: 'Roszada', mateThreat: 'Groźba mata', escape: 'Ucieczka figury', defend: 'Obrona',
};

type LineRel = { kind: 'pin' | 'skewer'; key: string; attacker: number; front: number; back: number; absolute: boolean };

/** Wszystkie związania i rentgeny wywierane przez figury liniowe koloru `color`. */
export function lineRelations(g: Grid, color: Color): LineRel[] {
  const out: LineRel[] = [];
  for (let i = 0; i < 64; i++) {
    const p = g[i];
    if (!p || p.color !== color || !['b', 'r', 'q'].includes(p.type)) continue;
    for (const [df, dr] of dirsOf(p.type)) {
      let f = fileOf(i) + df, r = rankOf(i) + dr;
      let front = -1;
      while (f >= 0 && f < 8 && r >= 0 && r < 8) {
        const j = r * 8 + f;
        const q = g[j];
        if (q) {
          if (front < 0) {
            if (q.color === color) break;
            front = j;
          } else {
            if (q.color === color) break;
            const fp = g[front]!;
            if (q.type === 'k' && fp.type !== 'k') {
              out.push({ kind: 'pin', key: `pin${i}-${front}-${j}`, attacker: i, front, back: j, absolute: true });
            } else if (fp.type !== 'k' && VALUE[q.type] > VALUE[fp.type] && VALUE[p.type] < VALUE[q.type]) {
              out.push({ kind: 'pin', key: `pin${i}-${front}-${j}`, attacker: i, front, back: j, absolute: false });
            } else if ((fp.type === 'k' || VALUE[fp.type] > VALUE[q.type]) && VALUE[q.type] >= 3 && (fp.type === 'k' || VALUE[fp.type] > VALUE[p.type])) {
              out.push({ kind: 'skewer', key: `sk${i}-${front}-${j}`, attacker: i, front, back: j, absolute: fp.type === 'k' });
            }
            break;
          }
        }
        f += df; r += dr;
      }
    }
  }
  return out;
}

function between(a: number, b: number, x: number): boolean {
  const df = Math.sign(fileOf(b) - fileOf(a)), dr = Math.sign(rankOf(b) - rankOf(a));
  let f = fileOf(a) + df, r = rankOf(a) + dr;
  while (f !== fileOf(b) || r !== rankOf(b)) {
    if (r * 8 + f === x) return true;
    f += df; r += dr;
    if (f < 0 || f > 7 || r < 0 || r > 7) return false;
  }
  return false;
}

/** Motywy, które tworzy konkretny ruch (UCI) w pozycji `fen`. */
export function moveMotifs(fen: string, uci: string): Motif[] {
  const chess = new Chess(fen);
  let mv;
  try {
    mv = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined });
  } catch {
    return [];
  }
  const me = mv.color;
  const op = other(me);
  const before = gridFromFen(fen);
  const after = gridFromFen(chess.fen());
  const to = sqIdx(mv.to), from = sqIdx(mv.from);
  const out: Motif[] = [];
  const san = mv.san;
  const piece = after[to]!;

  if (chess.isCheckmate()) out.push({ kind: 'mate', side: me, san, text: `${san} daje mata!` });

  const ek = kingSq(after, op);
  const checkers = ek >= 0 ? attackers(after, ek, me) : [];
  if (checkers.length >= 2) out.push({ kind: 'doubleCheck', side: me, san, text: `${san} – podwójny szach, król musi uciekać`, squares: checkers.map(idxSq) });
  else if (checkers.length === 1 && !chess.isCheckmate()) {
    if (checkers[0] !== to) out.push({ kind: 'discovered', side: me, san, text: `${san} – odkryty szach (${NAME[after[checkers[0]]!.type]} z ${idxSq(checkers[0])})`, squares: [idxSq(checkers[0])] });
    else out.push({ kind: 'check', side: me, san, text: `${san} daje szacha` });
  }

  if (mv.isKingsideCastle() || mv.isQueensideCastle()) out.push({ kind: 'castle', side: me, san, text: 'Roszada – król w bezpiecznym miejscu, wieża wchodzi do gry' });

  if (mv.captured) {
    const capVal = VALUE[mv.captured];
    const recapture = attackers(after, to, op).length > 0;
    const gain = recapture ? capVal - VALUE[mv.piece] : capVal;
    out.push({
      kind: 'capture', side: me, san,
      text: recapture ? `${san} bije ${NAME_ACC[mv.captured]}` : `${san} bije niebronionego ${NAME_ACC[mv.captured]}`,
    });
    if (!recapture && capVal >= 1) out.push({ kind: 'winMaterial', side: me, san, text: `zysk materiału (+${capVal})` });
    else if (gain >= 2) out.push({ kind: 'winMaterial', side: me, san, text: `korzystna wymiana (+${gain})` });
  }
  if (mv.promotion) out.push({ kind: 'promotion', side: me, san, text: `${san} – promocja na ${NAME_ACC[mv.promotion]}` });

  // widełki: ruszona figura atakuje ≥2 wartościowe cele
  const targets = attacksFrom(after, to).filter((j) => {
    const q = after[j];
    if (!q || q.color === me) return false;
    if (q.type === 'k') return true;
    const defended = attackers(after, j, op).length > 0;
    return VALUE[q.type] >= 3 && (VALUE[q.type] > VALUE[piece.type] || !defended);
  });
  if (targets.length >= 2) {
    out.push({
      kind: 'fork', side: me, san, squares: targets.map(idxSq),
      text: `widełki: ${NAME[piece.type]} na ${mv.to} atakuje ${targets.map((j) => `${NAME_ACC[after[j]!.type]} (${idxSq(j)})`).join(' i ')}`,
    });
  }

  // odkryty atak (nie szach): figura liniowa za polem wyjścia atakuje teraz cenny cel
  for (let s = 0; s < 64; s++) {
    const q = after[s];
    if (!q || q.color !== me || s === to || !['b', 'r', 'q'].includes(q.type)) continue;
    const nowAtt = attacksFrom(after, s);
    const prevAtt = new Set(attacksFrom(before, s));
    for (const j of nowAtt) {
      const t = after[j];
      if (!t || t.color !== op || t.type === 'k' || prevAtt.has(j)) continue;
      if (!between(s, j, from)) continue;
      if (VALUE[t.type] > VALUE[q.type] || attackers(after, j, op).length === 0) {
        out.push({ kind: 'discovered', side: me, san, squares: [idxSq(s), idxSq(j)], text: `odkryty atak: ${NAME[q.type]} z ${idxSq(s)} uderza w ${NAME_ACC[t.type]} na ${idxSq(j)}` });
      }
    }
  }

  // nowe związania / rentgeny
  const prevKeys = new Set(lineRelations(before, me).map((x) => x.key));
  for (const rel of lineRelations(after, me)) {
    if (prevKeys.has(rel.key)) continue;
    const fp = after[rel.front]!, bp = after[rel.back]!;
    if (rel.kind === 'pin') {
      out.push({
        kind: 'pin', side: me, san, squares: [idxSq(rel.attacker), idxSq(rel.front), idxSq(rel.back)],
        text: `${rel.absolute ? 'związanie absolutne' : 'związanie'}: ${NAME[fp.type]} na ${idxSq(rel.front)} nie może się ruszyć bez odsłonięcia ${rel.absolute ? 'króla' : NAME_GEN[bp.type]}`,
      });
    } else {
      out.push({
        kind: 'skewer', side: me, san, squares: [idxSq(rel.attacker), idxSq(rel.front), idxSq(rel.back)],
        text: `rentgen: ${NAME[fp.type]} na ${idxSq(rel.front)} musi zejść z linii, odsłaniając ${NAME_ACC[bp.type]} na ${idxSq(rel.back)}`,
      });
    }
  }

  // ofiara: figura stoi na polu, gdzie można ją tanio zabić
  const att = attackers(after, to, op);
  if (att.length && piece.type !== 'k') {
    const def = attackers(after, to, me);
    const minAtt = Math.min(...att.map((a) => VALUE[after[a]!.type]));
    const capVal = mv.captured ? VALUE[mv.captured] : 0;
    const exposed = !def.length || minAtt < VALUE[piece.type];
    if (exposed && VALUE[piece.type] - capVal >= 2) {
      out.push({ kind: 'sacrifice', side: me, san, text: `ofiara: ${NAME[piece.type]} na ${mv.to} może zostać zbity` });
    }
  }

  // atak na niebronioną figurę
  if (!targets.length) {
    for (const j of attacksFrom(after, to)) {
      const t = after[j];
      if (t && t.color === op && t.type !== 'k' && VALUE[t.type] >= 3 && !attackers(after, j, op).length && !attacksFrom(before, from).includes(j)) {
        out.push({ kind: 'hangingTarget', side: me, san, squares: [idxSq(j)], text: `atakuje niebronionego ${NAME_ACC[t.type]} na ${idxSq(j)}` });
      }
    }
  }

  // ucieczka / obrona
  const hangBefore = hangingPieces(before, me);
  const hangAfter = new Set(hangingPieces(after, me).map((h) => h.sq));
  if (hangBefore.some((h) => h.sq === from) && !hangAfter.has(to)) out.push({ kind: 'escape', side: me, san, text: `wycofuje zagrożonego ${NAME_ACC[mv.piece]} spod ataku` });
  for (const h of hangBefore) {
    if (h.sq !== from && !hangAfter.has(h.sq) && after[h.sq]?.color === me) {
      out.push({ kind: 'defend', side: me, san, text: `broni zagrożonego ${NAME_ACC[h.piece.type]} na ${idxSq(h.sq)}` });
    }
  }
  return out;
}

/** Bilans materiału (białe − czarne) po rozegraniu `plies` półruchów wariantu. */
export function materialSwing(fen: string, pv: string[], plies: number): { delta: number; fenEnd: string } {
  const c = new Chess(fen);
  const g0 = gridFromFen(fen);
  const m0 = material(g0, 'w') - material(g0, 'b');
  for (let i = 0; i < Math.min(plies, pv.length); i++) {
    try {
      c.move({ from: pv[i].slice(0, 2), to: pv[i].slice(2, 4), promotion: pv[i][4] || undefined });
    } catch {
      break;
    }
  }
  const g1 = gridFromFen(c.fen());
  return { delta: material(g1, 'w') - material(g1, 'b') - m0, fenEnd: c.fen() };
}

/** Motywy w całym wariancie (każdy półruch). */
export function pvMotifs(fen: string, pv: string[], plies = 6): Motif[] {
  const out: Motif[] = [];
  const c = new Chess(fen);
  for (let i = 0; i < Math.min(plies, pv.length); i++) {
    const f = c.fen();
    const ms = moveMotifs(f, pv[i]).filter((m) => !['defend', 'escape'].includes(m.kind));
    ms.forEach((m) => out.push({ ...m, ply: i }));
    try {
      c.move({ from: pv[i].slice(0, 2), to: pv[i].slice(2, 4), promotion: pv[i][4] || undefined });
    } catch {
      break;
    }
  }
  return out;
}

/** Statyczny obraz taktyczny bieżącej pozycji. */
export function positionTactics(fen: string) {
  const g = gridFromFen(fen);
  const res: { side: Color; text: string; squares: string[] }[] = [];
  for (const color of ['w', 'b'] as Color[]) {
    for (const h of hangingPieces(g, color)) {
      res.push({
        side: color, squares: [idxSq(h.sq)],
        text: `${SIDE(color)}: ${NAME[h.piece.type]} na ${idxSq(h.sq)} jest ${h.defenders.length ? 'atakowany przez tańszą figurę' : 'niebroniony i atakowany'}`,
      });
    }
    for (const rel of lineRelations(g, other(color))) {
      const fp = g[rel.front]!;
      if (rel.kind === 'pin') res.push({ side: color, squares: [idxSq(rel.front)], text: `${SIDE(color)}: ${NAME[fp.type]} na ${idxSq(rel.front)} jest związany${rel.absolute ? ' z królem' : ''}` });
    }
  }
  return res;
}
