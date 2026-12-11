/**
 * Backtest engine v1 — survivorship-free by construction.
 *
 * A cohort contains every tracked pool created in a window, including pools
 * that later died. The engine simulates one rule over the whole cohort and
 * reports three accountings side by side:
 *   1. honestLastClose — unexitable positions valued at their last traded close
 *   2. honestTotalLoss — unexitable positions valued at zero
 *   3. biasedSurvivorsOnly — universe restricted to pools still alive at fetch
 *      time (what a naive backtest over today's pools would see)
 *
 * Costs are explicit: a per-side fee plus constant-product price impact from
 * a depth proxy. Historical reserve depth is not published by the API, so
 * depth is proxied by trailing traded volume (see CostModel.depthMultiple);
 * the proxy and its sensitivity are disclosed in every result. A position is
 * unexitable when no trade-bearing candle exists in the exit window, or when
 * the modeled exit impact exceeds CostModel.maxImpactPct.
 *
 * Deterministic: members are processed in pool-address order and every
 * output number is rounded to 6 decimals, so the same snapshot + rule
 * produces byte-identical JSON.
 */
import type { CohortMember } from "./cohort.js";
import type { Candle } from "../data/types.js";

export interface EntryRule {
  /** Enter at the close of the first trade-bearing candle on/after creation + entryDay days. */
  entryDay: number;
  /** Skip pools whose entry candle traded less than this (USD). 0 disables. */
  minEntryVolumeUsd: number;
  /**
   * Require mint authority revoked per current token info. Token info is a
   * current-state snapshot, so this filter carries a disclosed lookahead.
   */
  requireMintRevoked: boolean;
}

export interface ExitRule {
  /** Scheduled exit this many days after entry. */
  holdDays: number;
  /** Exit candle may be at most this many days before the scheduled exit. */
  exitWindowBeforeDays: number;
  /** Exit candle may be at most this many days after the scheduled exit. */
  exitWindowAfterDays: number;
  /** Exit at the first close at or below entry*(1-stopLossPct/100). Null disables. */
  stopLossPct: number | null;
  /** Exit at the first post-entry candle whose volume falls below this floor. Null disables. */
  volumeFloorUsd: number | null;
}

export interface CostModel {
  /** DEX fee per side, percent of trade value. */
  feePctPerSide: number;
  /**
   * Depth proxy: pool depth (USD) ≈ trailing 3-candle average daily volume ×
   * depthMultiple. Historical reserve is unpublished; sensitivity across
   * depthMultiple values is part of the validation report.
   */
  depthMultiple: number;
  /** Exit is impossible when modeled price impact exceeds this percent. */
  maxImpactPct: number;
}

export interface RuleConfig {
  entry: EntryRule;
  exit: ExitRule;
  positionUsd: number;
  costs: CostModel;
}

export const DEFAULT_RULE: RuleConfig = {
  entry: { entryDay: 1, minEntryVolumeUsd: 0, requireMintRevoked: false },
  exit: {
    holdDays: 30,
    exitWindowBeforeDays: 3,
    exitWindowAfterDays: 1,
    stopLossPct: null,
    volumeFloorUsd: null,
  },
  positionUsd: 100,
  costs: { feePctPerSide: 0.3, depthMultiple: 5, maxImpactPct: 50 },
};

export type ExitReason =
  | "scheduled"
  | "stop-loss"
  | "volume-floor"
  | "no-exit-candle"
  | "impact-too-high"
  | "no-entry-candle"
  | "filtered-entry-volume"
  | "filtered-mint-authority";

export interface TradeRecord {
  poolAddress: string;
  poolName: string;
  dexId: string;
  segment: string;
  entered: boolean;
  entryTimestamp: number | null;
  entryPriceUsd: number | null;
  entryDepthProxyUsd: number | null;
  entrySlippagePct: number | null;
  exitTimestamp: number | null;
  exitPriceUsd: number | null;
  exitDepthProxyUsd: number | null;
  exitSlippagePct: number | null;
  /** false = position could not be exited. Counted, never hidden. */
  exitable: boolean;
  exitReason: ExitReason;
  /** Net return % under honestLastClose accounting (unexitable at last close). */
  netReturnLastClosePct: number | null;
  /** Net return % under honestTotalLoss accounting (unexitable = -100). */
  netReturnTotalLossPct: number | null;
  lastCloseUsd: number | null;
  provenance: { cohortEndpoint: string; ohlcvEndpoint: string; fetchedAt: string };
}

