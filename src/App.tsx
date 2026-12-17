import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Chess, DEFAULT_POSITION, validateFen, type Color } from 'chess.js';
import { Chessboard, type PieceDropHandlerArgs, type SquareHandlerArgs } from 'react-chessboard';
import { getEngines, type Score, type SearchInfo } from './engine/uci';
import { attackers, gridFromFen, kingSq, nullMoveFen, other, sideToMove, uciToSan } from './lib/board';
import { chooseEloMove, ELO_LEVELS, eloProfile, levelLabel, type EloChoice, type EloLevel } from './lib/elo';
import { CLASS_INFO, classifyMove, formatScore, GAME_OVER_CP, type MoveVerdict } from './lib/score';
import { moveMotifs } from './lib/tactics';
import { accuracyOf, AnalysisPanel, MODES, type HistMove, type Mode } from './components/AnalysisPanel';
import { counts, estimateRating, exportGames, resultText, type BotGame, type GameRecord, type Result } from './lib/games';
import { Btn, Card, EvalBar, ScoreBadge } from './components/ui';

const REVIEW_DEPTH = 12;
const uciToMoveObj = (u: string) => ({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
const PIECES = ['wK', 'wQ', 'wR', 'wB', 'wN', 'wP', 'bK', 'bQ', 'bR', 'bB', 'bN', 'bP'];
const GLYPH: Record<string, string> = { K: '♚', Q: '♛', R: '♜', B: '♝', N: '♞', P: '♟' };

interface LogEntry { id: number; time: number; fen: string; label: string; mode: Mode; best: string; score: Score | null; depth: number; nodes: number }

function load<T>(key: string, def: T): T {
  try {
    const v = localStorage.getItem('roszada-analizator.' + key);
    return v ? (JSON.parse(v) as T) : def;
  } catch {
    return def;
  }
}
function save(key: string, v: unknown) {
  try { localStorage.setItem('roszada-analizator.' + key, JSON.stringify(v)); } catch { /* pełna pamięć */ }
}

function terminalInfo(fen: string): { info: SearchInfo; text: string } | null {
  let c: Chess;
  try { c = new Chess(fen); } catch { return null; }
  if (!c.isGameOver()) return null;
  let score: Score = { type: 'cp', value: 0 };
  let text = 'Remis';
  if (c.isCheckmate()) {
    score = { type: 'cp', value: c.turn() === 'w' ? -GAME_OVER_CP : GAME_OVER_CP };
    text = `Mat – wygrywają ${c.turn() === 'w' ? 'czarne' : 'białe'}`;
  } else if (c.isStalemate()) text = 'Pat – remis';
  else if (c.isInsufficientMaterial()) text = 'Remis – niewystarczający materiał';
  else text = 'Remis (zasada 50 ruchów)';
  return { text, info: { fen, depth: 0, seldepth: 0, nodes: 0, nps: 0, time: 0, lines: [{ multipv: 1, depth: 0, score, pv: [] }], bestHistory: [], done: true } };
}

function editPosFromFen(fen: string): Record<string, string> {
  const out: Record<string, string> = {};
  const g = gridFromFen(fen);
  g.forEach((p, i) => {
    if (p) out[String.fromCharCode(97 + (i % 8)) + (Math.floor(i / 8) + 1)] = p.color + p.type.toUpperCase();
  });
  return out;
}

function fenFromEdit(pos: Record<string, string>, turn: Color, castle: string): string {
  const rows: string[] = [];
  for (let r = 8; r >= 1; r--) {
    let row = '', empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = pos[String.fromCharCode(97 + f) + r];
      if (!p) { empty++; continue; }
      if (empty) { row += empty; empty = 0; }
      row += p[0] === 'w' ? p[1] : p[1].toLowerCase();
    }
    if (empty) row += empty;
    rows.push(row);
  }
  const ok = (s: string, p: string) => pos[s] === p;
  let c = '';
  if (castle.includes('K') && ok('e1', 'wK') && ok('h1', 'wR')) c += 'K';
  if (castle.includes('Q') && ok('e1', 'wK') && ok('a1', 'wR')) c += 'Q';
  if (castle.includes('k') && ok('e8', 'bK') && ok('h8', 'bR')) c += 'k';
  if (castle.includes('q') && ok('e8', 'bK') && ok('a8', 'bR')) c += 'q';
  return `${rows.join('/')} ${turn} ${c || '-'} - 0 1`;
}

function checkFen(fen: string): string | null {
  const v = validateFen(fen);
  if (!v.ok) return v.error ?? 'Niepoprawny FEN';
  const g = gridFromFen(fen);
  if (g.filter((p) => p?.type === 'k' && p.color === 'w').length !== 1 || g.filter((p) => p?.type === 'k' && p.color === 'b').length !== 1) return 'Każda strona musi mieć dokładnie jednego króla.';
  if (g.some((p, i) => p?.type === 'p' && (i < 8 || i >= 56))) return 'Piony nie mogą stać na 1. ani 8. linii.';
  const stm = sideToMove(fen);
  const k = kingSq(g, other(stm));
  if (attackers(g, k, stm).length) return 'Król strony, która nie jest na ruchu, nie może być w szachu.';
  return null;
}

export default function App() {
  const engines = useMemo(() => getEngines(), []);
  const [ready, setReady] = useState(false);
  const [engineName, setEngineName] = useState('Stockfish');

  const [startFen, setStartFen] = useState<string>(() => load('startFen', DEFAULT_POSITION));
  const [moves, setMoves] = useState<HistMove[]>(() => load('moves', []));
  const [cursor, setCursor] = useState<number>(() => load('cursor', 0));
  const [mode, setMode] = useState<Mode>(() => load('mode', 'full'));
  const [eloIdx, setEloIdx] = useState<number>(() => Math.max(0, ELO_LEVELS.indexOf(load<EloLevel>('poziomElo', 400))));
  const [depth, setDepth] = useState<number>(() => load('depth', 18));
  const [multipv, setMultipv] = useState<number>(() => load('multipv', 3));
  const [orientation, setOrientation] = useState<'white' | 'black'>(() => (load<string>('botSide', 'none') === 'w' ? 'black' : 'white'));
  const [botSide, setBotSide] = useState<'none' | Color>(() => load('botSide', 'none'));
  const [game, setGame] = useState<BotGame | null>(() => load('game', null));
  const [records, setRecords] = useState<GameRecord[]>(() => load('partie', []));
  const [analysisOn, setAnalysisOn] = useState(true);
  const [showArrows, setShowArrows] = useState(true);

  const [cache, setCache] = useState<Record<string, SearchInfo>>({});
  const cacheRef = useRef(cache);
  cacheRef.current = cache;
  const [live, setLive] = useState<SearchInfo | null>(null);
  const [threat, setThreat] = useState<SearchInfo | null>(null);
  const [eloChoice, setEloChoice] = useState<EloChoice | null>(null);
  const [reroll, setReroll] = useState(0);
  const [log, setLog] = useState<LogEntry[]>(() => load('log', []));

  const [selected, setSelected] = useState<string | null>(null);
  const [promo, setPromo] = useState<{ from: string; to: string; color: Color } | null>(null);
  const [edit, setEdit] = useState<null | { pos: Record<string, string>; turn: Color; castle: string; tool: string; error?: string }>(null);
  const [fenInput, setFenInput] = useState('');
  const [pgnInput, setPgnInput] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const level = ELO_LEVELS[eloIdx];
  const safeCursor = Math.min(cursor, moves.length);
  const fen = safeCursor === 0 ? startFen : moves[safeCursor - 1].fenAfter;
  const terminal = useMemo(() => terminalInfo(fen), [fen]);
  const chess = useMemo(() => new Chess(fen), [fen]);
  const turn = chess.turn();
  // Gra z botem bez podpowiedzi: do końca partii nie pokazujemy żadnych ocen.
  const playing = !!game && !game.done && botSide !== 'none';
  const hidden = playing && !game.hints;

  useEffect(() => { engines.analysis.ready.then(() => { setReady(true); setEngineName(engines.analysis.name); }); }, [engines]);
  useEffect(() => { save('startFen', startFen); save('moves', moves); save('cursor', safeCursor); }, [startFen, moves, safeCursor]);
  useEffect(() => { save('mode', mode); save('poziomElo', ELO_LEVELS[eloIdx]); save('depth', depth); save('multipv', multipv); }, [mode, eloIdx, depth, multipv]);
  useEffect(() => { save('botSide', botSide); save('game', game); save('partie', records); }, [botSide, game, records]);
  useEffect(() => { save('log', log.slice(0, 200)); }, [log]);
  useEffect(() => { if (notice) { const t = setTimeout(() => setNotice(null), 3500); return () => clearTimeout(t); } }, [notice]);

  const storeCache = useCallback((info: SearchInfo) => {
    setCache((c) => {
      const old = c[info.fen];
      if (old && (old.depth > info.depth || (old.depth === info.depth && old.lines.length >= info.lines.length))) return c;
      return { ...c, [info.fen]: info };
    });
  }, []);

  const moveLabel = useCallback((f: string) => {
    if (safeCursor === 0) return 'Pozycja początkowa';
    const m = moves[safeCursor - 1];
    return m.fenAfter === f ? `po ${Math.floor((safeCursor - 1) / 2) + 1}${m.color === 'w' ? '.' : '…'} ${m.san}` : 'pozycja';
  }, [moves, safeCursor]);

  // ── Analiza na żywo (pełna siła Stockfisha, MultiPV) ─────────────────────────────
  useEffect(() => {
    if (!ready || edit || !analysisOn || hidden) return;
    if (terminal) { setLive(terminal.info); setThreat(null); return; }
    const mpv = mode === 'full' ? Math.max(multipv, 3) : multipv;
    const legal = new Chess(fen).moves().length;
    const ac = new AbortController();
    const wantThreat = mode === 'full' || mode === 'tactical';
    (async () => {
      const cached = cacheRef.current[fen];
      let info: SearchInfo;
      if (cached && cached.depth >= depth && cached.lines.length >= Math.min(mpv, legal)) {
        info = cached;
        setLive(cached);
      } else {
        setLive(null);
        info = await engines.analysis.search({ fen, depth, multipv: mpv, signal: ac.signal, onUpdate: (i) => { if (!ac.signal.aborted) setLive(i); } });
        if (ac.signal.aborted) return;
        storeCache(info);
        const top = info.lines[0];
        setLog((l) => [{ id: Date.now(), time: Date.now(), fen, label: moveLabel(fen), mode, best: top?.pv[0] ? uciToSan(fen, top.pv[0]) : '—', score: top?.score ?? null, depth: info.depth, nodes: info.nodes }, ...l].slice(0, 200));
      }
      if (wantThreat) {
        setThreat(null);
        const nf = nullMoveFen(fen);
        if (nf) {
          const t = await engines.analysis.search({ fen: nf, depth: Math.min(depth, 14), multipv: 1, signal: ac.signal });
          if (!ac.signal.aborted) setThreat(t);
        }
      }
    })();
    return () => ac.abort();
  }, [fen, depth, multipv, mode, ready, edit, analysisOn, hidden]); // eslint-disable-line

  // ── Przegląd partii w tle (klasyfikacja każdego ruchu) ───────────────────────────
  const reviewFens = useMemo(() => [startFen, ...moves.map((m) => m.fenAfter)], [startFen, moves]);
  useEffect(() => {
    if (!ready) return;
    const ac = new AbortController();
    const order = reviewFens.map((f, i) => ({ f, i })).sort((a, b) => Math.abs(a.i - safeCursor + 0.5) - Math.abs(b.i - safeCursor + 0.5));
    (async () => {
      for (const { f } of order) {
        if (ac.signal.aborted) return;
        if (terminalInfo(f)) continue;
        const c = cacheRef.current[f];
        if (c && c.depth >= REVIEW_DEPTH) continue;
        const info = await engines.review.search({ fen: f, depth: REVIEW_DEPTH, multipv: 2, signal: ac.signal });
        if (!info.aborted) storeCache(info);
      }
    })();
    return () => ac.abort();
  }, [reviewFens, ready]); // eslint-disable-line

  const reviewProgress = useMemo(() => ({
    total: reviewFens.length,
    done: reviewFens.filter((f) => terminalInfo(f) || (cache[f] && cache[f].depth >= REVIEW_DEPTH)).length,
  }), [reviewFens, cache]);

  const verdicts: (MoveVerdict | null)[] = useMemo(() => moves.map((m, i) => {
    const before = cache[m.fenBefore];
    const after = terminalInfo(m.fenAfter)?.info.lines[0].score ?? cache[m.fenAfter]?.lines[0]?.score;
    if (!before || !after || !before.lines[0]?.pv.length) return null;
    const sac = moveMotifs(m.fenBefore, m.uci).some((x) => x.kind === 'sacrifice');
    // "Miss" tylko gdy najlepszy ruch coś zdobywał (bicie, szach, promocja) – inaczej to zwykły błąd.
    let grabs = false;
    try { const b = new Chess(m.fenBefore).move(uciToMoveObj(before.lines[0].pv[0])); grabs = !!b.captured || !!b.promotion || b.san.includes('+') || b.san.includes('#'); } catch { /* */ }
    const prev = i > 0 && grabs ? cache[moves[i - 1].fenBefore]?.lines[0]?.score : undefined;
    return classifyMove(before, after, m.uci, m.color, sac, prev);
  }), [moves, cache]);

  // ── Ruchy ─────────────────────────────────────────────────────────────────────
  const playMove = useCallback((from: string, to: string, promotion?: string, by: HistMove['by'] = 'user'): boolean => {
    const c = new Chess(fen);
    let mv;
    try { mv = c.move({ from, to, promotion }); } catch { return false; }
    const hm: HistMove = { san: mv.san, uci: from + to + (mv.promotion ?? ''), from, to, color: mv.color, fenBefore: fen, fenAfter: c.fen(), by };
    setSelected(null);
    if (safeCursor < moves.length && moves[safeCursor].uci === hm.uci) { setCursor(safeCursor + 1); return true; }
    if (safeCursor < moves.length && by === 'user') setGame((g) => (g && !g.done ? { ...g, undo: g.undo + 1 } : g));
    setMoves([...moves.slice(0, safeCursor), hm]);
    setCursor(safeCursor + 1);
    return true;
  }, [fen, moves, safeCursor]);

  const playLine = useCallback((lineFen: string, pv: string[], plies: number) => {
    if (lineFen !== fen) return;
    const c = new Chess(fen);
    const add: HistMove[] = [];
    for (let i = 0; i < plies && i < pv.length; i++) {
      const before = c.fen();
      let mv;
      try { mv = c.move({ from: pv[i].slice(0, 2), to: pv[i].slice(2, 4), promotion: pv[i][4] || undefined }); } catch { break; }
      add.push({ san: mv.san, uci: pv[i], from: mv.from, to: mv.to, color: mv.color, fenBefore: before, fenAfter: c.fen(), by: 'line' });
    }
    if (!add.length) return;
    if (plies === 1) { playMove(add[0].from, add[0].to, add[0].uci[4], 'user'); return; }
    setMoves([...moves.slice(0, safeCursor), ...add]);
    setCursor(safeCursor + 1);
    // animacja wariantu krok po kroku
    add.slice(1).forEach((_, i) => setTimeout(() => setCursor((cur) => cur + 1), 550 * (i + 1)));
  }, [fen, moves, safeCursor, playMove]);

  // ── Bot / rekomendacja ELO ────────────────────────────────────────────────────
  const botTurn = botSide === turn && safeCursor === moves.length && !edit && !terminal && !game?.done;
  useEffect(() => {
    if (!ready) return;
    const showElo = mode === 'elo' && !edit && !terminal && !hidden;
    if (!botTurn && !showElo) return;
    const ac = new AbortController();
    (async () => {
      const t0 = performance.now();
      const choice = await chooseEloMove(engines.bot, fen, level, depth, ac.signal);
      if (!choice || ac.signal.aborted) return;
      setEloChoice(choice);
      if (botTurn) {
        await new Promise((r) => setTimeout(r, Math.max(0, 500 - (performance.now() - t0))));
        if (!ac.signal.aborted) playMove(choice.uci.slice(0, 2), choice.uci.slice(2, 4), choice.uci[4], 'bot');
      }
    })();
    return () => ac.abort();
  }, [fen, botTurn, mode, level, ready, edit, reroll, hidden]); // eslint-disable-line

  // ── Partia z botem: start, koniec, zapis wyniku ───────────────────────────────────
  const newGame = (user: Color, clean: boolean) => setGame({ id: Date.now(), level, user, clean, hints: false, undo: 0, done: null });
  const resetBoard = () => { setStartFen(DEFAULT_POSITION); setMoves([]); setCursor(0); setSelected(null); };
  const startBot = (user: Color) => {
    const over = !!terminal || !!game?.done;
    if (over) resetBoard();
    setBotSide(other(user));
    setOrientation(user === 'w' ? 'white' : 'black');
    newGame(user, over || (moves.length === 0 && startFen === DEFAULT_POSITION));
  };
  const stopBot = () => { setBotSide('none'); setGame(null); };
  const pickLevel = (i: number) => {
    setEloIdx(i);
    setGame((g) => (g && !g.done && ELO_LEVELS[i] !== g.level ? { ...g, level: ELO_LEVELS[i], clean: g.clean && moves.length < 2 } : g));
  };
  const finish = useCallback((res: Result, why: string) => {
    if (!game || game.done) return;
    setGame({ ...game, done: { res, why } });
    setShowArrows(true);
    const rec: GameRecord = { id: game.id, level: game.level, user: game.user, res, why, clean: game.clean, hints: game.hints, undo: game.undo, san: moves.map((m) => m.san) };
    setRecords((l) => [rec, ...l.filter((x) => x.id !== rec.id)].slice(0, 300));
  }, [game, moves]);
  useEffect(() => {
    if (!playing || !moves.length || safeCursor !== moves.length) return;
    if (terminal) {
      const c = new Chess(fen);
      if (c.isCheckmate()) finish(c.turn() === game!.user ? 0 : 1, 'mat');
      else finish(0.5, terminal.text.toLowerCase());
      return;
    }
    const key = (f: string) => f.split(' ').slice(0, 4).join(' ');
    if ([startFen, ...moves.map((m) => m.fenAfter)].filter((f) => key(f) === key(fen)).length >= 3) finish(0.5, 'trzykrotne powtórzenie');
  }, [playing, fen, terminal, moves, safeCursor, startFen, finish, game]);
  // dokładność obu stron – gdy przegląd w tle skończy ostatnią zakończoną partię
  useEffect(() => {
    if (!game?.done || reviewProgress.done < reviewProgress.total) return;
    const rec = records.find((x) => x.id === game.id);
    if (!rec || rec.accUser !== undefined || rec.san.length !== moves.length) return;
    const acc = (c: Color) => accuracyOf(moves.flatMap((m, i) => (m.color === c && verdicts[i] ? [verdicts[i]!.winDrop] : [])));
    setRecords((l) => l.map((x) => (x.id === rec.id ? { ...x, accUser: acc(rec.user), accBot: acc(other(rec.user)) } : x)));
  }, [game, reviewProgress, records, moves, verdicts]);

  // ── Klawiatura ────────────────────────────────────────────────────────────────
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA' || edit) return;
      if (e.key === 'ArrowLeft') setCursor((c) => Math.max(0, Math.min(c, moves.length) - 1));
      if (e.key === 'ArrowRight') setCursor((c) => Math.min(moves.length, c + 1));
      if (e.key === 'Home') setCursor(0);
      if (e.key === 'End') setCursor(moves.length);
      if (e.key === 'f') setOrientation((o) => (o === 'white' ? 'black' : 'white'));
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [moves.length, edit]);

  // ── Wczytywanie ───────────────────────────────────────────────────────────────
  const loadFen = (f: string) => {
    const err = checkFen(f.trim());
    if (err) { setNotice('Błąd FEN: ' + err); return false; }
    stopBot();
    setStartFen(new Chess(f.trim()).fen());
    setMoves([]);
    setCursor(0);
    setSelected(null);
    return true;
  };
  const loadPgn = (pgn: string) => {
    try {
      const c = new Chess();
      c.loadPgn(pgn.trim());
      const hist = c.history({ verbose: true });
      const first = hist[0]?.before ?? c.fen();
      stopBot();
      setStartFen(first);
      setMoves(hist.map((m) => ({ san: m.san, uci: m.from + m.to + (m.promotion ?? ''), from: m.from, to: m.to, color: m.color, fenBefore: m.before, fenAfter: m.after, by: 'user' as const })));
      setCursor(hist.length);
      setNotice(`Wczytano partię: ${hist.length} półruchów`);
    } catch (e) {
      setNotice('Nie udało się wczytać PGN: ' + (e as Error).message);
    }
  };
  const exportPgn = () => {
    const c = new Chess(startFen);
    moves.forEach((m) => c.move({ from: m.from, to: m.to, promotion: m.uci[4] || undefined }));
    const pgn = c.pgn();
    navigator.clipboard?.writeText(pgn);
    setPgnInput(pgn);
    setNotice('PGN skopiowany do schowka');
  };

  // ── Szachownica ───────────────────────────────────────────────────────────────
  const onDrop = ({ piece, sourceSquare, targetSquare }: PieceDropHandlerArgs): boolean => {
    if (edit) {
      const pos = { ...edit.pos };
      if (!piece.isSparePiece) delete pos[sourceSquare];
      if (targetSquare) pos[targetSquare] = piece.pieceType;
      setEdit({ ...edit, pos, error: undefined });
      return true;
    }
    if (!targetSquare || botTurn) return false;
    const isPawn = piece.pieceType[1] === 'P';
    if (isPawn && (targetSquare[1] === '8' || targetSquare[1] === '1')) {
      const legal = chess.moves({ square: sourceSquare as never, verbose: true }).some((m) => m.to === targetSquare && m.promotion);
      if (legal) { setPromo({ from: sourceSquare, to: targetSquare, color: turn }); return false; }
    }
    return playMove(sourceSquare, targetSquare);
  };

  const onSquareClick = ({ square, piece }: SquareHandlerArgs) => {
    if (edit) {
      const pos = { ...edit.pos };
      if (edit.tool === 'del' || pos[square] === edit.tool) delete pos[square];
      else pos[square] = edit.tool;
      setEdit({ ...edit, pos, error: undefined });
      return;
    }
    if (botTurn) return;
    if (selected) {
      const mv = chess.moves({ square: selected as never, verbose: true }).find((m) => m.to === square);
      if (mv) {
        if (mv.promotion) setPromo({ from: selected, to: square, color: turn });
        else playMove(selected, square);
        return;
      }
    }
    if (piece && piece.pieceType[0] === turn) setSelected(square === selected ? null : square);
    else setSelected(null);
  };

  const lastMove = safeCursor > 0 ? moves[safeCursor - 1] : null;
  const shownVerdicts = hidden ? verdicts.map(() => null) : verdicts;
  const lastVerdict = safeCursor > 0 ? shownVerdicts[safeCursor - 1] : null;
  const liveNow = live && live.fen === fen ? live : null;

  const arrows = useMemo(() => {
    if (edit || !showArrows || hidden) return [];
    const out: { startSquare: string; endSquare: string; color: string }[] = [];
    const lines = liveNow?.lines ?? [];
    const greens = ['rgba(21, 160, 60, 0.9)', 'rgba(21, 160, 60, 0.5)', 'rgba(21, 160, 60, 0.32)', 'rgba(21,160,60,0.25)', 'rgba(21,160,60,0.2)'];
    const nShow = mode === 'blunder' ? 1 : mode === 'best' || mode === 'elo' ? 1 : lines.length;
    lines.slice(0, nShow).forEach((l, i) => { if (l.pv[0]) out.push({ startSquare: l.pv[0].slice(0, 2), endSquare: l.pv[0].slice(2, 4), color: greens[i] }); });
    if (mode === 'elo' && eloChoice && eloChoice.fen === fen && eloChoice.level === level && eloChoice.uci !== lines[0]?.pv[0]) {
      out.push({ startSquare: eloChoice.uci.slice(0, 2), endSquare: eloChoice.uci.slice(2, 4), color: 'rgba(56, 152, 236, 0.85)' });
    }
    if ((mode === 'full' || mode === 'tactical') && threat?.lines[0]?.pv[0] && liveNow?.done) {
      const t = threat.lines[0].pv[0];
      out.push({ startSquare: t.slice(0, 2), endSquare: t.slice(2, 4), color: 'rgba(240, 140, 30, 0.6)' });
    }
    if (lastMove && lastVerdict && ['inaccuracy', 'miss', 'mistake', 'blunder'].includes(lastVerdict.cls) && (mode === 'blunder' || lastVerdict.cls !== 'inaccuracy')) {
      out.push({ startSquare: lastMove.from, endSquare: lastMove.to, color: 'rgba(230, 40, 30, 0.85)' });
      if (mode === 'blunder' && lastVerdict.bestUci) out.push({ startSquare: lastVerdict.bestUci.slice(0, 2), endSquare: lastVerdict.bestUci.slice(2, 4), color: 'rgba(21, 160, 60, 0.9)' });
    }
    const seen = new Set<string>();
    return out.filter((a) => { const k = a.startSquare + a.endSquare; if (seen.has(k) || a.startSquare === a.endSquare) return false; seen.add(k); return true; });
  }, [liveNow, mode, eloChoice, threat, lastMove, lastVerdict, edit, showArrows, fen, level, hidden]);

  const squareStyles = useMemo(() => {
    const s: Record<string, CSSProperties> = {};
    if (edit) return s;
    if (lastMove) {
      const bad = lastVerdict && ['miss', 'mistake', 'blunder'].includes(lastVerdict.cls);
      const col = bad ? 'rgba(235, 60, 40, 0.45)' : 'rgba(255, 220, 60, 0.38)';
      s[lastMove.from] = { backgroundColor: col };
      s[lastMove.to] = { backgroundColor: col };
    }
    if (chess.inCheck()) {
      const k = kingSq(gridFromFen(fen), turn);
      const sq = String.fromCharCode(97 + (k % 8)) + (Math.floor(k / 8) + 1);
      s[sq] = { ...(s[sq] ?? {}), backgroundImage: 'radial-gradient(circle, rgba(255,40,40,.9) 0%, rgba(255,40,40,.4) 45%, transparent 75%)' };
    }
    if (selected) {
      s[selected] = { backgroundColor: 'rgba(255, 235, 70, 0.55)' };
      for (const m of chess.moves({ square: selected as never, verbose: true })) {
        s[m.to] = { ...(s[m.to] ?? {}), backgroundImage: m.captured ? 'radial-gradient(circle, transparent 58%, rgba(0,0,0,.25) 60%)' : 'radial-gradient(circle, rgba(0,0,0,.22) 24%, transparent 26%)' };
      }
    }
    return s;
  }, [lastMove, lastVerdict, selected, chess, fen, turn, edit]);

  const badge = lastMove && lastVerdict ? { sq: lastMove.to, ...CLASS_INFO[lastVerdict.cls] } : null;
  const position = edit ? Object.fromEntries(Object.entries(edit.pos).map(([k, v]) => [k, { pieceType: v }])) : fen;
  const topScore = edit || hidden ? null : (liveNow?.lines[0]?.score ?? cache[fen]?.lines[0]?.score ?? null);
  const profile = eloProfile(level);

  return (
    <div className="min-h-screen text-zinc-200">
      <header className="flex items-center gap-3 border-b border-white/5 bg-[#1f1e1b] px-4 py-2.5">
        <span className="text-2xl">♜</span>
        <div>
          <h1 className="text-base font-bold leading-tight text-white">Roszada · Analizator</h1>
          <p className="text-[11px] text-zinc-500">Stockfish WASM lokalnie w przeglądarce</p>
        </div>
        <div className="ml-auto flex items-center gap-2 text-xs">
          <span className={`h-2 w-2 rounded-full ${ready ? 'bg-lime-500' : 'bg-yellow-500 animate-pulse'}`} />
          <span className="text-zinc-400">{ready ? engineName : 'Ładowanie silnika…'}</span>
        </div>
      </header>

      <main className="mx-auto grid max-w-[1400px] grid-cols-1 gap-4 p-3 lg:grid-cols-[auto_minmax(380px,1fr)] lg:p-5">
        {/* ── Szachownica ── */}
        <section className="flex flex-col items-center gap-3 lg:items-start">
          <div className="flex gap-2 sm:gap-3">
            <EvalBar score={topScore} flipped={orientation === 'black'} />
            <div className="relative w-[min(calc(100vw-56px),680px)] lg:w-[min(calc(100vh-190px),calc(100vw-500px),680px)] select-none">
              <Chessboard options={{
                id: 'main',
                position,
                boardOrientation: orientation,
                onPieceDrop: onDrop,
                onSquareClick,
                onPieceClick: ({ piece, square }) => { if (square) onSquareClick({ piece, square }); },
                arrows,
                squareStyles,
                animationDurationInMs: 220,
                allowDragOffBoard: !!edit,
                allowDrawingArrows: true,
                clearArrowsOnPositionChange: true,
                canDragPiece: ({ piece }) => !!edit || (!botTurn && piece.pieceType[0] === turn),
                darkSquareStyle: { backgroundColor: '#779556' },
                lightSquareStyle: { backgroundColor: '#ebecd0' },
                boardStyle: { borderRadius: 6, boxShadow: '0 10px 30px rgba(0,0,0,.45)', overflow: 'hidden' },
                squareRenderer: ({ square, children }) => (
                  <div style={{ position: 'relative', width: '100%', height: '100%', ...squareStyles[square] }}>
                    {children}
                    {badge && badge.sq === square && (
                      <span style={{ position: 'absolute', top: '-6%', right: '-6%', width: '42%', height: '42%', borderRadius: '50%', background: badge.color, color: '#fff', fontWeight: 800, fontSize: 'clamp(9px, 1.6vw, 15px)', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: '0 2px 4px rgba(0,0,0,.5)', zIndex: 5, pointerEvents: 'none' }}>
                        {badge.symbol}
                      </span>
                    )}
                  </div>
                ),
              }} />
              {promo && (
                <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/55 backdrop-blur-[1px]" onClick={() => setPromo(null)}>
                  <div className="flex gap-2 rounded-xl bg-[#262421] p-3 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                    {['q', 'r', 'b', 'n'].map((p) => (
                      <button key={p} onClick={() => { playMove(promo.from, promo.to, p); setPromo(null); }}
                        className={`flex h-16 w-16 items-center justify-center rounded-lg bg-[#3a3835] text-5xl hover:bg-[#81b64c] ${promo.color === 'w' ? 'text-white' : 'text-zinc-900'}`}
                        style={{ textShadow: promo.color === 'w' ? '0 0 2px #000' : '0 0 2px #fff' }}>
                        {GLYPH[p.toUpperCase()]}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {!edit ? (
            <div className="flex w-full flex-wrap justify-center gap-1.5 lg:justify-start">
              <Btn onClick={() => setCursor(0)} disabled={safeCursor === 0} title="Początek (Home)">⏮</Btn>
              <Btn onClick={() => setCursor(safeCursor - 1)} disabled={safeCursor === 0} title="Cofnij (←)">◀ Cofnij</Btn>
              <Btn onClick={() => setCursor(safeCursor + 1)} disabled={safeCursor >= moves.length} title="Ponów (→)">Ponów ▶</Btn>
              <Btn onClick={() => setCursor(moves.length)} disabled={safeCursor >= moves.length} title="Koniec (End)">⏭</Btn>
              <Btn onClick={() => setOrientation(orientation === 'white' ? 'black' : 'white')} title="Obróć szachownicę (F)">⇅ Obróć</Btn>
              <Btn onClick={() => setShowArrows(!showArrows)} active={showArrows && !hidden} disabled={hidden} title="Strzałki silnika">➚ Strzałki</Btn>
              <Btn onClick={() => setEdit({ pos: editPosFromFen(fen), turn, castle: fen.split(' ')[2], tool: 'wQ' })} title="Ustaw dowolną pozycję">✎ Edytor</Btn>
              <Btn onClick={() => { resetBoard(); if (botSide !== 'none') newGame(other(botSide), true); }} title="Nowa partia">＋ Nowa</Btn>
            </div>
          ) : (
            <Card title="Edytor pozycji" className="w-full max-w-[720px]">
              <p className="mb-2 text-xs text-zinc-400">Wybierz figurę i klikaj pola (ponowne kliknięcie usuwa). Figury można też przeciągać, a przeciągnięcie poza planszę je usuwa.</p>
              <div className="mb-3 flex flex-wrap gap-1">
                {PIECES.map((p) => (
                  <button key={p} onClick={() => setEdit({ ...edit, tool: p })}
                    className={`flex h-10 w-10 items-center justify-center rounded-md text-3xl ${edit.tool === p ? 'bg-[#81b64c]' : 'bg-[#3a3835] hover:bg-[#4a4744]'} ${p[0] === 'w' ? 'text-white' : 'text-zinc-900'}`}
                    style={{ textShadow: p[0] === 'w' ? '0 0 2px #000' : '0 0 2px #fff' }}>{GLYPH[p[1]]}</button>
                ))}
                <button onClick={() => setEdit({ ...edit, tool: 'del' })} className={`h-10 rounded-md px-3 text-sm ${edit.tool === 'del' ? 'bg-red-600' : 'bg-[#3a3835]'}`}>🗑 Usuń</button>
              </div>
              <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
                <label className="flex items-center gap-2">Na ruchu:
                  <select className="rounded bg-[#3a3835] px-2 py-1" value={edit.turn} onChange={(e) => setEdit({ ...edit, turn: e.target.value as Color })}>
                    <option value="w">białe</option><option value="b">czarne</option>
                  </select>
                </label>
                {[['K', 'O-O białe'], ['Q', 'O-O-O białe'], ['k', 'O-O czarne'], ['q', 'O-O-O czarne']].map(([c, l]) => (
                  <label key={c} className="flex items-center gap-1 text-xs">
                    <input type="checkbox" checked={edit.castle.includes(c)} onChange={(e) => setEdit({ ...edit, castle: e.target.checked ? edit.castle.replace('-', '') + c : edit.castle.replace(c, '') })} />{l}
                  </label>
                ))}
              </div>
              {edit.error && <p className="mb-2 rounded bg-red-500/15 p-2 text-sm text-red-300">{edit.error}</p>}
              <div className="flex flex-wrap gap-1.5">
                <Btn active onClick={() => {
                  const f = fenFromEdit(edit.pos, edit.turn, edit.castle);
                  const err = checkFen(f);
                  if (err) { setEdit({ ...edit, error: err }); return; }
                  setEdit(null);
                  loadFen(f);
                }}>✓ Analizuj tę pozycję</Btn>
                <Btn onClick={() => setEdit({ ...edit, pos: editPosFromFen(DEFAULT_POSITION), castle: 'KQkq' })}>Pozycja startowa</Btn>
                <Btn onClick={() => setEdit({ ...edit, pos: {}, castle: '-' })}>Wyczyść</Btn>
                <Btn onClick={() => setEdit(null)}>Anuluj</Btn>
              </div>
            </Card>
          )}

          {!edit && (
            <Card title="Graj z botem" className="w-full max-w-[720px]">
              <p className="mb-1.5 text-xs text-zinc-400">1. Wybierz, jak mocny ma być bot:</p>
              <div className="mb-3 grid grid-cols-5 gap-1.5 sm:grid-cols-9">
                {ELO_LEVELS.map((l, i) => <Btn key={String(l)} className="!px-1 !py-1.5 text-sm" active={eloIdx === i} onClick={() => pickLevel(i)}>{levelLabel(l)}</Btn>)}
              </div>
              <p className="mb-1.5 text-xs text-zinc-400">2. Wybierz swój kolor:</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <Btn active={botSide === 'none'} onClick={() => { stopBot(); setShowArrows(true); }}>Bez bota (analiza)</Btn>
                <Btn active={botSide === 'b'} onClick={() => startBot('w')}>Gram białymi</Btn>
                <Btn active={botSide === 'w'} onClick={() => startBot('b')}>Gram czarnymi</Btn>
              </div>
              <p className="mt-2 text-xs text-zinc-400">
                {botSide === 'none' ? 'Bot wyłączony. Wybrany poziom:' : 'Bot gra na poziomie'} <b className="text-zinc-200">{levelLabel(level)}</b> {botTurn && <span className="text-sky-300">– myśli…</span>}
              </p>
              {playing && (
                <div className="mt-3 rounded-lg bg-black/20 p-3 text-sm">
                  <p className="text-zinc-300">{hidden ? 'Podpowiedzi są ukryte. Oceny, błędy i najlepsze ruchy zobaczysz po partii.' : 'Podpowiedzi są włączone, więc ta partia nie liczy się do wyniku.'}</p>
                  {hidden && game.undo > 0 && <p className="mt-1 text-xs text-yellow-300">Cofnięty ruch: ta partia nie liczy się do wyniku.</p>}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {hidden && <Btn onClick={() => { setGame({ ...game, hints: true }); setShowArrows(true); }}>Pokaż podpowiedzi</Btn>}
                    <Btn onClick={() => finish(0, 'poddana')} disabled={moves.length < 2}>Poddaję się</Btn>
                  </div>
                </div>
              )}
              {game?.done && <GameEnd game={game} rec={records.find((x) => x.id === game.id)} onAgain={() => { resetBoard(); newGame(game.user, true); }} onSwap={() => startBot(other(game.user))} />}
            </Card>
          )}
          {!edit && records.length > 0 && <ResultsCard records={records} onCopy={() => { navigator.clipboard?.writeText(exportGames(records)); setNotice('Wyniki i ruchy partii skopiowane'); }} />}
        </section>

        {/* ── Panel ── */}
        <aside className="flex min-w-0 flex-col gap-3">
          {!hidden && <div className="grid grid-cols-3 gap-1.5">
            {MODES.map((m) => (
              <button key={m.id} onClick={() => setMode(m.id)} title={m.hint}
                className={`rounded-lg px-2 py-2 text-left transition ${mode === m.id ? 'bg-[#81b64c] text-white shadow-[0_3px_0_#45753c]' : 'bg-[#262421] text-zinc-300 hover:bg-[#33312d]'}`}>
                <div className="text-sm font-bold"><span className="mr-1">{m.icon}</span>{m.label}</div>
                <div className={`hidden text-[10.5px] leading-tight sm:block ${mode === m.id ? 'text-white/80' : 'text-zinc-500'}`}>{m.hint}</div>
              </button>
            ))}
          </div>}

          {!hidden && <Card title="Ustawienia" right={<label className="flex items-center gap-1.5 normal-case text-xs font-normal"><input type="checkbox" checked={analysisOn} onChange={(e) => setAnalysisOn(e.target.checked)} />analiza na żywo</label>}>
            <div className="flex flex-col gap-3 text-sm">
              <div>
                <div className="mb-1 flex justify-between">
                  <span className="text-zinc-400">Poziom ELO</span>
                  <b className="text-white">{levelLabel(level)}{level !== 'MAX' ? ' ELO' : ''}</b>
                </div>
                <input type="range" min={0} max={ELO_LEVELS.length - 1} value={eloIdx} onChange={(e) => pickLevel(+e.target.value)} className="w-full" />
                <div className="mt-1 flex justify-between text-[9.5px] text-zinc-500">{['400', '800', '1200', '1600', '2000', '2400', 'MAX'].map((l) => <span key={l}>{l}</span>)}</div>
                <p className="mt-1.5 text-[11px] leading-4 text-zinc-500">
                  {profile.method === 'human-model' ? `🧪 Bot dopasowany do prawdziwych graczy ~${level} z Chess.com. ` : '🚀 Pełna siła silnika. '}
                  Wpływa na tryb ELO i na bota.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label>
                  <div className="mb-1 flex justify-between"><span className="text-zinc-400">Głębokość</span><b>{depth}</b></div>
                  <input type="range" min={6} max={30} value={depth} onChange={(e) => setDepth(+e.target.value)} className="w-full" />
                </label>
                <label>
                  <div className="mb-1 flex justify-between"><span className="text-zinc-400">Warianty (MultiPV)</span><b>{mode === 'full' ? Math.max(multipv, 3) : multipv}</b></div>
                  <input type="range" min={1} max={5} value={multipv} onChange={(e) => setMultipv(+e.target.value)} className="w-full" />
                </label>
              </div>
            </div>
          </Card>}

          {!hidden && <AnalysisPanel
            mode={mode} fen={fen} live={liveNow} threat={threat} targetDepth={depth} engineName={engineName}
            terminal={terminal?.text ?? null} eloLevel={level} eloChoice={eloChoice} onReroll={() => setReroll((r) => r + 1)}
            moves={moves} cursor={safeCursor} verdicts={verdicts} cache={cache} reviewProgress={reviewProgress}
            onPlayLine={playLine} onJump={setCursor}
          />}

          <Card title="Historia ruchów" right={!hidden && <span className="text-xs normal-case text-zinc-500">przegląd: {reviewProgress.done}/{reviewProgress.total}</span>}>
            <MoveList moves={moves} verdicts={shownVerdicts} cursor={safeCursor} onJump={setCursor} startFen={startFen} />
          </Card>

          <Card title="FEN i PGN">
            <div className="flex flex-col gap-2 text-sm">
              <div className="flex gap-1.5">
                <input className="min-w-0 flex-1 rounded-lg bg-[#1a1917] px-2 py-2 font-mono text-xs ring-1 ring-white/10 focus:outline-none focus:ring-[#81b64c]"
                  placeholder={fen} value={fenInput} onChange={(e) => setFenInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && loadFen(fenInput)) setFenInput(''); }} />
                <Btn onClick={() => { if (loadFen(fenInput)) setFenInput(''); }} disabled={!fenInput.trim()}>Wczytaj</Btn>
                <Btn onClick={() => { navigator.clipboard?.writeText(fen); setNotice('FEN skopiowany'); }} title="Kopiuj aktualny FEN">⧉</Btn>
              </div>
              <textarea rows={3} className="rounded-lg bg-[#1a1917] p-2 font-mono text-xs ring-1 ring-white/10 focus:outline-none focus:ring-[#81b64c]"
                placeholder="Wklej PGN partii…" value={pgnInput} onChange={(e) => setPgnInput(e.target.value)} />
              <div className="flex gap-1.5">
                <Btn onClick={() => loadPgn(pgnInput)} disabled={!pgnInput.trim()}>Wczytaj PGN</Btn>
                <Btn onClick={exportPgn} disabled={!moves.length}>Eksportuj PGN</Btn>
              </div>
            </div>
          </Card>

          {!hidden && <Card title="Historia analiz" right={log.length > 0 && <button className="text-xs normal-case text-zinc-500 hover:text-zinc-300" onClick={() => setLog([])}>wyczyść</button>}>
            {!log.length ? <p className="text-sm text-zinc-500">Każda zakończona analiza trafia tutaj.</p> : (
              <div className="scroll-thin flex max-h-64 flex-col gap-0.5 overflow-y-auto pr-1">
                {log.map((e) => (
                  <button key={e.id} onClick={() => {
                    const i = reviewFens.indexOf(e.fen);
                    if (i >= 0) setCursor(i); else loadFen(e.fen);
                  }} className="grid grid-cols-[52px_1fr_auto] items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-white/5">
                    <ScoreBadge score={e.score} />
                    <span className="truncate text-zinc-300"><b className="text-white">{e.best}</b> · {e.label} <span className="text-zinc-500">({MODES.find((m) => m.id === e.mode)?.label})</span></span>
                    <span className="text-zinc-500">g{e.depth} · {new Date(e.time).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</span>
                  </button>
                ))}
              </div>
            )}
          </Card>}

          <Card title="Co jest prawdziwą analizą, a co symulacją?">
            <ul className="flex flex-col gap-1.5 text-xs leading-5 text-zinc-400">
              <li><b className="text-lime-400">Silnik (prawdziwa analiza):</b> ocena w centypionach, najlepszy ruch, warianty MultiPV, głębokość, liczba pozycji, przewidywana kontynuacja, groźba przeciwnika, klasyfikacja ruchów (spadek szans wygranej liczony z ocen Stockfisha) i poziom MAX.</li>
              <li><b className="text-violet-300">Symulacja:</b> poziomy 400–2800, co 100 punktów. Każdy bot powstał z prawdziwych partii ludzi z tym ratingiem na Chess.com (jak często robią małe i duże błędy, biorą darmowe figury, widzą maty w 1), a potem został wzmocniony, po wygranych prawdziwego gracza (w partiach, w których ekran jeszcze podpowiadał, więc to wstępna korekta). Część ruchów wybiera „na oko”, resztę płytkim liczeniem Stockfisha z losowym rozrzutem. To odtworzenie statystyk błędów, nie stylu konkretnej osoby, więc siła może się trochę różnić od prawdziwego rankingu.</li>
              <li><b className="text-yellow-300">Heurystyki:</b> nazwy motywów taktycznych, cechy pozycyjne, plan strategiczny i słowne uzasadnienia są wyprowadzane regułami z ustawienia figur i wariantów silnika. „Pewność” to szacunek z głębokości, stabilności ruchu i przewagi nad 2. wariantem.</li>
            </ul>
          </Card>
        </aside>
      </main>
      {notice && <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-[#3a3835] px-4 py-2 text-sm shadow-xl fade-in">{notice}</div>}
    </div>
  );
}

function GameEnd({ game, rec, onAgain, onSwap }: { game: BotGame; rec?: GameRecord; onAgain: () => void; onSwap: () => void }) {
  const d = game.done!;
  const color = d.res === 1 ? 'text-lime-400' : d.res === 0 ? 'text-red-400' : 'text-zinc-200';
  return (
    <div className="mt-3 rounded-lg bg-black/20 p-3 text-sm fade-in">
      <div className={`text-lg font-bold ${color}`}>{resultText(d.res)[0].toUpperCase() + resultText(d.res).slice(1)} z botem {levelLabel(game.level)} <span className="text-sm font-normal text-zinc-400">({d.why})</span></div>
      <p className="mt-1 text-zinc-300">{rec?.accUser != null && rec.accBot != null ? <>Dokładność: Ty <b>{rec.accUser.toFixed(0)}%</b>, bot <b>{rec.accBot.toFixed(0)}%</b></> : 'Liczę dokładność…'}</p>
      {rec && !counts(rec) && <p className="mt-1 text-xs text-yellow-300">Ta partia nie liczy się do wyniku{rec.hints ? ' (podpowiedzi)' : rec.undo ? ' (cofnięty ruch)' : ''}.</p>}
      <div className="mt-2 flex flex-wrap gap-1.5"><Btn active onClick={onAgain}>Jeszcze raz</Btn><Btn onClick={onSwap}>Rewanż drugim kolorem</Btn></div>
    </div>
  );
}

function ResultsCard({ records, onCopy }: { records: GameRecord[]; onCopy: () => void }) {
  const ok = records.filter(counts);
  const est = estimateRating(records);
  const levels = [...new Set(ok.map((g) => g.level as number))].sort((a, b) => a - b);
  return (
    <Card title="Twoje wyniki z botami" className="w-full max-w-[720px]" right={<button className="text-xs normal-case text-zinc-400 hover:text-white" onClick={onCopy}>⧉ kopiuj wyniki</button>}>
      {!ok.length ? <p className="text-sm text-zinc-500">Nie ma jeszcze partii bez podpowiedzi i cofania.</p> : (
        <>
          <div className="flex flex-col gap-1 text-sm">
            {levels.map((l) => {
              const g = ok.filter((x) => x.level === l);
              const n = (v: Result) => g.filter((x) => x.res === v).length;
              return (
                <div key={l} className="flex items-center gap-3">
                  <b className="w-12 text-white">{l}</b>
                  <span className="text-lime-400">{n(1)} wygr.</span><span className="text-zinc-400">{n(0.5)} rem.</span><span className="text-red-400">{n(0)} przegr.</span>
                  <span className="ml-auto text-zinc-400">{Math.round((100 * g.reduce((t, x) => t + x.res, 0)) / g.length)}% punktów</span>
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-zinc-400">{ok.length >= 5 ? <>Szacowany poziom na tle tych botów: <b className="text-white">ok. {est}</b> (przybliżenie z {ok.length} partii)</> : `Szacowany poziom pokażę po 5 partiach bez pomocy (masz ${ok.length}).`}</p>
        </>
      )}
    </Card>
  );
}

function MoveList({ moves, verdicts, cursor, onJump, startFen }: { moves: HistMove[]; verdicts: (MoveVerdict | null)[]; cursor: number; onJump: (c: number) => void; startFen: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    const el = box?.querySelector('[data-active="1"]') as HTMLElement | null;
    if (!box || !el) return;
    const top = el.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top - 4;
    else if (top + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + el.offsetHeight - box.clientHeight + 4;
  }, [cursor]);
  if (!moves.length) return <p className="text-sm text-zinc-500">Brak ruchów. Przeciągnij figurę na szachownicy.</p>;
  const blackFirst = sideToMove(startFen) === 'b';
  const startNo = +(startFen.split(' ')[5] ?? 1);
  const rows: { no: number; w?: number; b?: number }[] = [];
  moves.forEach((m, i) => {
    if (m.color === 'w' || (i === 0 && blackFirst)) rows.push({ no: startNo + rows.length, [m.color]: i });
    else if (rows.length) rows[rows.length - 1].b = i;
    else rows.push({ no: startNo, b: i });
  });
  const cell = (i?: number) => {
    if (i === undefined) return <span />;
    const v = verdicts[i];
    const info = v ? CLASS_INFO[v.cls] : null;
    return (
      <button data-active={cursor === i + 1 ? '1' : '0'} onClick={() => onJump(i + 1)}
        className={`flex items-center justify-between gap-1 rounded px-2 py-0.5 text-left font-semibold transition ${cursor === i + 1 ? 'bg-[#81b64c]/30 text-white' : 'text-zinc-300 hover:bg-white/5'}`}>
        <span>{moves[i].san}{moves[i].by === 'bot' && <span className="ml-1 text-[10px] text-sky-400">bot</span>}</span>
        <span className="flex items-center gap-1">
          {info && ['brilliant', 'great', 'inaccuracy', 'miss', 'mistake', 'blunder', 'best'].includes(v!.cls) && <span className="text-xs font-bold" style={{ color: info.color }}>{info.symbol}</span>}
          {v && <span className="font-mono text-[10px] text-zinc-500">{formatScore(v.evalAfter)}</span>}
        </span>
      </button>
    );
  };
  return (
    <div ref={ref} className="scroll-thin max-h-64 overflow-y-auto pr-1">
      <div className="grid grid-cols-[34px_1fr_1fr] gap-x-1 gap-y-0.5 text-sm">
        {rows.map((r) => (
          <div key={r.no} className="contents">
            <span className="py-0.5 text-right text-zinc-500">{r.no}.</span>
            {cell(r.w)}
            {cell(r.b)}
          </div>
        ))}
      </div>
    </div>
  );
}
