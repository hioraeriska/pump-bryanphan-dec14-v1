// Ignition Ladder — Pump.fun 6H Paper Sprint (Dec 14)
// Probe newborn coins showing violent early net inflow with a tiny ticket,
// then ladder ONLY into proven winners (price already above average cost),
// sized to the per-reply reserve cap. Everything else is exited mechanically.
// Deterministic pure function of the batch stream: no clock, no randomness,
// no network, no environment reads.
import { runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const PROBE_LAMPORTS = 30_000_000n; // 0.03 SOL ignition ticket
const PACER_LAMPORTS = 20_000_000n; // 0.02 SOL guardrail filler
const PACER_TARGET_DISTINCT = 26; // guardrail is 20 coins; keep headroom
const PER_MINT_CAP_SOL = 9; // max SOL committed to one mint
const ADD_GAP_SLOTS = 4; // minimum slots between ladder adds
const ADD_MIN_RATIO = 1.2; // add only when price >= 1.2x average cost
const ADD_MAX_RATIO = 8; // never chase past 8x average cost
const DOOR_REAL_SOL = 70; // near graduation: sell everything
const STOP_RATIO = 0.6; // hard stop below 0.6x average cost
const TRAIL_ARM_RATIO = 1.7; // trailing exit arms at 1.7x
const TRAIL_KEEP = 0.55; // exit when price falls to 55% of peak ratio
const STALE_SLOTS = 5000; // no trade on a held mint for this long: exit
const FLOW_WINDOW_SLOTS = 200;
const BUY_SLIPPAGE_BPS = 200;
const SELL_SLIPPAGE_BPS = 300;
const MAX_ORDERS_PER_BATCH = 10;

interface FlowTick {
  slot: number;
  signedSol: number;
  buySol: number;
  totalSol: number;
}

interface MintMemory {
  ticks: FlowTick[];
  lastTradeSlot: number;
  lastBuySlot: number;
  peakRatio: number;
  spentSol: number;
  exited: boolean;
}

const memory = new Map<string, MintMemory>();
const boughtMints = new Set<string>();

function mem(mint: string): MintMemory {
  let m = memory.get(mint);
  if (!m) {
    m = { ticks: [], lastTradeSlot: -1, lastBuySlot: -1000000, peakRatio: 0, spentSol: 0, exited: false };
    memory.set(mint, m);
  }
  return m;
}

function flow(m: MintMemory, nowSlot: number): { net: number; buyShare: number } {
  let net = 0;
  let buy = 0;
  let total = 0;
  for (const t of m.ticks) {
    if (nowSlot - t.slot > FLOW_WINDOW_SLOTS) continue;
    net += t.signedSol;
    buy += t.buySol;
    total += t.totalSol;
  }
  return { net, buyShare: total > 0 ? buy / total : 0 };
}

function priceRatio(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  const pos = state.positions.get(mint);
  if (!curve || !pos || pos.token_amount === 0n || pos.cost_lamports === 0n) return 0;
  if (curve.virtual_token_reserves === 0n) return 0;
  const spot = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
  const avgCost = Number(pos.cost_lamports) / Number(pos.token_amount);
  if (!(spot > 0) || !(avgCost > 0)) return 0;
  return spot / avgCost;
}

function realSol(state: BotState, mint: string): number {
  const curve = state.curves.get(mint);
  if (!curve) return 0;
  return Number(curve.real_quote_reserves) / 1e9;
}

function hasPending(state: BotState, mint: string): boolean {
  for (const p of state.pending.values()) {
    if (p.order.mint === mint) return true;
  }
  return false;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  // Ingest this batch's trades into the rolling flow windows first, so a
  // coin igniting inside this very batch can be probed in the same reply.
  for (const e of batch.events) {
    if (e.event !== 'TradeEvent') continue;
    const m = mem(e.mint);
    const sol = Number(BigInt(e.sol_amount)) / 1e9;
    m.ticks.push({
      slot: e.slot,
      signedSol: e.is_buy ? sol : -sol,
      buySol: e.is_buy ? sol : 0,
      totalSol: sol,
    });
    if (m.ticks.length > 400) m.ticks.splice(0, m.ticks.length - 400);
    m.lastTradeSlot = e.slot;
  }
  // Bookkeep fills: spent per mint drives the ladder cap.
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    const m = mem(f.mint);
    if (f.side === 'buy') {
      m.spentSol += Number(BigInt(f.quote_lamports)) / 1e9;
      boughtMints.add(f.mint);
    }
  }

  const orders: OrderInput[] = [];
  const freeCash = state.freeCashLamports();

  // ---- Exits first: door, stop, trail, flow reversal, stale. ----
  for (const [mint, pos] of state.positions) {
    if (orders.length >= MAX_ORDERS_PER_BATCH) break;
    if (hasPending(state, mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const m = mem(mint);
    const ratio = priceRatio(state, mint);
    if (ratio > m.peakRatio) m.peakRatio = ratio;
    const f = flow(m, slot);
    const door = realSol(state, mint) >= DOOR_REAL_SOL;
    const stop = ratio > 0 && ratio < STOP_RATIO;
    const trail = m.peakRatio >= TRAIL_ARM_RATIO && ratio > 0 && ratio < m.peakRatio * TRAIL_KEEP;
    const reversal = f.net < -2 && f.buyShare < 0.4 && ratio > 0 && ratio < 1;
    const stale = m.lastTradeSlot >= 0 && slot - m.lastTradeSlot > STALE_SLOTS;
    if (door || stop || trail || reversal || stale) {
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
      m.exited = true;
    }
  }

  // ---- Ladder adds into proven winners only. ----
  for (const [mint] of state.positions) {
    if (orders.length >= MAX_ORDERS_PER_BATCH) break;
    if (hasPending(state, mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    const m = mem(mint);
    if (m.exited) continue;
    if (slot - m.lastBuySlot < ADD_GAP_SLOTS) continue;
    const ratio = priceRatio(state, mint);
    if (ratio < ADD_MIN_RATIO || ratio > ADD_MAX_RATIO) continue;
    if (realSol(state, mint) < 5) continue;
    if (flow(m, slot).net < 0) continue;
    const capRoom = BigInt(Math.floor(Math.max(0, PER_MINT_CAP_SOL - m.spentSol) * 1e9));
    if (capRoom <= 0n) continue;
    const reserveCap = (state.maxBuyLamports(mint) * 95n) / 100n;
    const cashCap = (freeCash * 90n) / 100n;
    let size = reserveCap;
    if (capRoom < size) size = capRoom;
    if (cashCap < size) size = cashCap;
    if (size < 10_000_000n) continue; // below 0.01 SOL it is not worth the fees
    orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: BUY_SLIPPAGE_BPS });
    m.lastBuySlot = slot;
  }

  // ---- Ignition probes + guardrail pacers on coins traded this batch. ----
  const seenThisBatch = new Set<string>();
  for (const e of batch.events) {
    if (orders.length >= MAX_ORDERS_PER_BATCH) break;
    if (e.event !== 'TradeEvent') continue;
    const mint = e.mint;
    if (seenThisBatch.has(mint)) continue;
    seenThisBatch.add(mint);
    if (state.positions.has(mint) || hasPending(state, mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete || curve.created_slot === null) continue;
    const m = mem(mint);
    if (m.exited) continue;
    const age = slot - curve.created_slot;
    const real = realSol(state, mint);
    const f = flow(m, slot);

    const ignition =
      age <= 3 && real >= 5 && real <= 15 && f.net >= 12 && f.buyShare >= 0.85;
    if (ignition && freeCash > PROBE_LAMPORTS * 2n) {
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: PROBE_LAMPORTS,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      m.lastBuySlot = slot;
      boughtMints.add(mint);
      continue;
    }
    const pacer =
      boughtMints.size < PACER_TARGET_DISTINCT &&
      age <= 60 &&
      real >= 1 &&
      real <= 30 &&
      f.net >= 1.5 &&
      f.buyShare >= 0.7;
    if (pacer && freeCash > PACER_LAMPORTS * 4n) {
      orders.push({
        side: 'buy',
        mint,
        quote_lamports: PACER_LAMPORTS,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      m.lastBuySlot = slot;
      boughtMints.add(mint);
    }
  }

  void SOL;
  return orders;
}

await runBot({ onBatch });
