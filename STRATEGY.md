# Strategy: dip-catch mean reversion on seasoned pump.fun curves

## The idea in one paragraph

Most pump.fun curves bleed out after launch, but curves that keep attracting
buyers bounce after sharp pullbacks. This bot buys a **fresh dip** — price at
least 12% under its 48-slot high — only on a curve whose longer-window flow is
still net positive, with many distinct buyers, and whose last few trades already
show buying resuming. Winners are allowed to run: a wide take-profit with a
trailing stop once well in profit, a stop, a long time limit, or a single large
sell (capitulation).

## How this design was reached

Four exit/entry combinations were graded on the dev window in this session, plus
one momentum pivot:

| version | design | dev net PnL | win rate | round trips |
|---|---|---|---|---|
| A | dip, TP 10% / SL 14% / hold 1200 | −0.089 SOL | 30.8% | 117 |
| B | deeper dip + bounce filter, TP 18% / hold 2400 | −0.202 SOL | 24.8% | 101 |
| C | stricter demand filter, SL 10% / hold 900 | −0.136 SOL | 30.2% | 116 |
| D | momentum (buy strength) | −1.199 SOL | 31.9% | 301 |
| **E1 (shipped)** | **dip, TP 20% / SL 12% / trail 10% / hold 2400** | **−0.072 SOL** | **29.9%** | **117** |
| E2 | dip, quick scalps TP/SL 8% / hold 600 | −0.156 SOL | 27.4% | 117 |

Buying strength (D) bled badly — it buys tops into the 2-slot latency and the
fees. Quick scalps (E2) cannot clear the ~3% round-trip fee. Letting winners
run (E1) was the best of the measured variants, so it ships, with the caveat
below: the dev window is one 24-hour sample and the score is still slightly
negative, so this entry is a measured near-breakeven, not a proven winner.

## Entry rules (all must hold)

- Curve seasoned: at least 240 slots since its CreateEvent (fresh launches are
  mostly bundled and dumped).
- Real SOL reserves between 2 and 70 SOL (liquid enough to exit; far from
  completion).
- Price now at least 12% below the highest price in the last 48 slots.
- Net SOL flow over the last 240 slots is positive (buys exceed sells).
- At least 8 distinct buying wallets over the last 240 slots.
- At least 5 buy trades in the last 48 slots.
- Buying resuming: at least 2 buys and positive net flow in the last 12 slots.
- Not already held; at least 120 slots since the last exit on this curve;
  at most 2 entries per curve over the run.

## Sizing

- 0.08 SOL per entry, capped by the 1%-of-real-reserve order cap and by free cash.
- At most 4 dip positions open at once (the 5th position slot is reserved for
  probes); at most 8 SOL at cost across all positions.
- One buy per entry — no pyramiding. A dip that keeps dipping is not averaged down.

## Exit rules (sell the whole position)

- Take profit: net value >= cost x 1.20.
- Stop loss: net value <= cost x 0.88.
- Trailing stop: once value reaches cost x 1.10, exit if it falls 10% under its peak.
- Time limit: exit after 2400 slots held (about 16 minutes).
- Capitulation: any single recorded sell of 2 SOL or more on the curve.
- A curve that completes is closed by the replay itself.

Value is always net of the 1.25% curve fee and the tx fee, and cost is
fee-inclusive, so the thresholds are true net returns.

## Guardrail pacing

The competition requires a round trip of at least 0.01 SOL on at least 20 coins
and a maximum drawdown of 50%. If the bot's own fills or distinct coins fall
behind the pace for 30 coins / 120 fills over a 6-hour window, it opens a tiny
0.02 SOL probe round trip on a liquid curve it just saw trade, and sells it as
soon as the buy lands. Probes are insurance for the guardrail, not a profit
engine, and at most one is in flight at a time. On the dev window the bot
cleared the guardrail on dip trades alone (78 coins, 117 round trips).

## Determinism

No clock, no randomness, no network, no files. All decisions come from the batch
stream (events, marks, fills, account) in arrival order, and iteration is only
over insertion-ordered maps. The two grading executions therefore produce
identical action logs (verified: `grade-local` reports "L1 regrade reproduced
byte for byte").

## Risks, stated plainly

- Mean reversion fails when a curve is dying rather than dipping; the demand
  filters reduce this but cannot remove it.
- Fees are ~3% round-trip on a 0.08 SOL trade, so the take-profit must clear
  that bar on most winners; the win rate (~30%) matters more than the size of wins.
- The dev score is slightly negative (−0.072 SOL): this entry is the best of the
  measured variants, not a proven winner. The final 6-hour window is a different
  sample and could score either way.
- In a 6-hour final window the bot may see far fewer dips than in the 24-hour
  dev window; the probe mechanism keeps the coin count up, but probes cost fees.
