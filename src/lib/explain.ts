// Uzasadnienia słowne. Fakty (ocena, warianty, przewaga) pochodzą z silnika;
// słowa dobierane są regułami na podstawie motywów taktycznych i geometrii ruchu.
import { Chess } from 'chess.js';
import type { Score, SearchInfo } from '../engine/uci';
import { gridFromFen, hangingPieces, idxSq, NAME_ACC, pvToSan, sideToMove, uciToMove } from './board';
import { describeScore, formatScore, moverCp, winPercent } from './score';
import { materialSwing, moveMotifs, pvMotifs } from './tactics';

export function explainMove(fen: string, uci: string, info?: SearchInfo | null): string[] {
  const res = uciToMove(fen, uci);
  if (!res) return [];
  const { move } = res;
  const out: string[] = [];
  const motifs = moveMotifs(fen, uci);
  for (const m of motifs) out.push(capitalize(m.text));

  const line = info?.lines.find((l) => l.pv[0] === uci);
  if (line) {
    if (line.score.type === 'mate' && (line.score.value > 0) === (move.color === 'w')) {
      out.unshift(`Prowadzi do wymuszonego mata w ${movesPl(Math.abs(line.score.value))}.`);
    }
    const swing = materialSwing(fen, line.pv, 6).delta * (move.color === 'w' ? 1 : -1);
    if (swing >= 2 && !motifs.some((m) => m.kind === 'winMaterial')) out.push(`W wariancie głównym wygrywa materiał (+${swing}).`);
    const later = pvMotifs(fen, line.pv, 5).filter((m) => (m.ply ?? 0) > 0 && m.side === move.color && ['fork', 'pin', 'skewer', 'discovered', 'mate', 'doubleCheck'].includes(m.kind));
    if (later[0]) out.push(`Przygotowuje motyw w dalszej kontynuacji: ${later[0].text}.`);
    const second = info?.lines.find((l) => l.pv[0] !== uci);
    if (second && info?.lines[0]?.pv[0] === uci) {
      const gap = Math.abs(winPercent(line.score) - winPercent(second.score));
      if (gap > 8) out.push(`Wyraźnie lepszy od alternatyw (kolejny wariant: ${uciToSanSafe(fen, second.pv[0])}, ${formatScore(second.score)}).`);
    }
  }

  if (!out.length) {
    const piece = move.piece;
    const fromRank = +move.from[1], toRank = +move.to[1];
    const back = move.color === 'w' ? fromRank === 1 : fromRank === 8;
    if ((piece === 'n' || piece === 'b') && back) out.push(`Rozwija ${NAME_ACC[piece]} i włącza go do gry.`);
    else if (piece === 'p' && ['d', 'e'].includes(move.to[0])) out.push('Zajmuje centrum pionem i zdobywa przestrzeń.');
    else if (piece === 'p' && (move.color === 'w' ? toRank >= 6 : toRank <= 3)) out.push('Przesuwa piona do przodu, zdobywając przestrzeń.');
    else if (piece === 'r') out.push('Aktywizuje wieżę.');
    else if (piece === 'k') out.push('Poprawia pozycję króla.');
    else out.push('Poprawia ustawienie figury – zysk widoczny dopiero w głębszej analizie silnika.');
  }
  if (line) out.push(`Ocena po tym ruchu: ${formatScore(line.score)} (${describeScore(line.score)}).`);
  return dedupe(out);
}

/** Dlaczego ruch był słaby: porównanie z najlepszym i odpowiedź (refutacja) przeciwnika. */
export function explainMistake(
  fenBefore: string, playedUci: string, before: SearchInfo, afterInfo: SearchInfo | null, afterScore: Score,
): string[] {
  const mover = sideToMove(fenBefore);
  const out: string[] = [];
  const best = before.lines[0];
  const evB = best.score;
  out.push(`Ocena zmieniła się z ${formatScore(evB)} na ${formatScore(afterScore)} (strata ok. ${Math.round(Math.max(0, moverCp(evB, mover) - moverCp(afterScore, mover)))} cp).`);
  if (evB.type === 'mate' && (evB.value > 0) === (mover === 'w') && !(afterScore.type === 'mate' && (afterScore.value > 0) === (mover === 'w'))) {
    out.push(`Przegapiony mat w ${movesPl(Math.abs(evB.value))}!`);
  }
  if (afterScore.type === 'mate' && (afterScore.value > 0) !== (mover === 'w')) {
    out.push(`Ten ruch pozwala przeciwnikowi zamatować w ${movesPl(Math.abs(afterScore.value))}.`);
  }
  const played = uciToMove(fenBefore, playedUci);
  if (played) {
    const g = gridFromFen(played.after);
    const hangBefore = new Set(hangingPieces(gridFromFen(fenBefore), mover).map((h) => h.sq));
    for (const h of hangingPieces(g, mover)) {
      if (!hangBefore.has(h.sq) || idxSq(h.sq) === played.move.to) out.push(`Zostawia ${NAME_ACC[h.piece.type]} na ${idxSq(h.sq)} bez wystarczającej obrony.`);
    }
    for (const h of hangingPieces(gridFromFen(fenBefore), mover)) {
      if (g[h.sq] && g[h.sq]!.color === mover && hangingPieces(g, mover).some((x) => x.sq === h.sq)) out.push(`Nie reaguje na zagrożenie: ${NAME_ACC[h.piece.type]} na ${idxSq(h.sq)} nadal wisi.`);
    }
  }
  const ref = afterInfo?.lines[0];
  if (ref && played) {
    const { san, text } = pvToSan(played.after, ref.pv, 6);
    if (san[0]) {
      const refMotifs = moveMotifs(played.after, ref.pv[0]).filter((m) => !['defend', 'escape', 'castle'].includes(m.kind));
      out.push(`Odpowiedź przeciwnika: ${san[0]}${refMotifs.length ? ' – ' + refMotifs.map((m) => m.text).join('; ') : ''}.`);
      const sw = materialSwing(played.after, ref.pv, 8).delta * (mover === 'w' ? 1 : -1);
      if (sw <= -2) out.push(`W tej kontynuacji tracisz materiał (${sw}): ${text}`);
      else out.push(`Przewidywana kontynuacja: ${text}`);
    }
  }
  if (best.pv[0] !== playedUci) {
    const bestSan = uciToSanSafe(fenBefore, best.pv[0]);
    const why = explainMove(fenBefore, best.pv[0], before).filter((s) => !s.startsWith('Ocena po'))[0];
    out.push(`Lepsze było ${bestSan} (${formatScore(best.score)})${why ? ': ' + why.charAt(0).toLowerCase() + why.slice(1) : ''}`);
  }
  return dedupe(out);
}

export function uciToSanSafe(fen: string, uci: string) {
  try {
    const c = new Chess(fen);
    return c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] || undefined }).san;
  } catch {
    return uci;
  }
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + (/[.!]$/.test(s) ? '' : '.');
const dedupe = (a: string[]) => [...new Set(a)];

export function movesPl(n: number) {
  if (n === 1) return '1 ruchu';
  return `${n} ruchach`;
}
