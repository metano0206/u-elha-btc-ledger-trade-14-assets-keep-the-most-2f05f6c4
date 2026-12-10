// Ledger Anchor: a BTC Ledger bot for u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.
//
// The score is final BTC times (1 - worst drawdown), so holding BTC alone scores
// exactly 1.0 and any trade must earn its fee (0.3% each way) and its drawdown.
// What the practice window (2026-12-01T00:15Z .. 2026-12-04T00:00Z, 288 steps)
// showed, measured with an exact replica of the house engine:
//   - ETH, SOL and RAY all rose against BTC (+9.5% / +7.1% / +9.9%), the move
//     concentrated in the window's second half; the first half was flat.
//   - One-bar momentum is ruinous here (the kit's momentum baseline scores
//     0.621 with 440 trades and 0.232 BTC of fees). SMA crossovers are worse
//     (scores 0.69-0.77, 124-162 trades). 15-minute returns are ~uncorrelated
//     at lag 1 and multi-bar momentum is inconsistent across assets, so there
//     is no timing edge worth paying 0.3% a side for.
//   - Buy-and-hold of the three alts beats every timed variant: the rally is
//     smooth, pullbacks shallow (worst 181 / 360 / 473 bps for ETH / SOL / RAY),
//     and every exit only costs fees and a late re-entry.
// The design is therefore: deploy at once, hold, and keep one wide brake.
//   - At the first lines (steps 0..3, retrying a buy whose fill a gap rejected)
//     buy a fixed share of total holdings in each of ETH, SOL and RAY: 99%
//     deployed in total. The shares are not equal: a strengthening pass over
//     the same replica (weight sweep, brake variants, half-window and
//     mirrored-path stress) found the equal 33/33/33 split gives back score
//     twice over — the window's worst drawdown is a long mid-window sag led
//     by SOL and RAY while ETH barely dips, so the equal split parks a third
//     of the book in each of the two sagging assets. Weighting the entry
//     50/20/29 toward ETH lifts the final slightly and cuts the practice
//     drawdown from 2.45% to 1.96%; it also scores above the equal split on
//     both half windows and at double fees, and only gives back ground in
//     the mirrored paths where ETH itself is the falling asset. Tighter
//     brakes (250-400 bps, one-way or half-then-rest) all scored worse:
//     the sag recovers, so braking out only forfeits the rally's end.
//   - Hold everything. One-way catastrophe brake per asset: if the close falls
//     500 bps below the highest close since entry, sell 100% of that asset and
//     never re-enter it. 500 bps is wider than any pullback of the practice
//     window, so the brake never fired there; it only caps a regime break.
//   - No other exit, no wind-down (selling early forgoes the rally's last bars),
//     no buys after step 3.
// Practice result (grade-local, process driver): score 1.062623, final
// 1.083865 BTC, worst drawdown 1.96%, 3 trades, 0 rejected, fees 0.006201 BTC;
// at double fees the score is 1.056298. Deterministic: no clock, no randomness,
// every amount a BigInt, every decision a function of the candles seen so far.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…","close":"…","volume":"0"},
//     prices decimal integer strings in pBTC (10^-12 BTC) per whole unit. One line
//     per asset with a candle at each 15-minute step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N},
//     N a whole number 20..100. Anything else counts as a hold.
//   - An order fills at the open of the asset's next candle; one decided on the
//     last step never fills. The bot tracks its own fills: a pending order fills
//     exactly when the asset's next line arrives one step later, at that line's
//     open. A buy the replay rejects (insufficient BTC, zero quantity) still
//     counts as not filled, so the entry is retried while the entry window lasts.
//
// Laid out like the kit's baselines: the grader runs `node /bot/main.ts` with
// this directory mounted at /bot. One file, no import, erasable TypeScript
// (node 22 runs it as it is). Lines are split on "\n" alone, never on a lone
// "\r"; every line read is answered, an empty one or one it cannot read with a hold.

const STEP_MS = 15 * 60_000;
const QTY_PER_UNIT = 10n ** 12n;
const START_PBTC = 10n ** 12n;
/** Entry share of total holdings per asset (sums to 99; see the design note above). */
const ENTRY_PCT: { [asset: string]: number } = { ETH: 50, SOL: 20, RAY: 29 };
const ENTRY_PCT_DEFAULT = 33;
const TRAIL_BPS = 500;
const ENTRY_LAST_STEP = 3;
const HOLD = '{"action":"hold"}\n';

