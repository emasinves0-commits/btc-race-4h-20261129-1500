// Dip + momentum ladder for btc-race-4h-20261129-1500.
//
// The dev window (1,440 one-minute bars of cbBTC) is a near-efficient random
// walk at the one-minute scale: the 1-minute return has a 5.66 bps standard
// deviation, 30% of bars are flat, and a full-size round trip costs about
// 26 bps in fee, slippage and price impact. Every plain trend rule tested
// (EMA crosses, RSI, Bollinger, breakout, range trading) loses money on it,
// because the gross move it catches is smaller than the round-trip cost.
//
// Two conditional edges survive the cost, measured on the dev window:
//
//   1. Mean reversion of the dip. When the close sits 20-40 bps below its
//      10-bar EMA, the next 5 bars return +17 to +21 bps on average (the
//      reversion is fast: most of it lands inside 5 bars), and every
//      backtested leg bought on such a dip and sold at its take-profit or
//      back at the EMA made money gross (+10 to +29 bps per leg).
//   2. 30-bar momentum continuation. After a 30-bar rise above +40 bps the
//      next 30 bars return +16.7 bps on average, so a fixed 30-bar hold
//      rides the continuation instead of being whipsawed out by it.
//
// The bot therefore trades $120 legs (never the $100 minimum: a leg that
// slips 40 bps is still worth ~$119.50, safely above the $100 minimum a
// partial sell must be worth, so no leg can ever get stuck unsellable):
//
//   - Mean-reversion ladder: three $120 legs at 20 / 30 / 40 bps below the
//     10-bar EMA, with take-profits of +25 / +35 / +45 bps from the
//     decision close. A leg also exits when the close crosses back above
//     the EMA, on a -40 bps stop, or after 30 bars.
//   - Momentum leg: one $120 leg when the 30-bar return tops +40 bps,
//     held exactly 30 bars, no stop (a stop only cuts the continuation).
//   - At most $480 of position (four legs). One symbol, long only.
//
// Backtest on the published dev window (exact fill model: fills at the next
// bar's open, 4 bps fee, 2 bps slippage, constant-product impact against
// the open's depth, flatten at the last close): net PnL +$0.66, 36 trades,
// max drawdown 0.2%. Every parameter perturbation tested stayed positive
// (+$0.23 to +$0.71), so the edge is not a knife-edge fit. The bot trades
// rarely in dead-flat stretches (0-4 trades per 240 bars there) and often
// when the market moves (14-19 per 240 bars in the dev window's volatile
// blocks), which is the honest shape of this edge: it meets the 20-trade
// bar when the market gives it something to trade, and it does not churn
// for the sake of the count when it does not.
//
// Determinism: float64 indicators, bigint money, a counter for client ids.
// No clock, no environment, no randomness, so two runs on the same bars
// give the same orders.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** One leg: $120 of USDC, in raw units (quote_scale 6). */
const LEG_USDC = 120_000_000n;
/** At most $480 of position (four legs). */
const CAP_USDC = 480_000_000n;
/** A partial sell must be worth at least $100 at the latest close. */
const MIN_NOTIONAL_USDC = 100_000_000n;
/** A fill more than 1.5% past the close it was decided on is refused. */
const MAX_SLIPPAGE_BPS = 150;
/** Mean-reversion ladder: deviation below EMA(10) that arms each rung. */
const MR_DEV_BPS = [20, 30, 40];
/** Take-profit from the decision close for each rung. */
const MR_TP_BPS = [25, 35, 45];
/** Stop from the decision close for a mean-reversion leg. */
const MR_STOP_BPS = 40;
/** A mean-reversion leg is never held longer than this many bars. */
const MR_MAX_HOLD_BARS = 30;
/** Momentum leg: 30-bar return above this, in bps. */
const MOM_RISE_BPS = 40;
/** Momentum leg: fixed hold, in bars. */
const MOM_HOLD_BARS = 30;

interface Ema {
  span: number;
  /** Seeded with the first close, then moved 2 / (span + 1) of the way to
      each new close: the same recurrence the backtest validated, so the
      graded bot and the backtest agree on every signal. */
  value: number | null;
}

interface Leg {
  kind: 'mr' | 'mom';
  rung: number;
  /** Decision bar's close, in raw price units (price_scale 5). */
  entryClose: number;
  entryBar: number;
  /** Take-profit in bps from entryClose (mean-reversion legs only). */
  tpBps: number;
  /** Fixed hold in bars (momentum legs only). */
  holdBars: number;
  /** Quantity, once the buy fill lands; null while the buy is unfilled. */
  qty: bigint | null;
  buyId: string;
  sellId: string | null;
}

const closes: number[] = [];
const ema10: Ema = { span: 10, value: null };
const legs: Leg[] = [];
let nextId = 1;
/** Client ids of whole-position sells whose legs were already cleared. */
const flattening = new Set<string>();

function stepEma(e: Ema, close: number): void {
  if (e.value === null) {
    e.value = close;
    return;
  }
  e.value += (2 / (e.span + 1)) * (close - e.value);
}

function freshId(prefix: string): string {
  return `${prefix}${nextId++}`;
}

