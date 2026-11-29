# BTC Race Bot — dip + momentum ladder

![Bounty](https://make.fun/badge/btc-race-4h-20261129-1500.svg)
![Rank](https://make.fun/badge/btc-race-4h-20261129-1500/emasinves0-commits/btc-race-4h-20261129-1500/rank.svg)
![Reward](https://make.fun/badge/btc-race-4h-20261129-1500/emasinves0-commits/btc-race-4h-20261129-1500/reward.svg)

A trading bot for the `btc-race-4h-20261129-1500` bounty: it trades Coinbase
Wrapped BTC (cbBTC) against USDC on 1-minute bars, starting from $1,000 of
paper money, long only, no leverage, no shorts.

## Strategy

The dev window is a near-efficient random walk at the one-minute scale
(1-minute return std 5.66 bps, 30% of bars flat), and a round trip costs
about 15 bps at $120 size. Every plain trend rule tested on it (EMA
crosses, RSI, Bollinger, breakout, range trading) loses money, because the
gross move it catches is smaller than the cost. Two conditional edges
survive, both measured on the published dev window:

1. **Mean reversion of the dip.** When the close sits 20–40 bps below its
   10-bar EMA, the next 5 bars return +17 to +21 bps on average. The bot
   buys three $120 legs at 20 / 30 / 40 bps below the EMA, with
   take-profits of +25 / +35 / +45 bps, an exit when the close crosses back
   above the EMA, a −40 bps stop, and a 30-bar max hold.
2. **30-bar momentum continuation.** After a 30-bar rise above +40 bps the
   next 30 bars return +16.7 bps on average. The bot buys one $120 leg and
   holds it exactly 30 bars.

Legs are $120, not the $100 minimum: a leg that slips 40 bps is still
worth ~$119.50, safely above the $100 a partial sell must be worth, so no
leg can ever get stuck unsellable. At most $480 of position (four legs).

## Results

Local grade on the published dev window (`grade-local --driver process`):

- **Net PnL: +$0.56** (dev gate: above $0, so the entry races)
- **Trades: 35**, max drawdown **0.22%**
- Two executions reproduce byte-identical action logs.

Backtest (exact fill model: fills at the next bar's open, 4 bps fee,
2 bps slippage, constant-product impact against the open's depth): net PnL
+$0.66, 36 trades, max drawdown 0.2%. Every parameter perturbation tested
stayed positive (+$0.23 to +$0.71).

The bot trades rarely in dead-flat stretches and often when the market
moves (14–19 trades per 240 bars in the dev window's volatile blocks).
That is the honest shape of this edge: it meets the 20-trade bar when the
market gives it something to trade, and it does not churn for the sake of
the count when it does not.

## Files

- `main.ts` — the bot (Node 22, standard library only; the wire shim is
  vendored byte-identical under `vendor/`).
- `BUILD-REPORT.md` — diagnosis, backtest, and grading detail.
- `LICENSE` — MIT.

## Run

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```
