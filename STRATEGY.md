# Strategy: Ledger Anchor

## How the bot decides

The bot starts with 1 BTC of paper money. It answers each candle line (one per asset, in the order ETH, SOL, RAY) with exactly one decision: `hold`, `buy` with a percent, or `sell` with a percent.

1. **Deploy immediately.** In the first steps (steps 0–3, retrying a buy whose fill was rejected by a gap), it buys 33% of total holdings in each of ETH, SOL and RAY — 99% deployed, 1% left as BTC cash. A buy counts as done only when its fill is observed on the asset's next line.
2. **Hold.** After entry there is no other buy and no scheduled exit.
3. **One-way catastrophe brake.** Per asset, if the close falls 500 bps (5%) below the highest close since entry, the bot sells 100% of that asset and never re-enters it. In the practice window the brake never fired.
4. **No wind-down.** Positions are left to the end-of-window closing sale.

## Why this design

The score is final BTC × (1 − worst drawdown), so a design must keep upside without giving it back. On the practice window (2026-12-01–2026-12-04, alts rising against BTC: ETH +9.5%, SOL +7.1%, RAY +9.9% over the window) more than 60 variants were compared in a local simulator that reproduces the house engine exactly:

- Simple 1-minute momentum and SMA-crossover variants scored 0.62–0.77.
- The best trend-following variant scored 1.015.
- Buy-and-hold variants were best: ETH alone 1.069, all three assets at 33% each 1.054.

Spreading across all three assets keeps the drawdown shallow (worst 2.4506% in practice) while capturing most of the alt drift. The 500 bps brake is the only defence: it caps the loss on a single asset at roughly the brake width plus the fill lag, at the cost of one extra fee if it fires.

## Practice result

- Score: 1,054,375,555,056 pBTC (1.054375555056 BTC)
- Final BTC: 1,080,864,236,575 pBTC
- Worst drawdown: 24,506 millionths (2.4506%)
- Trades: 3 (one per asset), 0 rejected, fees 6,192,259,490 pBTC
- Deterministic: two executions give the same action log (action_log_sha256 `5a76277c94fe4911e8a9d65c76d4aa2811c1db01679d27fa33fed422f3b058d5`), L1 regrade reproduced byte for byte.
- Robustness: at double the fee (0.6%) the score is still 1.048; split-half checks give 0.975 on the flat first half and 1.053 on the rallying second half.

## Risk

The final window (2026-12-11–2026-12-14) is a different 72 hours. If it is a falling market for alts against BTC, the brake fires and the score lands near 0.95. The design accepts that: it is built to keep most of the BTC in a rising window and to lose little in a falling one, not to predict the direction.
