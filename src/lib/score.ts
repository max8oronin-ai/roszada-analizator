import type { PvLine, Score, SearchInfo } from '../engine/uci';

export const GAME_OVER_CP = 30000;

/** Ocena w centypionach (perspektywa białych); mat zamieniony na dużą liczbę. */
export function scoreToCp(s: Score): number {
  if (s.type === 'cp') return s.value;
  if (s.value === 0) return 0;
  const sign = s.value > 0 ? 1 : -1;
  return sign * (20000 - Math.abs(s.value) * 100);
}

/** Szansa wygranej białych w % (formuła Lichess). */
export function winPercent(s: Score): number {
  if (s.type === 'mate' && s.value !== 0) return s.value > 0 ? 100 : 0;
  if (s.type === 'cp' && Math.abs(s.value) >= GAME_OVER_CP) return s.value > 0 ? 100 : 0;
  const cp = Math.max(-1000, Math.min(1000, scoreToCp(s)));
  return 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1);
}

export function formatScore(s: Score | undefined | null): string {
  if (!s) return '—';
  if (s.type === 'mate') return s.value > 0 ? `#${s.value}` : `#-${Math.abs(s.value)}`;
  if (Math.abs(s.value) >= GAME_OVER_CP) return s.value > 0 ? '1-0' : '0-1';
  const v = s.value / 100;
  return (v > 0 ? '+' : '') + v.toFixed(2);
}

export function describeScore(s: Score | undefined | null): string {
  if (!s) return 'brak oceny';
  if (s.type === 'mate') return `${s.value > 0 ? 'Białe' : 'Czarne'} matują w ${Math.abs(s.value)} ${Math.abs(s.value) === 1 ? 'ruchu' : 'ruchach'}`;
  const cp = s.value;
  if (Math.abs(cp) >= GAME_OVER_CP) return cp > 0 ? 'Białe wygrały' : 'Czarne wygrały';
  const a = Math.abs(cp);
  const side = cp > 0 ? 'białe' : 'czarne';
  if (a < 30) return 'Pozycja równa';
  if (a < 80) return `Lekka przewaga: ${side}`;
  if (a < 200) return `Wyraźna przewaga: ${side}`;
  if (a < 500) return `Duża przewaga: ${side}`;
  return `Wygrywająca przewaga: ${side}`;
}

export type MoveClass = 'brilliant' | 'great' | 'best' | 'excellent' | 'good' | 'inaccuracy' | 'miss' | 'mistake' | 'blunder';

export const CLASS_INFO: Record<MoveClass, { label: string; symbol: string; color: string; bg: string }> = {
  brilliant: { label: 'Genialny', symbol: '!!', color: '#26c2a3', bg: 'bg-teal-500' },
  great: { label: 'Jedyny ruch', symbol: '!', color: '#5c8bb0', bg: 'bg-sky-600' },
  best: { label: 'Najlepszy', symbol: '★', color: '#81b64c', bg: 'bg-lime-600' },
  excellent: { label: 'Doskonały', symbol: '✓', color: '#81b64c', bg: 'bg-lime-700' },
  good: { label: 'Dobry', symbol: '✓', color: '#95b776', bg: 'bg-green-800' },
  inaccuracy: { label: 'Niedokładność', symbol: '?!', color: '#f7c631', bg: 'bg-yellow-500' },
  miss: { label: 'Przeoczenie (Miss)', symbol: '✗', color: '#ff7769', bg: 'bg-rose-500' },
  mistake: { label: 'Błąd', symbol: '?', color: '#ffa459', bg: 'bg-orange-500' },
  blunder: { label: 'Poważny błąd', symbol: '??', color: '#fa412d', bg: 'bg-red-600' },
};

export interface MoveVerdict {
  cls: MoveClass;
  winDrop: number; // spadek szans wygranej w punktach procentowych (perspektywa wykonującego ruch)
  cpLoss: number; // strata w centypionach (perspektywa wykonującego ruch, obcięta do 1500)
  bestUci?: string;
  evalBefore: Score;
  evalAfter: Score;
}

export function moverCp(s: Score, mover: 'w' | 'b') {
  const cp = Math.max(-1500, Math.min(1500, scoreToCp(s)));
  return mover === 'w' ? cp : -cp;
}

/**
 * Klasyfikacja ruchu na podstawie spadku szans wygranej (jak Lichess),
 * plus oznaczenia "Najlepszy", "Jedyny ruch" (duża przewaga nad 2. wariantem) i "Genialny" (najlepszy ruch-ofiara).
 */
