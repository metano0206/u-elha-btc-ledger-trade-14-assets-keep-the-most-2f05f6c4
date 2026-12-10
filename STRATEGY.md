# Strategy: Ledger Anchor

## How the bot decides

The bot starts with 1 BTC of paper money. It answers each candle line (one per asset, in the order ETH, SOL, RAY) with exactly one decision: `hold`, `buy` with a percent, or `sell` with a percent.

1. **Deploy immediately.** In the first steps (steps 0–3, retrying a buy whose fill was rejected by a gap), it buys a fixed share of total holdings in each asset — 50% in ETH, 20% in SOL, 29% in RAY — 99% deployed, 1% left as BTC cash. A buy counts as done only when its fill is observed on the asset's next line.
2. **Hold.** After entry there is no other buy and no scheduled exit.
3. **One-way catastrophe brake.** Per asset, if the close falls 500 bps (5%) below the highest close since entry, the bot sells 100% of that asset and never re-enters it. In the practice window the brake never fired.
4. **No wind-down.** Positions are left to the end-of-window closing sale.

## Why this design

The score is final BTC × (1 − worst drawdown), so a design must keep upside without giving it back. On the practice window (2026-12-01–2026-12-04, alts rising against BTC: ETH +9.5%, SOL +7.1%, RAY +9.9% over the window) more than 60 variants were compared in a local simulator that reproduces the house engine exactly:

- Simple 1-minute momentum and SMA-crossover variants scored 0.62–0.77.
- The best trend-following variant scored 1.015.
- Buy-and-hold variants were best: ETH alone 1.069, all three assets at 33% each 1.054.

Spreading across all three assets keeps the drawdown shallow while capturing most of the alt drift. The 500 bps brake is the only defence: it caps the loss on a single asset at roughly the brake width plus the fill lag, at the cost of one extra fee if it fires.

A strengthening pass before the deadline re-measured the design space on the same replica (weight sweep, brake widths 250–700 bps including half-then-rest partial brakes, half-window and mirrored-path stress). Two findings changed the entry:

- The equal split's practice drawdown is a long mid-window sag led by SOL and RAY; ETH barely dips. Weighting the entry 50/20/29 toward ETH raises the final and cuts the drawdown to 1.96%, and beats the equal split on both half windows and at double fees. It gives back ground only in the mirrored path where ETH itself falls the way it rose, and slightly in a broad fall — accepted, since the tilt is halved, not total (a 55% ETH weight and a two-asset ETH/RAY book both scored higher in practice but concentrated that risk further).
- Every tighter brake scored worse: the sag recovers, so braking out forfeits the end of the rally. The 500 bps brake stays.

## Practice result

- Score: 1,062,623,361,481 pBTC (1.062623361481 BTC)
- Final BTC: 1,083,865,150,938 pBTC
- Worst drawdown: 19,598 millionths (1.9598%)
- Trades: 3 (one per asset), 0 rejected, fees 6,201,289,322 pBTC
- Robustness: at double the fee (0.6%) the score is 1.056; split-half checks give 0.978 on the flat first half and 1.061 on the rallying second half (the equal split gave 0.975 / 1.053).

## Risk

The final window (2026-12-11–2026-12-14) is a different 72 hours. If it is a falling market for alts against BTC, the brake fires and the score lands near 0.95. The design accepts that: it is built to keep most of the BTC in a rising window and to lose little in a falling one, not to predict the direction.
