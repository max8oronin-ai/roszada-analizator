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
| `src/lib/elo.ts` | Poziomy ELO: model ludzki (400–1600), natywne UCI_Elo (1800–2800), pełna siła (MAX) |
| `src/lib/tactics.ts` | Geometria ataków: mat, szach, podwójny szach, widełki, związania, rentgen, odkryty atak, ofiara, wiszące figury |
| `src/lib/positional.ts` | Struktura pionków, ruchliwość, centrum, przestrzeń, rozwój, bezpieczeństwo króla, linie; plan strategiczny |
| `src/lib/explain.ts` | Słowne uzasadnienia najlepszych ruchów i błędów |
| `src/App.tsx`, `src/components/*` | UI: szachownica (react-chessboard), edytor, historia, panel trybów |

Działają trzy niezależne instancje silnika: **analiza na żywo** (pełna siła, wybrana głębokość i MultiPV),
**przegląd partii** (każda pozycja z historii na głębokości 12, MultiPV 2 – do klasyfikacji ruchów) i **bot ELO**.

## Co jest prawdziwą analizą, a co symulacją

**Prawdziwa analiza silnika (Stockfish):** ocena w centypionach / mat, najlepszy ruch, warianty MultiPV,
głębokość, liczba przeanalizowanych pozycji, przewidywana kontynuacja, groźba przeciwnika (wyszukiwanie po „ruchu zerowym”),
klasyfikacja ruchów (spadek szans wygranej liczony z ocen Stockfisha przed i po ruchu), poziomy 1800–2800
(wbudowane ograniczenie siły Stockfisha `UCI_LimitStrength` + `UCI_Elo`) i MAX.

**Symulacja poziomu gry:** 400–1600 ELO. Stockfish nie potrafi grać słabiej niż ok. 1320 ELO, a `UCI_Elo=1400` w testach
przegapiało darmowe figury, dlatego te poziomy używają modelu człowieka. Część ruchów wybiera „na oko”, patrząc jeden ruch
do przodu: losuje, czy zauważył darmową figurę, zwykłe bicie, niebezpieczne pole, atak na swoją figurę i mata w 1
(im niższe ELO, tym rzadziej). Resztę (0% na 400, 10% na 600, 75% na 1200, 94% na 1600) wybiera płytkim liczeniem
Stockfisha (głębokość 1–5). Debiut – nawyki zamiast teorii.

Pomiar w meczach bot–bot (pozycje z oceną do ±6, ocena na głębokości 9):

| Poziom | Wzięte darmowe figury* | Ruchy tracące ≥2 piony | Średnia strata |
|---|---|---|---|
| 400 | 75% | 26% | 163 cp |
| 600 | 89% | 22% | 139 cp |
| 800 | 95% | 15% | 108 cp |
| 1000 | 96% | 11% | 84 cp |
| 1200 | 100% | 6,5% | 60 cp |
| 1400 | 93% | 4% | 48 cp |
| 1600 | 96% | 3% | 39 cp |

\* tylko sytuacje, w których pominięcie naprawdę kosztowało. Liczby ELO są przybliżeniem, nie skalibrowanym rankingiem.
Dla 1800–2800 silnik dostaje wyższe `UCI_Elo` niż etykieta (2450–3150), bo przy krótkim czasie na ruch gra słabiej.

**Heurystyki (reguły, nie silnik):** nazwy motywów taktycznych, cechy pozycyjne, plan strategiczny, słowne uzasadnienia
i „pewność” analizy (z głębokości, stabilności najlepszego ruchu między głębokościami i przewagi nad 2. wariantem).

## Licencja silnika

Stockfish jest na licencji GPL v3 (`public/engine/STOCKFISH-LICENSE.txt`), kod źródłowy: https://github.com/official-stockfish/Stockfish
oraz wersja WebAssembly: https://github.com/nmrugg/stockfish.js