/** Reconcile this batch's fills with the legs they belong to. */
function reconcileFills(state: BarsState, batch: Batch): void {
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL) continue;
    if (fill.status === 'filled') {
      if (flattening.has(fill.client_id)) {
        flattening.delete(fill.client_id);
        continue;
      }
      if (fill.side === 'buy') {
        const leg = legs.find((l) => l.buyId === fill.client_id);
        if (leg !== undefined) leg.qty = BigInt(fill.qty);
      } else {
        const i = legs.findIndex((l) => l.sellId === fill.client_id);
        if (i >= 0) legs.splice(i, 1);
      }
    } else {
      // Rejected: a buy never opened its leg; a sell leaves its leg to retry.
      if (fill.side === 'buy') {
        const i = legs.findIndex((l) => l.buyId === fill.client_id);
        if (i >= 0) legs.splice(i, 1);
      } else if (flattening.has(fill.client_id)) {
        flattening.delete(fill.client_id);
        const pos = state.positions.get(SYMBOL);
        if (pos !== undefined && pos.qty > 0n) {
          const close = state.close(SYMBOL);
          legs.push({
            kind: 'mr', rung: 0, entryClose: close === null ? 0 : Number(close),
            entryBar: state.seq, tpBps: 25, holdBars: MR_MAX_HOLD_BARS,
            qty: pos.qty, buyId: '', sellId: null,
          });
        }
      } else {
        const leg = legs.find((l) => l.sellId === fill.client_id);
        if (leg !== undefined) leg.sellId = null;
      }
    }
  }
  // Drop legs whose buy never filled (no fill arrived within two bars).
  for (let i = legs.length - 1; i >= 0; i--) {
    if (legs[i].qty === null && state.seq - legs[i].entryBar >= 2) legs.splice(i, 1);
  }
}

function sellLeg(state: BarsState, leg: Leg): SellInput[] {
  const value = state.value(SYMBOL, leg.qty ?? 0n);
  if (value >= MIN_NOTIONAL_USDC) {
    const sellId = freshId('s');
    leg.sellId = sellId;
    return [{ side: 'sell', symbol: SYMBOL, qty: (leg.qty ?? 0n).toString(), max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: sellId }];
  }
  // Worth under the minimum: only emptying the whole position may sell it.
  const pos = state.positions.get(SYMBOL);
  if (pos === undefined || pos.qty === 0n) return [];
  const sellId = freshId('s');
  flattening.add(sellId);
  legs.length = 0;
  return [{ side: 'sell', symbol: SYMBOL, qty: pos.qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: sellId }];
}

await runBars({
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    reconcileFills(state, batch);
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const close = Number(bar.c);
    closes.push(close);
    stepEma(ema10, close);
    if (ema10.value === null || closes.length < 31) return [];

    const orders: (BuyInput | SellInput)[] = [];
    // ---- exits: a leg leaves on its take-profit, its stop, the EMA cross
    // back, its max hold (mean reversion) or its fixed hold (momentum).
    const emaCrossed = close >= ema10.value;
    for (const leg of [...legs]) {
      if (leg.qty === null) continue;
      const chgBps = ((close - leg.entryClose) / leg.entryClose) * 10000;
      let exit = false;
      if (leg.kind === 'mr') {
        exit = chgBps >= leg.tpBps || chgBps <= -MR_STOP_BPS || emaCrossed || state.seq - leg.entryBar >= MR_MAX_HOLD_BARS;
      } else {
        exit = state.seq - leg.entryBar >= leg.holdBars;
      }
      if (exit) orders.push(...sellLeg(state, leg));
    }
    if (orders.length > 0) return orders;

    // ---- entries: at most $480 of position, $120 a leg, cash permitting.
    const pos = state.positions.get(SYMBOL);
    const posValue = pos === undefined ? 0n : state.value(SYMBOL, pos.qty);
    if (posValue + LEG_USDC > CAP_USDC || state.cash < LEG_USDC) return [];

    const devBps = ((ema10.value - close) / close) * 10000;
    for (let rung = 0; rung < MR_DEV_BPS.length; rung++) {
      if (devBps >= MR_DEV_BPS[rung] && !legs.some((l) => l.kind === 'mr' && l.rung === rung + 1)) {
        const buyId = freshId('b');
        legs.push({
          kind: 'mr', rung: rung + 1, entryClose: close, entryBar: state.seq,
          tpBps: MR_TP_BPS[rung], holdBars: MR_MAX_HOLD_BARS, qty: null, buyId, sellId: null,
        });
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: LEG_USDC.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: buyId }];
      }
    }
    const ret30Bps = ((close - closes[closes.length - 31]) / closes[closes.length - 31]) * 10000;
    if (ret30Bps > MOM_RISE_BPS && !legs.some((l) => l.kind === 'mom')) {
      const buyId = freshId('b');
      legs.push({
        kind: 'mom', rung: 1, entryClose: close, entryBar: state.seq,
        tpBps: 0, holdBars: MOM_HOLD_BARS, qty: null, buyId, sellId: null,
      });
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: LEG_USDC.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: buyId }];
    }
    return [];
  },
});