export interface AccountingStats {
  n: number;
  meanPct: number | null;
  medianPct: number | null;
  winRate: number | null;
  unexitableShare: number | null;
}

export interface BacktestResult {
  rule: RuleConfig;
  cohortSize: number;
  entered: number;
  filteredOut: number;
  trades: TradeRecord[];
  honestLastClose: AccountingStats;
  honestTotalLoss: AccountingStats;
  biasedSurvivorsOnly: AccountingStats;
  /** Equal-weight portfolio curve (honestLastClose marks), day offset -> value multiple. */
  equityCurve: { dayOffset: number; value: number }[];
  maxDrawdownPct: number | null;
  assumptions: string[];
}

const DAY = 86_400;
const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;
/** Shared 6-decimal rounding so every engine surface rounds identically. */
export const round6 = r6;

/** Trade-bearing candles only: zero-volume rows (include_empty_intervals) are not exit evidence. */
export function traded(candles: Candle[]): Candle[] {
  return candles.filter((c) => c.volumeUsd > 0 && c.close > 0);
}

/** Depth proxy at candle index i: trailing 3 traded-candle average volume × multiple. */
export function depthProxy(candles: Candle[], i: number, multiple: number): number {
  const from = Math.max(0, i - 2);
  const window = candles.slice(from, i + 1);
  if (!window.length) return 0;
  const avg = window.reduce((s, c) => s + c.volumeUsd, 0) / window.length;
  return avg * multiple;
}

/** Constant-product buy multiplier: spending V quote into quote reserve Rq pays P*(1+V/Rq). */
export function buyMultiplier(tradeUsd: number, depthUsd: number): number | null {
  const rq = depthUsd / 2;
  if (rq <= 0) return null;
  return 1 + tradeUsd / rq;
}

/** Constant-product sell multiplier: selling value V into quote reserve Rq receives P*Rq/(Rq+V). */
export function sellMultiplier(tradeUsd: number, depthUsd: number): number | null {
  const rq = depthUsd / 2;
  if (rq <= 0) return null;
  return rq / (rq + tradeUsd);
}

function stats(returns: number[], unexitable: number): AccountingStats {
  if (!returns.length) {
    return { n: 0, meanPct: null, medianPct: null, winRate: null, unexitableShare: null };
  }
  const sorted = [...returns].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    n: returns.length,
    meanPct: r6(returns.reduce((s, x) => s + x, 0) / returns.length),
    medianPct: r6(median),
    winRate: r6(returns.filter((x) => x > 0).length / returns.length),
    unexitableShare: r6(unexitable / returns.length),
  };
}

