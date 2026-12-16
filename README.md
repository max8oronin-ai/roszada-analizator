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
| `src/lib/elo.ts` | Poziomy ELO: model ludzki (400–2800, co 100), pełna siła (MAX); parametry w `eloLevels.ts` |
| `src/lib/tactics.ts` | Geometria ataków: mat, szach, podwójny szach, widełki, związania, rentgen, odkryty atak, ofiara, wiszące figury |
| `src/lib/positional.ts` | Struktura pionków, ruchliwość, centrum, przestrzeń, rozwój, bezpieczeństwo króla, linie; plan strategiczny |
| `src/lib/explain.ts` | Słowne uzasadnienia najlepszych ruchów i błędów |
| `src/App.tsx`, `src/components/*` | UI: szachownica (react-chessboard), edytor, historia, panel trybów |

Działają trzy niezależne instancje silnika: **analiza na żywo** (pełna siła, wybrana głębokość i MultiPV),
**przegląd partii** (każda pozycja z historii na głębokości 12, MultiPV 2 – do klasyfikacji ruchów) i **bot ELO**.

## Co jest prawdziwą analizą, a co symulacją

**Prawdziwa analiza silnika (Stockfish):** ocena w centypionach / mat, najlepszy ruch, warianty MultiPV,
głębokość, liczba przeanalizowanych pozycji, przewidywana kontynuacja, groźba przeciwnika (wyszukiwanie po „ruchu zerowym”),
klasyfikacja ruchów (spadek szans wygranej liczony z ocen Stockfisha przed i po ruchu) i poziom MAX.

**Symulacja poziomu gry:** 400–2800 ELO, co 100 punktów. Ruch powstaje jednym z trzech sposobów: „na oko” (jeden ruch
do przodu, losowo coś przeocza), płytkim liczeniem Stockfisha albo w „skupieniu” (głębiej i dokładniej). Debiut to nawyki, nie teoria.

Skąd parametry (`src/lib/eloLevels.ts`):
1. Z publicznego API Chess.com pobrano 3240 rankingowych partii (rapid, od ok. 2200 także blitz), po 120 na każde 100 punktów
   ratingu 300–2900, bez zapisywania nazw graczy. W ok. 500 pozycjach na rating Stockfish (głębokość 12) ocenił wszystkie legalne ruchy.
2. Parametry każdego bota dobrano tak, żeby w tych samych pozycjach miał takie same statystyki jak ludzie.
3. Siłę wyrównano meczami bot–bot i z `UCI_Elo` Stockfisha. 400–2000 to drobne poprawki, od 2100 wyraźne wzmocnienie.

Wynik (ludzie / bot):

| Poziom | Ruchy tracące ≥2 piony | Średnia strata (cp) | Wzięte darmowe figury | Bot widzi mata w 1 |
|---|---|---|---|---|
| 400 | 18.7% / 19.1% | 125 / 128 | 74% / 74% | 42% |
| 500 | 16.8% / 18.4% | 114 / 124 | 77% / 75% | 44% |
| 600 | 15.3% / 16.2% | 105 / 112 | 79% / 79% | 50% |
| 700 | 14.0% / 15.1% | 97 / 104 | 82% / 80% | 54% |
| 800 | 12.9% / 14.4% | 90 / 100 | 83% / 83% | 57% |
| 900 | 11.9% / 12.8% | 84 / 89 | 85% / 84% | 61% |
| 1000 | 11.0% / 11.3% | 78 / 79 | 86% / 86% | 65% |
| 1100 | 10.2% / 10.6% | 74 / 76 | 88% / 87% | 66% |
| 1200 | 9.5% / 9.8% | 70 / 71 | 89% / 88% | 69% |
| 1300 | 9.0% / 8.5% | 67 / 67 | 89% / 90% | 73% |
| 1400 | 8.4% / 8.1% | 64 / 64 | 90% / 90% | 75% |
| 1500 | 8.0% / 7.1% | 62 / 59 | 91% / 91% | 76% |
| 1600 | 7.5% / 7.0% | 59 / 56 | 91% / 91% | 75% |
| 1700 | 7.1% / 6.4% | 56 / 52 | 92% / 92% | 77% |
| 1800 | 6.6% / 6.2% | 54 / 53 | 92% / 93% | 76% |
| 1900 | 6.2% / 6.0% | 51 / 51 | 93% / 93% | 78% |
| 2000 | 5.8% / 5.2% | 49 / 45 | 93% / 94% | 82% |
| 2100 | 5.4% / 3.6% | 46 / 34 | 93% / 96% | 87% |
| 2200 | 5.1% / 3.3% | 44 / 32 | 94% / 96% | 89% |
| 2300 | 4.8% / 3.2% | 42 / 30 | 94% / 97% | 92% |
| 2400 | 4.6% / 2.4% | 41 / 26 | 94% / 96% | 93% |
| 2500 | 4.4% / 2.4% | 39 / 23 | 94% / 98% | 96% |
| 2600 | 4.2% / 2.2% | 38 / 21 | 94% / 98% | 98% |
| 2700 | 3.9% / 1.9% | 37 / 21 | 94% / 97% | 99% |
| 2800 | 3.5% / 2.0% | 35 / 20 | 94% / 97% | 100% |

Ograniczenia: bezwzględna siła nie była sprawdzona w partiach z ludźmi, a różnice między botami są trochę mniejsze, niż wynika
ze wzoru Elo: w 920 partiach kontrolnych bot o 200 wyższy zdobywał średnio 64% punktów (wzór: 76%).

**Heurystyki (reguły, nie silnik):** nazwy motywów taktycznych, cechy pozycyjne, plan strategiczny, słowne uzasadnienia
i „pewność” analizy (z głębokości, stabilności najlepszego ruchu między głębokościami i przewagi nad 2. wariantem).

## Licencja silnika

Stockfish jest na licencji GPL v3 (`public/engine/STOCKFISH-LICENSE.txt`), kod źródłowy: https://github.com/official-stockfish/Stockfish
oraz wersja WebAssembly: https://github.com/nmrugg/stockfish.js
