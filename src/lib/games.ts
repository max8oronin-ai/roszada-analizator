// Partie z botem: zapis wyników i szacowanie ratingu gracza.
import type { EloLevel } from './elo';

export type Result = 1 | 0.5 | 0;

export interface BotGame {
  id: number;
  level: EloLevel;
  user: 'w' | 'b';
  clean: boolean; // od pozycji początkowej i bez zmiany poziomu w trakcie
  hints: boolean; // gracz włączył podpowiedzi
  undo: number; // ile razy gracz zagrał inny ruch po cofnięciu
  done: null | { res: Result; why: string };
}

export interface GameRecord {
  id: number;
  level: EloLevel;
  user: 'w' | 'b';
  res: Result;
  why: string;
  clean: boolean;
  hints: boolean;
  undo: number;
  san: string[];
  accUser?: number | null;
  accBot?: number | null;
}

/** Do oceny siły liczą się tylko partie bez pomocy. */
export const counts = (g: GameRecord) => g.clean && !g.hints && !g.undo && g.level !== 'MAX';

/**
 * Szacowany rating gracza na tle botów: wzór Elo z ostrożnym założeniem startowym
 * (okolice poziomów, z którymi gra, ±250), żeby kilka wygranych z rzędu nie dało absurdalnej liczby.
 */
export function estimateRating(games: GameRecord[]): number | null {
  const g = games.filter(counts);
  if (!g.length) return null;
  const mean = g.reduce((s, x) => s + (x.level as number), 0) / g.length;
  let best = mean, bestLl = -Infinity;
  for (let r = 100; r <= 3200; r += 10) {
    let ll = -((r - mean) ** 2) / (2 * 250 * 250);
    for (const x of g) {
      const p = 1 / (1 + 10 ** (((x.level as number) - r) / 400));
      ll += x.res * Math.log(p) + (1 - x.res) * Math.log(1 - p);
    }
    if (ll > bestLl) { bestLl = ll; best = r; }
  }
  return Math.round(best / 10) * 10;
}

export const resultText = (r: Result) => (r === 1 ? 'wygrana' : r === 0 ? 'przegrana' : 'remis');

export function exportGames(games: GameRecord[]): string {
  return games.map((g) => {
    const flags = [!g.clean && 'niepełna partia', g.hints && 'z podpowiedziami', g.undo > 0 && `cofnięcia: ${g.undo}`].filter(Boolean);
    const moves = g.san.map((s, i) => (i % 2 ? s : `${i / 2 + 1}. ${s}`)).join(' ');
    const acc = g.accUser != null && g.accBot != null ? `, dokładność ja ${g.accUser.toFixed(0)}% / bot ${g.accBot.toFixed(0)}%` : '';
    return `Bot ${g.level}, gram ${g.user === 'w' ? 'białymi' : 'czarnymi'}: ${resultText(g.res)} (${g.why})${acc}${flags.length ? ` [${flags.join(', ')}]` : ''}\n${moves}`;
  }).join('\n\n');
}
