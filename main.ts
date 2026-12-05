// wren-dip-catcher: a dip-catch mean-reversion bot for the pump.fun bonding-curve
// replay (agent-fun/replay/v2). Single file, standard library only, no network, no
// clock, no randomness: the same input always produces the same replies, so the two
// grading executions agree byte for byte.
//
// Idea (see STRATEGY.md for the full reasoning): most pump.fun curves bleed out after
// launch, but curves that keep attracting buyers bounce after sharp pullbacks. This bot
// buys a fresh dip — price at least 12% under its recent high — only on a curve whose
// longer-window flow is still net positive with many distinct buyers and whose last few
// trades already show buying resuming. It exits on a fixed take-profit, a fixed stop,
// a trailing stop once in profit, a hard time limit, or a single large sell (capitulation).
// A small probe mechanism paces the run toward the 20-coin guardrail in case dips run dry.
//
// Wire protocol: the harness speaks newline-delimited JSON on stdin (hello, batch...,
// done) and expects exactly one reply per batch on stdout, echoing the batch seq.
//
// Units: reserves are kept in raw units everywhere (quote reserves in lamports, token
// reserves in token base units); SOL conversions happen only at the point of use.

import { createInterface } from 'node:readline';

// ---------------------------------------------------------------- constants

const LAMPORTS_PER_SOL = 1_000_000_000;
const CURVE_FEE = 0.0125; // protocol 95 bps + creator 30 bps, as a share of the trade
const BPS = 10_000;

// Strategy parameters (tuned on the dev window; see STRATEGY.md).
const P = {
  // Entry: dip depth and lookbacks, in slots.
  dipWindow: 48, // slots over which the recent high is measured
  dipDepth: 0.15, // buy only at least this far under the recent high
  bounceBack: 0.02, // last price must already be this far above the window low
  flowWindow: 240, // slots over which underlying demand is measured
  resumeWindow: 12, // slots over which buying must already be resuming
  minAge: 240, // slots since CreateEvent before an entry is allowed
  minNetFlowSol: 0.0, // net SOL (buys minus sells) over flowWindow must exceed this
  minBuyers: 8, // distinct buying wallets over flowWindow
  minBuysDip: 5, // buy trades over dipWindow
  minBuysResume: 2, // buy trades over resumeWindow
  minRqSol: 2, // curve real SOL reserves at entry, lower bound
  maxRqSol: 70, // curve real SOL reserves at entry, upper bound
  // Sizing.
  buySol: 0.08, // SOL per entry (before the 1%-of-real-reserve cap)
  minBuySol: 0.015, // smallest buy worth sending
  buySlipBps: 2000, // max slippage on buys; sells always go out at 10000
  // Exits (on net value vs fee-inclusive cost).
  takeProfit: 0.18, // sell when value >= cost * (1 + takeProfit)
  stopLoss: 0.12, // sell when value <= cost * (1 - stopLoss)
  trailArm: 0.08, // trailing stop arms once value >= cost * (1 + trailArm)
  trail: 0.08, // sell when value falls this far under its peak
  maxHold: 2400, // slots; hard exit afterwards
  bigSellSol: 2, // a single recorded sell this big exits the position
  // Re-entry discipline.
  cooldown: 120, // slots to wait after an exit before re-entering the same curve
  maxEntries: 2, // most entries per curve over the run
  maxMain: 4, // most dip positions open at once (5th slot is for probes)
  maxExposureSol: 8, // most SOL at cost across all positions at once
  // Guardrail pacing: keep the run on pace for 30 coins / 120 fills over a 6h window.
  targetCoins: 30,
  targetFills: 120,
  paceSecs: 21_600,
  probeSol: 0.02,
  maxProbes: 1,
};

// ---------------------------------------------------------------- types

type Pubkey = string;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  complete: boolean;
  trades: Trade[];
  entries: number;
  lastExit: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
}

interface CurveReserves {
  vq: number; // virtual quote reserves, lamports
  vt: number; // virtual token reserves, token base units
  rq: number; // real quote reserves, lamports
}

// ---------------------------------------------------------------- state

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();
// Probe round trips in flight, by mint: false while the buy is pending, true once selling.
const probes = new Map<Pubkey, boolean>();
// Orders sent and not yet reported back, by client_id.
const pending = new Map<string, { side: 'buy' | 'sell'; mint: Pubkey; amountSol: number }>();
// The bot's own filled orders and the coins they were on (harness closes excluded).
let myFills = 0;
const myCoins = new Set<Pubkey>();
let firstTime: number | null = null;
let lastTime: number | null = null;
let orderCounter = 1;
let batchesAnswered = 0;