/** One asset's view: what it holds, the order decided on its last line, its peak close since entry. */
interface AssetView {
  qty: bigint;
  latest: bigint;
  pending: { side: 'buy' | 'sell'; amount: bigint; t: number } | null;
  peak: bigint;
  bought: boolean;
}

const views = new Map<string, AssetView>();
let btc = START_PBTC;
let firstT: number | null = null;

const afterFee = (x: bigint): bigint => (x * 9970n) / 10000n;
const valueOf = (qty: bigint, price: bigint): bigint => (qty * price) / QTY_PER_UNIT;

/** Total holdings: the BTC balance plus every position at its latest close, no fee. */
function equity(): bigint {
  let e = btc;
  for (const v of views.values()) if (v.qty > 0n) e += valueOf(v.qty, v.latest);
  return e;
}

/** BTC free for a new buy: the balance less the spend of buys still waiting to fill. */
function freeBtc(): bigint {
  let f = btc;
  for (const v of views.values()) if (v.pending !== null && v.pending.side === 'buy') f -= v.pending.amount;
  return f;
}

/** The catastrophe brake: the close has fallen TRAIL_BPS below the peak close since entry. */
function brakeHit(v: AssetView, close: bigint): boolean {
  return v.qty > 0n && v.peak > 0n && close * 10000n < v.peak * BigInt(10000 - TRAIL_BPS);
}

/**
 * Every line of stdin, split on "\n" alone and decoded as UTF-8: a "\r" stays inside its line (the replay never sends
 * one), an empty line is a line, and a last line with no newline is yielded too. Each is answered before the next is
 * read on.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

/**
 * The decision for one candle line. A line it cannot read (never sent by the replay: not JSON, a price that is not a
 * U64 decimal of at most 20 digits) is answered hold, so it stays in lockstep whatever comes.
 */
function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (typeof asset !== 'string' || !Number.isSafeInteger(t) || typeof open !== 'string' || typeof close !== 'string' || !/^[0-9]{1,20}$/.test(open) || !/^[0-9]{1,20}$/.test(close)) return HOLD;
  const step = firstT === null ? 0 : Math.floor(((t as number) - firstT) / STEP_MS);
  if (firstT === null) firstT = t as number;
  let v = views.get(asset);
  if (v === undefined) views.set(asset, (v = { qty: 0n, latest: 0n, pending: null, peak: 0n, bought: false }));
  // The order decided on this asset's previous line filled at this candle's open only when this is the very next step.
  if (v.pending !== null) {
    if ((t as number) === v.pending.t + STEP_MS) {
      if (v.pending.side === 'buy') {
        const q = (afterFee(v.pending.amount) * QTY_PER_UNIT) / BigInt(open);
        if (q > 0n) {
          btc -= v.pending.amount;
          v.qty += q;
          v.bought = true;
          v.peak = BigInt(close);
        }
      } else {
        const gross = valueOf(v.pending.amount, BigInt(open));
        btc += afterFee(gross);
        v.qty -= v.pending.amount;
        if (v.qty === 0n) v.peak = 0n;
      }
    }
    // Otherwise the order was rejected (no candle at the next step) and nothing changed.
    v.pending = null;
  }
  v.latest = BigInt(close);
  if (v.qty > 0n && BigInt(close) > v.peak) v.peak = BigInt(close);
  // Entry: the first steps only, one weighted leg per asset, counted only once its fill is seen.
  if (v.qty === 0n && !v.bought && step <= ENTRY_LAST_STEP) {
    const pct = ENTRY_PCT[asset] ?? ENTRY_PCT_DEFAULT;
    const spend = (equity() * BigInt(pct)) / 100n;
    if (spend > 0n && freeBtc() * 100n >= spend * 102n) {
      v.pending = { side: 'buy', amount: spend, t: t as number };
      return `{"action":"buy","pct":${pct}}\n`;
    }
    return HOLD;
  }
  // Brake: 500 bps below the peak close since entry; sell all, never re-enter.
  if (brakeHit(v, BigInt(close))) {
    v.pending = { side: 'sell', amount: v.qty, t: t as number };
    return '{"action":"sell","pct":100}\n';
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  // Wait for the pipe to take the answer before reading on: one line out per line in, in lockstep.
  if (!process.stdout.write(decide(line))) await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
}
