import { test } from "node:test";
import assert from "node:assert/strict";
import { isAliveAtDay, survivalStats, type CohortMember } from "../src/engine/cohort.js";
import type { PoolSummary } from "../src/data/types.js";

function member(candleDays: number[], volumes: number[]): CohortMember {
  const created = 1_700_000_000;
  const pool: PoolSummary = {
    address: "TEST",
    name: "TEST / SOL",
    baseTokenAddress: "B",
    quoteTokenAddress: "Q",
    dexId: "raydium",
    poolCreatedAt: new Date(created * 1000).toISOString(),
    priceUsd: 1,
      quotePriceUsd: null,
    reserveUsd: 1000,
    volume24hUsd: 100,
    fdvUsd: null,
    marketCapUsd: null,
    trades24h: 1,
    provenance: { endpoint: "test", fetchedAt: "2026-12-07T00:00:00Z", source: "snapshot" },
  };
  return {
    pool,
    daily: {
      poolAddress: "TEST",
      timeframe: "day",
      candles: candleDays.map((d, i) => ({
        timestamp: created + d * 86_400,
        open: 1, high: 1, low: 1, close: 1,
        volumeUsd: volumes[i] ?? 0,
      })),
      provenance: pool.provenance,
    },
  };
}

test("pool with trades on day 30 is alive at day 30", () => {
  assert.equal(isAliveAtDay(member([0, 30], [10, 5]), 30), true);
});

test("pool whose series ends on day 0 is dead by day 7", () => {
  assert.equal(isAliveAtDay(member([0], [10]), 7), false);
});

test("empty series yields null, never a fabricated verdict", () => {
  const m = member([], []);
  m.daily = { poolAddress: "TEST", timeframe: "day", candles: [], provenance: m.pool.provenance };
  assert.equal(isAliveAtDay(m, 7), null);
});

test("survival stats count stillborn pools separately", () => {
  const now = 1_700_000_000 + 40 * 86_400;
  const stats = survivalStats([member([0, 30], [10, 5]), member([0], [10])], now);
  assert.equal(stats.cohortSize, 2);
  assert.equal(stats.aliveDay30, 0.5);
  assert.equal(stats.diedDay0, 1);
});
