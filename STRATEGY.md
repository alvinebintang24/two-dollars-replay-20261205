# Strategy: dip-catch mean reversion on seasoned pump.fun curves

## The idea in one paragraph

Most pump.fun curves bleed out after launch, but the curves that keep attracting
buyers bounce after sharp pullbacks. This bot buys a **fresh dip** — price at
least 12% under its 48-slot high — only on a curve whose longer-window flow is
still net positive, with many distinct buyers, and whose last few trades already
show buying resuming. It then exits on a fixed take-profit, a fixed stop, a
trailing stop once in profit, a hard time limit, or a single large sell.

## Why this, and not momentum

Chasing strength on pump.fun means buying after the move has already happened,
into the teeth of the 1.25% curve fee plus tx fees, and usually into the dump that
follows a pump. Buying the dip instead gets a better entry price on the same
curves, and the filters (net-positive 240-slot flow, 8+ distinct buyers, buying
already resuming in the last 12 slots) are there to separate a dip in a live
curve from a dead curve still sliding to zero. A dip with no buyers behind it is
not a bargain; it is a rug in progress.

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

- Take profit: net value >= cost x 1.10.
- Stop loss: net value <= cost x 0.86.
- Trailing stop: once value reaches cost x 1.06, exit if it falls 6% under its peak.
- Time limit: exit after 1200 slots held (about 8 minutes).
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
engine, and at most one is in flight at a time.

## Determinism

No clock, no randomness, no network, no files. All decisions come from the batch
stream (events, marks, fills, account) in arrival order, and iteration is only
over insertion-ordered maps. The two grading executions therefore produce
identical action logs.

## Risks, stated plainly

- Mean reversion fails when a curve is dying rather than dipping; the demand
  filters reduce this but cannot remove it.
- In a 6-hour final window the bot may see far fewer dips than in the 24-hour
  dev window; the probe mechanism keeps the coin count up, but probes cost fees.
- Fees are ~3% round-trip on a 0.08 SOL trade, so the take-profit must clear
  that bar on most winners; the win rate matters more than the size of wins.