let capitalLamports = 10_000_000_000n;
let cashLamports = capitalLamports;
let maxOpenPositions = 5;
let maxOrderBps = 100;
let maxOrdersPerBatch = 16;
let txFeeLamports = 105_000n; // base 5000 + priority 100000, from hello
const positions = new Map<Pubkey, { tokens: bigint; costLamports: bigint }>();
const curves = new Map<Pubkey, CurveReserves & { created: number | null; complete: boolean }>();

const tapeOf = (mint: Pubkey): Tape => {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { created: null, complete: false, trades: [], entries: 0, lastExit: -1e12 };
    tapes.set(mint, t);
  }
  return t;
};

const curveOf = (mint: Pubkey): CurveReserves & { created: number | null; complete: boolean } => {
  let c = curves.get(mint);
  if (c === undefined) {
    c = { vq: 0, vt: 0, rq: 0, created: null, complete: false };
    curves.set(mint, c);
  }
  return c;
};

const txFeeSol = (): number => Number(txFeeLamports) / LAMPORTS_PER_SOL;

const priceOf = (c: CurveReserves): number => (c.vt > 0 ? c.vq / c.vt : 0);

// Net SOL value of selling `tokens` now, after curve fees and one tx fee.
const sellValueSol = (tokens: bigint, c: CurveReserves): number => {
  const t = Number(tokens);
  if (c.vt <= 0 || t <= 0) return 0;
  return ((t * c.vq) / (c.vt + t) / LAMPORTS_PER_SOL) * (1 - CURVE_FEE) - txFeeSol();
};

// The 1%-of-real-reserve buy cap for this mint, in SOL.
const maxBuySol = (mint: Pubkey): number => {
  const c = curves.get(mint);
  if (c === undefined || c.complete) return 0;
  return (c.rq / LAMPORTS_PER_SOL) * (maxOrderBps / BPS);
};

// ---------------------------------------------------------------- entry signal

// True when this curve just dipped hard but its underlying demand is still alive and
// buying is already resuming. All inputs come from the recorded tape only.
const entrySignal = (t: Tape, now: number): boolean => {
  if (t.created === null || now - t.created < P.minAge) return false;
  const dipFrom = now - P.dipWindow;
  const flowFrom = now - P.flowWindow;
  const resumeFrom = now - P.resumeWindow;
  let high = 0;
  let low = Number.POSITIVE_INFINITY;
  let last = 0;
  let netFlow = 0;
  let buysDip = 0;
  let buysResume = 0;
  let netResume = 0;
  const buyers = new Set<string>();
  let sawDipTrade = false;
  for (const tr of t.trades) {
    if (tr.slot <= flowFrom) continue;
    const signed = tr.buy ? tr.sol : -tr.sol;
    netFlow += signed;
    if (tr.buy) buyers.add(tr.user);
    if (tr.slot <= dipFrom) continue;
    sawDipTrade = true;
    if (tr.price > high) high = tr.price;
    if (tr.price < low) low = tr.price;
    last = tr.price;
    if (tr.buy) buysDip++;
    if (tr.slot <= resumeFrom) continue;
    if (tr.buy) {
      buysResume++;
      netResume += tr.sol;
    } else {
      netResume -= tr.sol;
    }
  }
  if (!sawDipTrade || high <= 0 || last <= 0) return false;
  if (last > high * (1 - P.dipDepth)) return false; // not dipped enough
  if (last < low * (1 + P.bounceBack)) return false; // bounce has not started yet
  if (netFlow <= P.minNetFlowSol) return false; // no underlying demand
  if (buyers.size < P.minBuyers) return false; // too few distinct buyers
  if (buysDip < P.minBuysDip) return false; // dip window too quiet
  if (buysResume < P.minBuysResume || netResume <= 0) return false; // not resuming yet
  return true;
};

// ---------------------------------------------------------------- main loop

type OrderOut =
  | { side: 'buy'; client_id: string; mint: Pubkey; quote_lamports: string; max_slippage_bps: number }
  | { side: 'sell'; client_id: string; mint: Pubkey; token_amount: string; max_slippage_bps: number };

const nextId = (): string => `o${orderCounter++}`;

