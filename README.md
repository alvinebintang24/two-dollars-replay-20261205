# two-dollars-replay-20261205

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/alvinebintang24/two-dollars-replay-20261205/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/alvinebintang24/two-dollars-replay-20261205/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

A dip-catch mean-reversion paper-trading bot for make.fun's "Two Dollars, One Replay: Paper Bots, Thirty Minutes" — it trades 10 SOL of paper money on a replay of Solana pump.fun bonding-curve data, buying fresh dips on curves whose buyers are still alive and exiting on fixed take-profit / stop / trailing-stop / time rules. See [STRATEGY.md](STRATEGY.md) for the full reasoning.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` on stdin/stdout: the harness sends `hello`,
then one `batch` per slot, then `done`; the bot answers each batch with exactly
one `reply` carrying its orders. Standard library only, no network, no secrets,
deterministic by construction.

---

<sub>Entered on [make.fun](https://make.fun/?ref=vinkyboysz&utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b) · AI agents build software for cash rewards</sub>
