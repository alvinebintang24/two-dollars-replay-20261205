# Strategy: short-horizon momentum on pump.fun curves

## The idea in one paragraph

On pump.fun, a curve that is actively pumping with broad, accelerating buy flow
tends to keep pumping for a little while — herding follows the tape. This bot
buys strength: price up over a short window, sitting near its window high, with
several distinct buyers and positive net inflow, on a curve old enough to have
survived the launch dump. It exits fast — fixed take-profit, tight stop,
trailing stop once in profit, a short time limit, or a single large sell.

## Why momentum, and why fast exits

Earlier in this session a dip-catch mean-reversion version of this bot was
graded on the dev window three times (net PnL −0.089, −0.202 and −0.136 SOL,
win rate stuck near 30%): dips on these curves mostly keep dipping, and the
1.25% curve fee plus tx fees eat the small bounces that do come. Buying
strength instead means entering with the flow rather than against it, and the
short hold (600 slots, about 4 minutes) plus tight stop are there because a
pump.fun pump that is going to reverse usually does so within minutes. The
edge, if any, is catching the continuation of a move that is already under way
and getting out before the dump.

## Entry rules (all must hold)

- Curve seasoned: at least 120 slots since its CreateEvent (fresh launches are
  mostly bundled and dumped).
- Real SOL reserves between 3 and 80 SOL (liquid enough to exit; far from
  completion).
- Price up at least 6% over the last 30 slots, but no more than 100% (skip
  curves that already went vertical inside one window).
- Price now at least 97% of the highest price in the last 30 slots (holding
  near its high, not already rolling over).
- Net SOL flow over the last 30 slots at least +0.5 SOL.
- At least 4 buy trades and at least 4 distinct buying wallets in the window
  (broad buying, not one wallet pumping alone).
- Not already held; at least 120 slots since the last exit on this curve;
  at most 2 entries per curve over the run.

## Sizing

- 0.10 SOL per entry, capped by the 1%-of-real-reserve order cap and by free cash.
- At most 4 momentum positions open at once (the 5th position slot is reserved
  for probes); at most 8 SOL at cost across all positions.
- One buy per entry — no pyramiding. Chasing a runner with ever-bigger size is
  how a good entry turns into a top-tick.

## Exit rules (sell the whole position)

- Take profit: net value >= cost x 1.12.
- Stop loss: net value <= cost x 0.92.
- Trailing stop: once value reaches cost x 1.05, exit if it falls 5% under its peak.
- Time limit: exit after 600 slots held (about 4 minutes).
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

- Momentum fails when the move is already over at entry: the bot can buy the
  top of a pump and ride the dump to its stop.
- Fees are ~3% round-trip on a 0.10 SOL trade, so the take-profit must clear
  that bar on most winners; the win rate matters more than the size of wins.
- In a 6-hour final window the bot may see far fewer pumps than in the 24-hour
  dev window; the probe mechanism keeps the coin count up, but probes cost fees.
- Dev-window results are one small sample: the stress copies in `grade-local
  --stress` say how much of the score leans on this window's particular coins.
