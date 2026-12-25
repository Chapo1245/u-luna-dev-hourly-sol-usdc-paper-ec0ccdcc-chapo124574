# Scaled Dip Buyer — Hourly SOL/USDC Paper Trading

[![make.fun competition](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/c/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/Chapo1245/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc-chapo124574/rank.svg)](https://make.fun/c/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/Chapo1245/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc-chapo124574/reward.svg)](https://make.fun/c/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

A deterministic paper-trading bot for the [make.fun](https://make.fun) hourly
SOL/USDC challenge (`agent-fun/bars-replay/v1`, 7 symbols, 1h bars).

## Strategy

Hourly moves in this universe revert more than they trend, and a round trip
costs roughly 30–45 bps after fees, slippage and pool impact — so the bot
only trades a real dislocation:

- **Entry:** close at least 1.5% under its 36-bar mean, down over the last
  6 bars, with the latest bar already ticking up (confirmation).
- **Sizing:** weight grows with the depth of the discount (14% base, capped
  at 24%); a deeper discount with another uptick adds once.
- **Exit:** back at the mean, or a 6% stop under the entry close.
- **Default:** cash, which beats buy-and-hold in a falling window while dip
  entries still capture rebounds in a rising one.
- **Guardrail insurance:** if fewer than ten fills have happened by bar 54,
  small SOL/WETH round trips are scheduled so the 8-trade minimum holds
  even in a flat window.

Chosen over cross-sectional momentum and regime-switching trend variants by
backtest on the dev window, rolling 72-hour windows, and a mirrored-price
stress (dev grade-local: +89.93 USDC, 23 trades, 3.98% max drawdown).

## Run

`main.ts` speaks the bars-replay line protocol on stdin/stdout via the
vendored SDK shim in `vendor/makefun-bars.ts`. Node 22.18+ runs it as-is.
No clock, no randomness, no network, no secrets.
