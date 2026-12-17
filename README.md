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
3. Siłę wyrównano meczami bot–bot i z `UCI_Elo` Stockfisha. 
4. Gracz z ratingiem ok. 700 wygrał z botem 800 cztery partie z rzędu, więc wszystkie boty wzmocniono (400–2000 o ok. 320 punktów siły,
   2800 o ok. 150). Dlatego mylą się rzadziej niż ludzie: błędy bota są przypadkowe i łatwiej je wykorzystać.

Wynik (ludzie / bot):

| Poziom | Ruchy tracące ≥2 piony | Średnia strata (cp) | Wzięte darmowe figury | Bot widzi mata w 1 |
|---|---|---|---|---|
| 400 | 18.7% / 14.2% | 125 / 98 | 74% / 80% | 57% |
| 500 | 16.8% / 13.3% | 114 / 94 | 77% / 84% | 58% |
| 600 | 15.3% / 11.7% | 105 / 85 | 79% / 86% | 63% |
| 700 | 14.0% / 11.1% | 97 / 80 | 82% / 85% | 65% |
| 800 | 12.9% / 10.8% | 90 / 78 | 83% / 87% | 68% |
| 900 | 11.9% / 9.5% | 84 / 70 | 85% / 87% | 71% |
| 1000 | 11.0% / 8.3% | 78 / 61 | 86% / 90% | 74% |
| 1100 | 10.2% / 6.5% | 74 / 50 | 88% / 92% | 80% |
| 1200 | 9.5% / 6.0% | 70 / 47 | 89% / 94% | 82% |
| 1300 | 9.0% / 5.2% | 67 / 44 | 89% / 95% | 84% |
| 1400 | 8.4% / 4.4% | 64 / 41 | 90% / 95% | 84% |
| 1500 | 8.0% / 4.0% | 62 / 38 | 91% / 93% | 86% |
| 1600 | 7.5% / 4.2% | 59 / 37 | 91% / 93% | 86% |
| 1700 | 7.1% / 3.6% | 56 / 32 | 92% / 94% | 88% |
| 1800 | 6.6% / 3.4% | 54 / 33 | 92% / 95% | 87% |
| 1900 | 6.2% / 3.3% | 51 / 31 | 93% / 96% | 88% |
| 2000 | 5.8% / 2.6% | 49 / 26 | 93% / 96% | 90% |
| 2100 | 5.4% / 1.8% | 46 / 20 | 93% / 99% | 93% |
| 2200 | 5.1% / 1.7% | 44 / 19 | 94% / 98% | 94% |
| 2300 | 4.8% / 1.7% | 42 / 19 | 94% / 98% | 95% |
| 2400 | 4.6% / 1.3% | 41 / 16 | 94% / 97% | 96% |
| 2500 | 4.4% / 1.5% | 39 / 15 | 94% / 99% | 98% |
| 2600 | 4.2% / 1.4% | 38 / 15 | 94% / 99% | 98% |
| 2700 | 3.9% / 1.2% | 37 / 16 | 94% / 98% | 99% |
| 2800 | 3.5% / 1.4% | 35 / 15 | 94% / 98% | 100% |

**Gra z botem** ukrywa do końca partii wszystkie oceny, oznaczenia błędów i najlepsze ruchy. Wyniki zapisują się w przeglądarce
(`src/lib/games.ts`); do szacowanego poziomu liczą się tylko partie bez podpowiedzi i cofania.

Ograniczenia: siły względem ludzi jeszcze nie sprawdzono. 10 wygranych jednego gracza z botem 800 (w tym 4, po których wzmocniono boty)
padło, gdy ekran w trakcie gry pokazywał błędy bota i najlepsze ruchy, więc niewiele z nich wynika,
a różnice między botami są mniejsze, niż wynika ze wzoru Elo.

**Heurystyki (reguły, nie silnik):** nazwy motywów taktycznych, cechy pozycyjne, plan strategiczny, słowne uzasadnienia
i „pewność” analizy (z głębokości, stabilności najlepszego ruchu między głębokościami i przewagi nad 2. wariantem).

## Licencja silnika

Stockfish jest na licencji GPL v3 (`public/engine/STOCKFISH-LICENSE.txt`), kod źródłowy: https://github.com/official-stockfish/Stockfish
oraz wersja WebAssembly: https://github.com/nmrugg/stockfish.js