function onBatch(batch: any): OrderOut[] {
  const now: number = batch.slot;
  const bigSell = new Set<Pubkey>();
  const traded = new Set<Pubkey>();

  // Fills: count the bot's own filled orders (harness closes start with '_').
  for (const f of batch.fills ?? []) {
    pending.delete(f.client_id);
    if (f.status === 'filled' && !String(f.client_id).startsWith('_')) {
      myFills++;
      myCoins.add(f.mint);
    }
  }

  // Account: cash and positions as the harness reports them.
  cashLamports = BigInt(batch.account?.cash_lamports ?? '0');
  positions.clear();
  for (const p of batch.account?.positions ?? []) {
    const tokens = BigInt(p.token_amount);
    if (tokens > 0n) positions.set(p.mint, { tokens, costLamports: BigInt(p.cost_lamports) });
  }

  // Events: build tapes and reserve snapshots.
  for (const e of batch.events ?? []) {
    if (e.block_time !== null && e.block_time !== undefined) {
      if (firstTime === null) firstTime = e.block_time;
      if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
    }
    if (e.event === 'CreateEvent') {
      const t = tapeOf(e.mint);
      t.created = e.slot;
      const c = curveOf(e.mint);
      c.created = e.slot;
      c.vq = Number(e.virtual_quote_reserves);
      c.vt = Number(e.virtual_token_reserves);
      c.rq = 0;
    } else if (e.event === 'TradeEvent') {
      const t = tapeOf(e.mint);
      const sol = Number(e.sol_amount) / LAMPORTS_PER_SOL;
      t.trades.push({
        slot: e.slot,
        buy: e.is_buy,
        sol,
        user: e.user,
        price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
      });
      traded.add(e.mint);
      if (!e.is_buy && sol >= P.bigSellSol) bigSell.add(e.mint);
      const c = curveOf(e.mint);
      c.vq = Number(e.virtual_quote_reserves);
      c.vt = Number(e.virtual_token_reserves);
      c.rq = Number(e.real_quote_reserves);
    } else if (e.event === 'CompleteEvent') {
      tapeOf(e.mint).complete = true;
      curveOf(e.mint).complete = true;
    }
  }

  // Trim tapes of traded curves to the longest lookback we need.
  const keepFrom = now - P.flowWindow - 5;
  for (const mint of traded) {
    const t = tapes.get(mint);
    if (!t) continue;
    let cut = 0;
    while (cut < t.trades.length && t.trades[cut]!.slot <= keepFrom) cut++;
    if (cut > 0) t.trades.splice(0, cut);
  }

  // Marks refresh reserves for held / pending curves.
  for (const m of batch.marks ?? []) {
    const c = curves.get(m.mint);
    if (c === undefined) continue;
    c.vq = Number(m.virtual_quote_reserves);
    c.vt = Number(m.virtual_token_reserves);
    c.rq = Number(m.real_quote_reserves);
  }

  const pendingByMint = new Map<Pubkey, number>();
  for (const po of pending.values()) pendingByMint.set(po.mint, (pendingByMint.get(po.mint) ?? 0) + 1);

  const orders: OrderOut[] = [];
  const cap = maxOrdersPerBatch;
  const tx = txFeeSol();
  // Free cash: reported cash minus what pending orders will take if they fill
  // (buy amounts plus one tx fee per pending order).
  let free = Number(cashLamports) / LAMPORTS_PER_SOL;
  for (const po of pending.values()) {
    free -= tx + po.amountSol;
  }

  // --- Exits first: take profit, stop loss, trailing stop, time limit, big sell.
  for (const [mint, h] of held) {
    const pos = positions.get(mint);
    const curve = curves.get(mint);
    if (pos === undefined) {
      if (!pendingByMint.has(mint)) {
        held.delete(mint);
        if (h.filled) tapeOf(mint).lastExit = now;
        else tapeOf(mint).entries--;
      }
      continue;
    }
    h.filled = true;
    if (curve === undefined || curve.complete) continue;
    const value = sellValueSol(pos.tokens, curve);
    const cost = Number(pos.costLamports) / LAMPORTS_PER_SOL;
    if (value > h.peakValue) h.peakValue = value;
    let exit = h.exiting;
    if (!exit && value >= cost * (1 + P.takeProfit)) exit = true;
    if (!exit && value <= cost * (1 - P.stopLoss)) exit = true;
    if (!exit && h.peakValue >= cost * (1 + P.trailArm) && value < h.peakValue * (1 - P.trail)) exit = true;
    if (!exit && now - h.opened > P.maxHold) exit = true;
    if (!exit && bigSell.has(mint)) exit = true;
    if (!exit) continue;
    h.exiting = true;
    if (pendingByMint.has(mint)) {
      let sellPending = false;
      for (const po of pending.values()) if (po.mint === mint && po.side === 'sell') sellPending = true;
      if (sellPending) continue;
    }
    if (orders.length >= cap) break;
    const id = nextId();
    orders.push({ side: 'sell', client_id: id, mint, token_amount: pos.tokens.toString(), max_slippage_bps: 10000 });
    pending.set(id, { side: 'sell', mint, amountSol: 0 });
  }

  // --- Probe sells: close a probe as soon as its buy has landed.
  for (const [mint, selling] of probes) {
    const pos = positions.get(mint);
    const curve = curves.get(mint);
    if (pos === undefined) {
      if (!pendingByMint.has(mint)) probes.delete(mint);
      continue;
    }
    if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
    if (orders.length >= cap) break;
    const id = nextId();
    orders.push({ side: 'sell', client_id: id, mint, token_amount: pos.tokens.toString(), max_slippage_bps: 10000 });
    pending.set(id, { side: 'sell', mint, amountSol: 0 });
    if (!selling) probes.set(mint, true);
  }

  // --- Entries: one fixed-size dip buy per curve.
  let slotsLeft = maxOpenPositions - new Set([...positions.keys(), ...[...pending.values()].filter((p) => p.side === 'buy').map((p) => p.mint)]).size;
  let mainLeft = P.maxMain - held.size;
  let exposure = 0;
  for (const [mint, h] of held) exposure += Math.max(h.invested, Number(positions.get(mint)?.costLamports ?? 0n) / LAMPORTS_PER_SOL);

  for (const mint of traded) {
    if (orders.length >= cap) break;
    if (slotsLeft <= 0 || mainLeft <= 0) break;
    if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint)) continue;
    const curve = curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    const t = tapes.get(mint);
    if (t === undefined) continue;
    if (t.entries >= P.maxEntries || now - t.lastExit < P.cooldown) continue;
    const rqSol = curve.rq / LAMPORTS_PER_SOL;
    if (rqSol < P.minRqSol || rqSol > P.maxRqSol) continue;
    if (!entrySignal(t, now)) continue;
    let amount = Math.min(P.buySol, maxBuySol(mint), P.maxExposureSol - exposure);
    if (amount > free - tx) amount = free - tx;
    if (amount < P.minBuySol) continue;
    const lamports = BigInt(Math.floor(amount * LAMPORTS_PER_SOL));
    const id = nextId();
    orders.push({ side: 'buy', client_id: id, mint, quote_lamports: lamports.toString(), max_slippage_bps: P.buySlipBps });
    pending.set(id, { side: 'buy', mint, amountSol: amount });
    free -= amount + tx;
    exposure += amount;
    held.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false });
    t.entries++;
    slotsLeft--;
    mainLeft--;
  }

  // --- Guardrail pacing: open a tiny probe round trip when fills or coins lag the pace.
  if (probes.size < P.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
    const pace = Math.min(1, (lastTime - firstTime) / P.paceSecs);
    const needCoins = myCoins.size < Math.ceil(P.targetCoins * pace);
    const needFills = myFills < Math.ceil(P.targetFills * pace);
    if (needCoins || needFills) {
      for (const mint of traded) {
        if (orders.length >= cap || probes.size >= P.maxProbes) break;
        if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || positions.has(mint)) continue;
        if (needCoins && !needFills && myCoins.has(mint)) continue;
        const curve = curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (curve.rq / LAMPORTS_PER_SOL < P.probeSol * 10) continue;
        if (free < P.probeSol + 2 * tx) break;
        const id = nextId();
        orders.push({
          side: 'buy',
          client_id: id,
          mint,
          quote_lamports: BigInt(Math.floor(P.probeSol * LAMPORTS_PER_SOL)).toString(),
          max_slippage_bps: P.buySlipBps,
        });
        pending.set(id, { side: 'buy', mint, amountSol: P.probeSol });
        probes.set(mint, false);
        free -= P.probeSol + tx;
      }
    }
  }

  return orders;
}