export function classifyMove(
  before: SearchInfo,
  after: Score,
  playedUci: string,
  mover: 'w' | 'b',
  isSacrifice: boolean,
  /** Ocena przed poprzednim ruchem przeciwnika – do wykrywania "Miss" (niewykorzystany prezent). */
  prevEval?: Score,
): MoveVerdict | null {
  const top: PvLine | undefined = before.lines[0];
  if (!top) return null;
  const evalBefore = top.score;
  const wb = winPercent(evalBefore);
  const wa = winPercent(after);
  const drop = Math.max(0, mover === 'w' ? wb - wa : wa - wb);
  const cpLoss = Math.max(0, moverCp(evalBefore, mover) - moverCp(after, mover));
  const bestUci = top.pv[0];
  const isBest = playedUci === bestUci;
  let cls: MoveClass;
  if (!isBest && allowsMate(evalBefore, after, mover)) cls = drop >= 10 || moverCp(evalBefore, mover) > -800 ? 'blunder' : 'mistake';
  else if (!isBest && missesMate(evalBefore, after, mover)) cls = moverCp(after, mover) > 500 ? 'inaccuracy' : 'mistake';
  else if (isBest || drop < 1) {
    cls = isBest ? 'best' : 'excellent';
    const second = before.lines[1];
    const moverWin = mover === 'w' ? wb : 100 - wb;
    if (isBest && second) {
      const w2 = winPercent(second.score);
      const gap = mover === 'w' ? wb - w2 : w2 - wb;
      if (isSacrifice && moverWin > 40 && moverWin < 97 && gap > 5) cls = 'brilliant';
      else if (gap >= 20 && moverWin > 30) cls = 'great';
    }
  } else if (drop >= 30) cls = 'blunder';
  else if (drop >= 20) cls = 'mistake';
  else if (drop >= 10) cls = 'inaccuracy';
  else if (drop < 3) cls = 'excellent';
  else cls = 'good';

  // Ocena po samych szansach wygranej "nasyca się": przy +8 podstawienie wieży to tylko kilka punktów %.
  // Dla graczy na niskim poziomie wyraźna strata materiału zawsze jest błędem.
  const decided = Math.abs(scoreToCp(evalBefore)) >= GAME_OVER_CP || evalBefore.type === 'mate';
  if (!isBest && !decided) {
    if (cpLoss >= 450 && rank(cls) > rank('mistake')) cls = 'mistake';
    else if (cpLoss >= 220 && rank(cls) > rank('inaccuracy')) cls = 'inaccuracy';
  }

  // Miss: przeciwnik coś podstawił, a ruch tego nie wykorzystał (ale też niczego nie oddał względem stanu sprzed prezentu).
  if (!isBest && prevEval && ['inaccuracy', 'mistake', 'blunder'].includes(cls)) {
    const gift = moverCp(evalBefore, mover) - moverCp(prevEval, mover);
    const kept = moverCp(after, mover) - moverCp(prevEval, mover);
    if (gift >= 150 && kept >= -90) cls = 'miss';
  }
  return { cls, winDrop: drop, cpLoss, bestUci, evalBefore, evalAfter: after };
}

const ORDER: MoveClass[] = ['blunder', 'mistake', 'miss', 'inaccuracy', 'good', 'excellent', 'best', 'great', 'brilliant'];
const rank = (c: MoveClass) => ORDER.indexOf(c);

const matesFor = (s: Score, side: 'w' | 'b') =>
  (s.type === 'mate' && s.value !== 0 && (s.value > 0) === (side === 'w')) ||
  (s.type === 'cp' && Math.abs(s.value) >= GAME_OVER_CP && (s.value > 0) === (side === 'w'));
const opp = (c: 'w' | 'b') => (c === 'w' ? 'b' : 'w');
/** Ruch pozwala przeciwnikowi na wymuszonego mata, którego wcześniej nie było. */
function allowsMate(before: Score, after: Score, mover: 'w' | 'b') {
  return matesFor(after, opp(mover)) && !matesFor(before, opp(mover));
}
/** Był wymuszony mat dla wykonującego ruch, a po ruchu go nie ma. */
function missesMate(before: Score, after: Score, mover: 'w' | 'b') {
  return matesFor(before, mover) && !matesFor(after, mover);
}

/**
 * Szacunkowa pewność analizy (0–100). To heurystyka, nie wynik silnika:
 * łączy głębokość, stabilność najlepszego ruchu między głębokościami i przewagę nad 2. wariantem.
 */
export function confidence(info: SearchInfo | null): { value: number; label: string; parts: string[] } | null {
  if (!info || info.depth < 8 || !info.lines.length) return null;
  const depthF = Math.min(1, (info.depth - 6) / 16);
  const hist = info.bestHistory;
  const last = hist[hist.length - 1];
  let stable = 0;
  for (let i = hist.length - 1; i >= 0 && hist[i] === last; i--) stable++;
  const stabF = Math.min(1, stable / Math.max(4, hist.length * 0.5));
  let gapF = 0.5;
  if (info.lines[1]) {
    const gap = Math.abs(winPercent(info.lines[0].score) - winPercent(info.lines[1].score));
    gapF = Math.min(1, gap / 12);
  } else gapF = 1;
  const mateF = info.lines[0].score.type === 'mate' ? 1 : 0;
  const value = Math.round(100 * Math.min(1, 0.35 * depthF + 0.35 * stabF + 0.3 * gapF + 0.3 * mateF));
  const label = value >= 80 ? 'wysoka' : value >= 55 ? 'średnia' : 'niska';
  return {
    value,
    label,
    parts: [
      `głębokość ${info.depth}`,
      `ruch stabilny przez ${stable} ost. głębokości`,
      info.lines[1] ? `przewaga nad 2. wariantem: ${(Math.abs(winPercent(info.lines[0].score) - winPercent(info.lines[1].score))).toFixed(1)} pp` : 'jedyny analizowany wariant',
    ],
  };
}

export function formatNodes(n: number) {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' mld';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + ' mln';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + ' tys.';
  return String(n);
}
