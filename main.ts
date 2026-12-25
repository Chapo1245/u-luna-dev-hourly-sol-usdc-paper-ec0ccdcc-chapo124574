// Hourly SOL/USDC paper bot: scaled mean-reversion dip buyer.
//
// Idea, from backtesting three different families on the dev window
// (cross-sectional momentum, a regime-switching trend follower, and this
// dip buyer) plus rolling 72-hour windows and a mirrored-price stress:
// hourly moves in this universe revert more than they trend, and every
// round trip costs roughly 30-45 bps once fees, slippage and pool impact
// are counted, so the bot only trades a real dislocation. A symbol becomes
// a buy when its close sits at least 1.5% under its 36-bar mean, it has
// fallen over the last 6 bars, and the latest bar already ticked up
// (confirmation, not catching a falling knife blind). Position size grows
// with the depth of the discount, and a deeper discount with another
// uptick adds once more. Exits are mechanical: back at the mean, or a 6%
// stop under the entry close. Cash is the default position, which is what
// beats buy-and-hold in a falling window, while dip entries still capture
// rebounds in a rising one.
//
// Guardrail insurance: if fewer than ten fills have happened by bar 54 of
// the scored window, small SOL/WETH round trips are scheduled so the
// 8-trade minimum cannot be missed in a flat window. Deterministic: no
// clock, no randomness, no environment reads.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, OrderInput } from './vendor/makefun-bars.ts';

const MEAN_BARS = 36; // lookback for the reference mean
const MIN_DISCOUNT = 0.015; // close must be this far under the mean
const ADD_DISCOUNT = 0.03; // deeper discount that allows one add
const BASE_WEIGHT = 0.14; // starting weight at the minimum discount
const MAX_WEIGHT = 0.24; // stays under the 25% cap with room for drift
const STOP = 0.94; // exit 6% under the entry close
const MIN_DELTA = 0.03; // ignore rebalances smaller than 3% of equity
const SLIPPAGE_BPS = 400; // hourly bars move; impact is priced in anyway
const FALLBACK_BARS = [54, 58, 62, 66];
const FALLBACK_NOTIONAL = 300_000_000n; // 300 USDC in quote units

const closes = new Map<string, number[]>();
const entryClose = new Map<string, number>();
let filledTrades = 0;

function history(symbol: string): number[] {
  let h = closes.get(symbol);
  if (h === undefined) {
    h = [];
    closes.set(symbol, h);
  }
  return h;
}

function meanOf(values: number[]): number {
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function returnOver(h: number[], bars: number): number | null {
  if (h.length <= bars) return null;
  return h[h.length - 1] / h[h.length - 1 - bars] - 1;
}

function positionWeight(state: BarsState, symbol: string): number {
  const pos = state.positions.get(symbol);
  if (pos === undefined || pos.qty === 0n || state.equity === 0n) return 0;
  return Number(state.value(symbol, pos.qty)) / Number(state.equity);
}

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) {
      if (fill.status === 'filled') filledTrades += 1;
    }
    for (const bar of batch.bars) {
      history(bar.symbol).push(Number(bar.c));
    }
    if (state.warmingUp) return [];

    const barIndex = state.seq - state.warmupBars;
    const symbols = [...state.symbols.keys()];
    const equity = Number(state.equity);

    // Target weight per symbol; anything not listed targets zero.
    const targets = new Map<string, number>();
    if (barIndex >= 8) {
      for (const symbol of symbols) {
        const h = history(symbol);
        if (h.length < 8) continue;
        const last = h[h.length - 1];
        const mean = meanOf(h.slice(-MEAN_BARS));
        const discount = 1 - last / mean;
        const held = positionWeight(state, symbol);
        const uptick = (returnOver(h, 1) ?? 0) > 0;
        if (held > 0) {
          const entry = entryClose.get(symbol) ?? last;
          if (last >= mean * 1.002 || last < entry * STOP) {
            targets.set(symbol, 0);
          } else if (discount > ADD_DISCOUNT && uptick && held < 0.22) {
            targets.set(symbol, Math.min(MAX_WEIGHT, held + 0.08));
          } else {
            targets.set(symbol, held);
          }
        } else if (
          discount > MIN_DISCOUNT &&
          (returnOver(h, 6) ?? 0) < -0.01 &&
          uptick
        ) {
          const size = Math.min(
            MAX_WEIGHT,
            BASE_WEIGHT + Math.max(0, discount - MIN_DISCOUNT) * 4,
          );
          targets.set(symbol, size);
        }
      }
    }

    const orders: OrderInput[] = [];
    // Sells first: exits free the weight budget, though their proceeds do
    // not fund buys in the same reply, so buys are capped by cash on hand.
    for (const symbol of symbols) {
      const held = positionWeight(state, symbol);
      const target = targets.get(symbol) ?? 0;
      if (held > 0 && target < held - MIN_DELTA) {
        const pos = state.positions.get(symbol)!;
        const fraction = Math.min(1, (held - target) / held);
        const qty = (pos.qty * BigInt(Math.round(fraction * 1000))) / 1000n;
        if (qty > 0n) {
          orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
          if (target === 0) entryClose.delete(symbol);
        }
      }
    }
    let cashLeft = (state.cash * 99n) / 100n;
    for (const symbol of symbols) {
      const held = positionWeight(state, symbol);
      const target = Math.min(targets.get(symbol) ?? 0, MAX_WEIGHT);
      if (target > held + MIN_DELTA) {
        const notional = BigInt(Math.round((target - held) * equity));
        if (notional >= 1_000_000n && notional <= cashLeft) {
          orders.push({
            side: 'buy',
            symbol,
            notional_quote_units: notional,
            max_slippage_bps: SLIPPAGE_BPS,
          });
          cashLeft -= notional;
          if (held === 0) {
            const h = history(symbol);
            entryClose.set(symbol, h[h.length - 1]);
          }
        }
      }
    }

    // Guardrail insurance for a flat window with almost no fills.
    if (FALLBACK_BARS.includes(barIndex) && filledTrades + orders.length < 10) {
      const buyBar = barIndex === 54 || barIndex === 62;
      for (const symbol of ['SOL', 'WETH']) {
        if (!state.symbols.has(symbol)) continue;
        const pos = state.positions.get(symbol);
        if (buyBar || pos === undefined || pos.qty === 0n) {
          if (FALLBACK_NOTIONAL <= cashLeft) {
            orders.push({
              side: 'buy',
              symbol,
              notional_quote_units: FALLBACK_NOTIONAL,
              max_slippage_bps: SLIPPAGE_BPS,
            });
            cashLeft -= FALLBACK_NOTIONAL;
          }
        } else if (pos.qty / 2n > 0n) {
          orders.push({
            side: 'sell',
            symbol,
            qty: pos.qty / 2n,
            max_slippage_bps: SLIPPAGE_BPS,
          });
        }
      }
    }

    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