export function runBacktest(members: CohortMember[], rule: RuleConfig): BacktestResult {
  const sorted = [...members].sort((a, b) => a.pool.address.localeCompare(b.pool.address));
  const trades: TradeRecord[] = [];
  const marks: { entryT: number; closes: { t: number; v: number }[] }[] = [];
  let entered = 0;
  let filteredOut = 0;

  for (const m of sorted) {
    const prov = {
      cohortEndpoint: m.pool.provenance.endpoint,
      ohlcvEndpoint: m.daily?.provenance.endpoint ?? `/onchain/networks/solana/pools/${m.pool.address}/ohlcv/day`,
      fetchedAt: m.pool.provenance.fetchedAt,
    };
    const base: TradeRecord = {
      poolAddress: m.pool.address,
      poolName: m.pool.name,
      dexId: m.pool.dexId,
      segment: m.segment ?? "other",
      entered: false,
      entryTimestamp: null,
      entryPriceUsd: null,
      entryDepthProxyUsd: null,
      entrySlippagePct: null,
      exitTimestamp: null,
      exitPriceUsd: null,
      exitDepthProxyUsd: null,
      exitSlippagePct: null,
      exitable: false,
      exitReason: "no-entry-candle",
      netReturnLastClosePct: null,
      netReturnTotalLossPct: null,
      lastCloseUsd: null,
      provenance: prov,
    };
    const candles = m.daily ? traded(m.daily.candles) : [];
    if (!candles.length) { trades.push(base); continue; }
    base.lastCloseUsd = r6(candles[candles.length - 1].close);

    const created = m.pool.poolCreatedAt
      ? Math.floor(Date.parse(m.pool.poolCreatedAt) / 1000)
      : candles[0].timestamp;
    const entryIdx = candles.findIndex((c) => c.timestamp >= created + rule.entry.entryDay * DAY);
    if (entryIdx < 0) { trades.push(base); continue; }
    const entryCandle = candles[entryIdx];

    if (rule.entry.minEntryVolumeUsd > 0 && entryCandle.volumeUsd < rule.entry.minEntryVolumeUsd) {
      base.exitReason = "filtered-entry-volume";
      filteredOut++;
      trades.push(base);
      continue;
    }
    if (rule.entry.requireMintRevoked && m.tokenInfo?.mintAuthorityActive !== false) {
      base.exitReason = "filtered-mint-authority";
      filteredOut++;
      trades.push(base);
      continue;
    }

    const entryDepth = depthProxy(candles, entryIdx, rule.costs.depthMultiple);
    const buyMult = buyMultiplier(rule.positionUsd, entryDepth);
    if (buyMult === null) { trades.push(base); continue; } // no depth evidence at entry: cannot enter honestly

    entered++;
    base.entered = true;
    base.entryTimestamp = entryCandle.timestamp;
    base.entryPriceUsd = r6(entryCandle.close);
    base.entryDepthProxyUsd = r6(entryDepth);
    base.entrySlippagePct = r6((buyMult - 1) * 100);
    const fee = rule.costs.feePctPerSide / 100;
    const tokens = (rule.positionUsd * (1 - fee)) / (entryCandle.close * buyMult);

    // Exit scan.
    const target = entryCandle.timestamp + rule.exit.holdDays * DAY;
    let exitIdx = -1;
    let reason: ExitReason = "no-exit-candle";
    for (let i = entryIdx + 1; i < candles.length; i++) {
      const c = candles[i];
      if (c.timestamp > target + rule.exit.exitWindowAfterDays * DAY) break;
      if (rule.exit.stopLossPct !== null && c.close <= entryCandle.close * (1 - rule.exit.stopLossPct / 100)) {
        exitIdx = i; reason = "stop-loss"; break;
      }
      if (rule.exit.volumeFloorUsd !== null && c.volumeUsd < rule.exit.volumeFloorUsd) {
        exitIdx = i; reason = "volume-floor"; break;
      }
    }
    if (exitIdx < 0) {
      // Scheduled: last traded candle inside [target-before, target+after].
      for (let i = candles.length - 1; i > entryIdx; i--) {
        const c = candles[i];
        if (c.timestamp > target + rule.exit.exitWindowAfterDays * DAY) continue;
        if (c.timestamp < target - rule.exit.exitWindowBeforeDays * DAY) break;
        exitIdx = i; reason = "scheduled"; break;
      }
    }

    const lastClose = candles[candles.length - 1].close;
    base.netReturnLastClosePct = r6(((tokens * lastClose) / rule.positionUsd - 1) * 100);

    if (exitIdx >= 0) {
      const exitCandle = candles[exitIdx];
      const exitDepth = depthProxy(candles, exitIdx, rule.costs.depthMultiple);
      const positionValue = tokens * exitCandle.close;
      const sellMult = sellMultiplier(positionValue, exitDepth);
      base.exitDepthProxyUsd = r6(exitDepth);
      if (sellMult === null || (1 - sellMult) * 100 > rule.costs.maxImpactPct) {
        reason = "impact-too-high";
      } else {
        base.exitable = true;
        base.exitTimestamp = exitCandle.timestamp;
        base.exitPriceUsd = r6(exitCandle.close);
        base.exitSlippagePct = r6((1 - sellMult) * 100);
        const proceeds = positionValue * sellMult * (1 - fee);
        base.netReturnLastClosePct = r6((proceeds / rule.positionUsd - 1) * 100);
      }
    }
    base.exitReason = reason;
    base.netReturnTotalLossPct = base.exitable ? base.netReturnLastClosePct : -100;

    // Equity marks: position value at each traded candle from entry onward,
    // valued at close with entry costs sunk (honestLastClose marks).
    marks.push({
      entryT: entryCandle.timestamp,
      closes: candles.slice(entryIdx).map((c) => ({
        t: c.timestamp,
        v: (tokens * c.close) / rule.positionUsd,
      })),
    });
    trades.push(base);
  }

  const enteredTrades = trades.filter((t) => t.entered);
  const unexitable = enteredTrades.filter((t) => !t.exitable).length;
  const honestLC = stats(enteredTrades.map((t) => t.netReturnLastClosePct ?? -100), unexitable);
  const honestTL = stats(enteredTrades.map((t) => t.netReturnTotalLossPct ?? -100), unexitable);

  const aliveNow = new Set(
    sorted
      .filter((m) => (m.pool.reserveUsd ?? 0) >= 1000 && (m.pool.trades24h ?? 0) > 0)
      .map((m) => m.pool.address),
  );
  const biasedTrades = enteredTrades.filter((t) => aliveNow.has(t.poolAddress));
  const biased = stats(
    biasedTrades.map((t) => t.netReturnLastClosePct ?? -100),
    biasedTrades.filter((t) => !t.exitable).length,
  );

  // Equal-weight equity curve by day offset from each position's entry.
  const horizon = rule.exit.holdDays + rule.exit.exitWindowAfterDays + 1;
  const curve: { dayOffset: number; value: number }[] = [];
  for (let d = 0; d <= horizon; d++) {
    if (!marks.length) break;
    let sum = 0;
    for (const mk of marks) {
      const at = mk.entryT + d * DAY;
      let v = mk.closes[0].v;
      for (const c of mk.closes) { if (c.t <= at) v = c.v; else break; }
      sum += v;
    }
    curve.push({ dayOffset: d, value: r6(sum / marks.length) });
  }
  let maxDD: number | null = null;
  if (curve.length) {
    let peak = curve[0].value;
    maxDD = 0;
    for (const p of curve) {
      peak = Math.max(peak, p.value);
      if (peak > 0) maxDD = Math.max(maxDD, ((peak - p.value) / peak) * 100);
    }
    maxDD = r6(maxDD);
  }

  return {
    rule,
    cohortSize: sorted.length,
    entered,
    filteredOut,
    trades,
    honestLastClose: honestLC,
    honestTotalLoss: honestTL,
    biasedSurvivorsOnly: biased,
    equityCurve: curve,
    maxDrawdownPct: maxDD,
    assumptions: [
      `Entry: close of first trade-bearing candle on/after creation+${rule.entry.entryDay}d.`,
      `Exit: scheduled at entry+${rule.exit.holdDays}d, candle window [-${rule.exit.exitWindowBeforeDays}d, +${rule.exit.exitWindowAfterDays}d]${rule.exit.stopLossPct !== null ? `, stop-loss ${rule.exit.stopLossPct}%` : ""}${rule.exit.volumeFloorUsd !== null ? `, volume floor $${rule.exit.volumeFloorUsd}` : ""}.`,
      `Costs: ${rule.costs.feePctPerSide}% fee per side + constant-product impact from depth proxy (trailing 3-candle avg volume x ${rule.costs.depthMultiple}); exit impossible above ${rule.costs.maxImpactPct}% impact or with no trade-bearing candle in the exit window.`,
      "Historical reserve depth is not published by the API; the volume-based depth proxy is an approximation. Sensitivity to depthMultiple is reported in validation.",
      "Unexitable positions: honestLastClose values them at the last traded close (entry costs sunk, no exit proceeds); honestTotalLoss values them at zero.",
      "Biased universe: pools with reserve >= $1,000 and >=1 trade in the 24h before snapshot fetch — the universe a backtest over today's pools would see.",
      "Cohort = CoinGecko-tracked pools created in the window. Pools that never traded may never enter tracking (residual tracking-layer bias, disclosed).",
    ],
  };
}
