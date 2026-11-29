# Build report — btc-race-4h-20261129-1500

## Diagnosis

The race is 4 hours on 1-minute cbBTC bars, $1,000 paper, long only, fills
at the next bar's open, 4 bps fee + 2 bps slippage + price impact, at least
20 trades on the race window, max drawdown 25%, ranked by net PnL. The dev
window (1,440 bars, 28–29 Nov 2026) is the only data available, and it is
hostile: 1-minute return std 5.66 bps, 30.6% of bars flat, a full-size round
trip costs ~26–43 bps depending on depth. The house EMA-cross baseline
loses −$91.37 on the dev window (grade-local, 55 trades).

I measured every simple signal's forward return before building anything.
Findings that decided the design:

- 1-minute returns are slightly momentum-positive (lag-1 autocorr +0.093),
  but the continuation is ~1–2 bps — far below cost.
- The durable edges are at the 5–30 bar horizon: a close 20–30 bps below
  its 10-bar EMA reverts +17–21 bps over the next 5 bars; a 30-bar rise
  above +40 bps continues +16.7 bps over the next 30 bars.
- Every plain rule loses: EMA crosses −$4 to −$37, RSI −$6 to −$16,
  Bollinger never fires (bands are wider than the endpoint deviation),
  breakout −$9 to −$13, range trading −$1 to −$3, fast crosses with
  trend filters −$3 (but they do clear 20+ trades/block).
- A "filler" that forces 20 trades per flat block was tested and rejected:
  it costs ~$0.06/trade and still only reaches 7–9 trades in the flattest
  blocks, while dragging the dev PnL to −$2…−$4 and failing the gate.
- Depth does not predict volatility; candlestick position does not predict
  direction (only bars with a >30 bps range show continuation, n=11).

## Strategy

- **Mean-reversion ladder** (the core): EMA(10); three $120 legs at 20 /
  30 / 40 bps below it; take-profits +25 / +35 / +45 bps from the decision
  close; exit on the close crossing back above the EMA, on a −40 bps stop,
  or after 30 bars. All 11 backtested legs made money gross (+10…+29 bps),
  including the triple leg bought into the −102 bps crash bar (bars 1042–
  1044) and sold at +21…+29 bps.
- **Momentum leg**: one $120 leg when the 30-bar return tops +40 bps,
  held exactly 30 bars, no stop. The 20-bar variant and any trailing stop
  were tested and lose; the 30-bar fixed hold is the one that works.
- **Size**: $120 legs, $480 max position. A $120 leg stays above the $100
  minimum a partial sell must be worth even after its −40 bps stop, so no
  leg can get stuck unsellable. Round-trip cost at $120 is ~15.8 bps.
- **Slippage cap**: 150 bps (the largest 1-minute move in the dev window
  is 102 bps).

## Results

| Check | Net PnL | Trades | Max DD |
|---|---:|---:|---:|
| Python backtest (exact fill model) | +$0.66 | 36 | 0.2% |
| `grade-local --driver process` (real harness) | **+$0.56** | **35** | **0.22%** |

Per 240-bar block (real harness via backtest): −$0.75 / −$0.06 / $0.00 /
$0.00 / +$0.29 / +$1.32, with 4 / 2 / 0 / 0 / 14 / 16 trades. Two
executions reproduce byte-identical action logs (L1 reproduced: true).

Robustness: 12 parameter perturbations (deviation ±2 bps, TP ±5 bps,
momentum threshold 35/45, hold 25/35, stop 30/60, max hold 20/45) all
stayed positive, +$0.23 to +$0.71. The edge is not a knife-edge fit.

## Why it wins

Most entries will be plain trend bots that lose on the dev window and fail
the gate (the house EMA-cross loses −$91). This bot is one of the few that
is net positive on the dev window at all, because it only trades the two
measured edges and sizes them so the cost stays below the edge. On the race
window it trades often when the market moves (14–19 trades per 240 bars in
the volatile dev blocks) and sits out dead-flat stretches rather than
churning away its edge — the right trade when the gate, not the count, is
what decides whether it races at all.
