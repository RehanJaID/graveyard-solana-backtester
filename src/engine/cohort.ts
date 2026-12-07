/**
 * Cohort assembly + survival statistics.
 * A cohort = every pool created in a date window, INCLUDING pools that
 * later died. Survival at day N = the pool still shows trades/liquidity
 * evidence at day N (see spike report for the exact, disclosed definition).
 */
import type { OhlcvSeries, PoolSummary, TokenRiskInfo } from "../data/types.js";

export type PoolSegment = "launchpad" | "major" | "other";

export interface CohortMember {
  pool: PoolSummary;
  /** Day candles from pool creation (may be empty for stillborn pools). */
  daily: OhlcvSeries | null;
  /** Current-state token risk info (snapshot fetch time). Null when unavailable. */
  tokenInfo?: TokenRiskInfo | null;
  /**
   * launchpad = token born on a launchpad (launchpad_details or launchpad DEX);
   * major = established/bridged token (curated symbol set or CoinGecko-listed
   * with large holder base); other = everything else. Heuristic, disclosed.
   */
  segment?: PoolSegment;
}

export interface SurvivalStats {
  cohortSize: number;
  /** Members with at least one trade-bearing candle on/after day 7. */
  aliveDay7: number | null;
  aliveDay30: number | null;
  /** Members whose last candle is their first day (died immediately). */
  diedDay0: number;
  /** Members with no candles at all in the fetched series. */
  noCandles: number;
  definition: string;
}

const DAY = 86_400;

/** A candle counts as "trading evidence" when its USD volume is > 0. */
export function isAliveAtDay(member: CohortMember, day: number): boolean | null {
  if (!member.daily || member.daily.candles.length === 0) return null;
  const created = member.pool.poolCreatedAt
    ? Math.floor(Date.parse(member.pool.poolCreatedAt) / 1000)
    : member.daily.candles[0].timestamp;
  const target = created + day * DAY;
  const last = member.daily.candles[member.daily.candles.length - 1];
  if (last.timestamp < target - DAY) return false; // series ended before day N
  return member.daily.candles.some(
    (c) => c.timestamp >= target - DAY && c.volumeUsd > 0,
  );
}

export function survivalStats(members: CohortMember[], nowUnix: number): SurvivalStats {
  let alive7 = 0, alive30 = 0, died0 = 0, noCandles = 0;
  let eligible7 = 0, eligible30 = 0;
  for (const m of members) {
    if (!m.daily || m.daily.candles.length === 0) { noCandles++; continue; }
    const first = m.daily.candles[0].timestamp;
    const last = m.daily.candles[m.daily.candles.length - 1].timestamp;
    if (last - first < DAY) died0++;
    if (nowUnix - first >= 7 * DAY) { eligible7++; if (isAliveAtDay(m, 7)) alive7++; }
    if (nowUnix - first >= 30 * DAY) { eligible30++; if (isAliveAtDay(m, 30)) alive30++; }
  }
  return {
    cohortSize: members.length,
    aliveDay7: eligible7 ? alive7 / eligible7 : null,
    aliveDay30: eligible30 ? alive30 / eligible30 : null,
    diedDay0: died0,
    noCandles,
    definition:
      "Alive at day N = a daily candle with volume > 0 exists at/after creation+N days (1-day tolerance). Spike-grade; refined with reserve data once the Analyst key lands.",
  };
}
