# Roszada · Analizator szachowy

Aplikacja do analizy pozycji szachowych ze Stockfishem 19 (WebAssembly) działającym lokalnie w przeglądarce.

```
npm install
npm run dev      # http://localhost:5181
npm run build    # statyczna wersja w dist/ (działa z dowolnego hostingu plików)
```

## Architektura

| Plik | Rola |
|---|---|
| `public/engine/stockfish-19-lite-single.{js,wasm}` | Stockfish 19 Lite (NNUE), jednowątkowy – nie wymaga nagłówków COOP/COEP |
| `src/engine/uci.ts` | Klient UCI w Web Workerze: kolejka zadań, `MultiPV`, `UCI_LimitStrength`/`UCI_Elo`, parsowanie `info … pv`, przerywanie (`stop`) |
| `src/lib/score.ts` | Ocena (cp/mat), szansa wygranej (formuła Lichess), klasyfikacja ruchów, szacunek pewności |
| `src/lib/elo.ts` | Poziomy ELO: model ludzki (400–1200), natywne UCI_Elo (1400–2800), pełna siła (MAX) |
| `src/lib/tactics.ts` | Geometria ataków: mat, szach, podwójny szach, widełki, związania, rentgen, odkryty atak, ofiara, wiszące figury |
| `src/lib/positional.ts` | Struktura pionków, ruchliwość, centrum, przestrzeń, rozwój, bezpieczeństwo króla, linie; plan strategiczny |
| `src/lib/explain.ts` | Słowne uzasadnienia najlepszych ruchów i błędów |
| `src/App.tsx`, `src/components/*` | UI: szachownica (react-chessboard), edytor, historia, panel trybów |

Działają trzy niezależne instancje silnika: **analiza na żywo** (pełna siła, wybrana głębokość i MultiPV),
**przegląd partii** (każda pozycja z historii na głębokości 12, MultiPV 2 – do klasyfikacji ruchów) i **bot ELO**.

## Co jest prawdziwą analizą, a co symulacją

**Prawdziwa analiza silnika (Stockfish):** ocena w centypionach / mat, najlepszy ruch, warianty MultiPV,
głębokość, liczba przeanalizowanych pozycji, przewidywana kontynuacja, groźba przeciwnika (wyszukiwanie po „ruchu zerowym”),
klasyfikacja ruchów (spadek szans wygranej liczony z ocen Stockfisha przed i po ruchu), poziomy 1400–2800
(wbudowane ograniczenie siły Stockfisha `UCI_LimitStrength` + `UCI_Elo`) i MAX.

**Symulacja poziomu gry:** 400–1200 ELO. Stockfish nie potrafi grać słabiej niż ok. 1320 ELO, dlatego te poziomy
używają modelu człowieka, który patrzy tylko jeden ruch do przodu „na oko”. W każdym ruchu losuje, co sprawdził:
czy zauważył możliwe bicie, czy pole docelowe jest bezpieczne, czy jego figura jest atakowana, czy jest mat w 1
(im niższe ELO, tym rzadziej). Dalekich ataków i kombinacji nie widzi wcale. 400–600 w ogóle nie używa Stockfisha
do wyboru ruchu; od 800 część ruchów (15–60%) to płytkie liczenie Stockfisha (głębokość 1–3). Debiut – nawyki zamiast teorii.
Zmierzona średnia strata na ruch (pozycje z partii, ocena pełnym silnikiem): 400 ≈ 270 cp (45% ruchów traci ≥2 piony),
600 ≈ 215, 800 ≈ 190, 1000 ≈ 75, 1200 ≈ 60. Liczby ELO są przybliżeniem, nie skalibrowanym rankingiem.

**Heurystyki (reguły, nie silnik):** nazwy motywów taktycznych, cechy pozycyjne, plan strategiczny, słowne uzasadnienia
i „pewność” analizy (z głębokości, stabilności najlepszego ruchu między głębokościami i przewagi nad 2. wariantem).

## Licencja silnika

Stockfish jest na licencji GPL v3 (`public/engine/STOCKFISH-LICENSE.txt`), kod źródłowy: https://github.com/official-stockfish/Stockfish
oraz wersja WebAssembly: https://github.com/nmrugg/stockfish.js