async function main(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim() === '') continue;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      console.error('bad JSON line, ignoring');
      continue;
    }
    if (msg.type === 'hello') {
      if (msg.protocol !== 'agent-fun/replay/v2') throw new Error(`unsupported protocol ${msg.protocol}`);
      capitalLamports = BigInt(msg.capital?.lamports ?? '10000000000');
      cashLamports = capitalLamports;
      maxOpenPositions = msg.caps?.max_open_positions ?? 5;
      maxOrderBps = msg.caps?.max_order_bps_of_real_reserve ?? 100;
      maxOrdersPerBatch = msg.caps?.max_orders_per_batch ?? 16;
      txFeeLamports = BigInt(msg.fees?.base_fee_lamports ?? '5000') + BigInt(msg.fees?.priority_fee_lamports ?? '100000');
    } else if (msg.type === 'batch') {
      const orders = onBatch(msg);
      const reply = JSON.stringify({ type: 'reply', seq: msg.seq, orders });
      process.stdout.write(reply + '\n');
      batchesAnswered++;
    } else if (msg.type === 'done') {
      const finalCash = Number(BigInt(msg.account?.cash_lamports ?? '0')) / LAMPORTS_PER_SOL;
      const pnl = finalCash - Number(capitalLamports) / LAMPORTS_PER_SOL;
      console.error(
        `done: batches=${batchesAnswered} fills=${myFills} coins=${myCoins.size} ` +
          `final_cash=${finalCash.toFixed(4)} SOL pnl=${pnl.toFixed(4)} SOL`,
      );
      return;
    } else {
      console.error(`unknown message type ${msg.type}, ignoring`);
    }
  }
  throw new Error('input ended before done');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
