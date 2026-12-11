import { test } from "node:test";
import assert from "node:assert/strict";
import { runBacktest, DEFAULT_RULE, type RuleConfig } from "../src/engine/backtest.js";
import type { CohortMember } from "../src/engine/cohort.js";
import type { PoolSummary } from "../src/data/types.js";

const CREATED = 1_700_000_000;
const DAY = 86_400;

function member(
  address: string,
  days: { d: number; close: number; vol: number }[],
  opts: { reserve?: number; trades24h?: number; mintActive?: boolean | null } = {},
): CohortMember {
  const pool: PoolSummary = {
    address,
    name: `${address} / SOL`,
    baseTokenAddress: "B",
    quoteTokenAddress: "Q",
    dexId: "raydium",
    poolCreatedAt: new Date(CREATED * 1000).toISOString(),
    priceUsd: 1,
      quotePriceUsd: null,
    reserveUsd: opts.reserve ?? 0,
    volume24hUsd: 0,
    fdvUsd: null,
    marketCapUsd: null,
    trades24h: opts.trades24h ?? 0,
    provenance: { endpoint: "/onchain/pools/megafilter", fetchedAt: "2026-12-07T00:00:00Z", source: "snapshot" },
  };
  return {
    pool,
    daily: {
      poolAddress: address,
      timeframe: "day",
      candles: days.map(({ d, close, vol }) => ({
        timestamp: CREATED + d * DAY,
        open: close, high: close, low: close, close,
        volumeUsd: vol,
      })),
      provenance: { endpoint: `/onchain/networks/solana/pools/${address}/ohlcv/day`, fetchedAt: "2026-12-07T00:00:00Z", source: "snapshot" },
    },
    tokenInfo: {
      address: "B",
      symbol: "T",
      mintAuthorityActive: opts.mintActive ?? false,
      freezeAuthorityActive: false,
      gtScore: 50,
      holdersCount: 100,
      top10Pct: 50,
      isHoneypot: false,
      launchpad: null,
      provenance: pool.provenance,
    },
    segment: "other",
  };
}

const rule = (patch: Partial<RuleConfig> = {}): RuleConfig => ({
  ...DEFAULT_RULE,
  entry: { ...DEFAULT_RULE.entry },
  exit: { ...DEFAULT_RULE.exit },
  costs: { ...DEFAULT_RULE.costs },
  ...patch,
});

const aliveSeries = Array.from({ length: 35 }, (_, d) => ({ d, close: 1 + d * 0.01, vol: 10_000 }));

test("empty cohort yields null stats, never fabricated numbers", () => {
  const r = runBacktest([], rule());
  assert.equal(r.cohortSize, 0);
  assert.equal(r.entered, 0);
  assert.equal(r.honestLastClose.n, 0);
  assert.equal(r.honestLastClose.medianPct, null);
  assert.equal(r.equityCurve.length, 0);
  assert.equal(r.maxDrawdownPct, null);
});

test("pool with no candle in the exit window is unexitable", () => {
  const dead = member("DEAD", [
    { d: 0, close: 1, vol: 5_000 },
    { d: 1, close: 0.9, vol: 5_000 },
    { d: 2, close: 0.8, vol: 5_000 },
  ]);
  const r = runBacktest([dead], rule());
  const t = r.trades[0];
  assert.equal(t.entered, true);
  assert.equal(t.exitable, false);
  assert.equal(t.exitReason, "no-exit-candle");
  assert.equal(t.netReturnTotalLossPct, -100);
  assert.ok(t.netReturnLastClosePct !== null && t.netReturnLastClosePct < 0);
  assert.equal(r.honestLastClose.unexitableShare, 1);
});

test("zero-volume candles (include_empty_intervals rows) are not exit evidence", () => {
  const days = [
    { d: 0, close: 1, vol: 5_000 },
    { d: 1, close: 1, vol: 5_000 },
    { d: 2, close: 1, vol: 5_000 },
    // Empty-interval rows around the day-31 exit target: price present, no trades.
    { d: 30, close: 1, vol: 0 },
    { d: 31, close: 1, vol: 0 },
    { d: 32, close: 1, vol: 0 },
  ];
  const r = runBacktest([member("EMPTYIV", days)], rule());
  assert.equal(r.trades[0].exitable, false);
  assert.equal(r.trades[0].exitReason, "no-exit-candle");
});

test("position larger than pool depth cannot exit (impact ceiling)", () => {
  const thin = member("THIN", aliveSeries.map((c) => ({ ...c, vol: 10 })));
  const r = runBacktest([thin], rule({ positionUsd: 10_000 }));
  assert.equal(r.trades[0].exitable, false);
  assert.equal(r.trades[0].exitReason, "impact-too-high");
});

test("liquid pool exits on schedule with explicit slippage", () => {
  const r = runBacktest([member("ALIVE", aliveSeries)], rule());
  const t = r.trades[0];
  assert.equal(t.exitable, true);
  assert.equal(t.exitReason, "scheduled");
  assert.ok((t.exitSlippagePct ?? 0) > 0);
  assert.ok((t.entrySlippagePct ?? 0) > 0);
  assert.ok((t.netReturnLastClosePct ?? 0) > 0);
});

test("stop-loss exits early at the first breaching close", () => {
  const days = aliveSeries.map((c) => (c.d === 5 ? { ...c, close: 0.4 } : c));
  const r = runBacktest([member("STOP", days)], rule({ exit: { ...DEFAULT_RULE.exit, stopLossPct: 50 } }));
  assert.equal(r.trades[0].exitReason, "stop-loss");
  assert.equal(r.trades[0].exitTimestamp, CREATED + 5 * DAY);
});

test("biased universe excludes pools dead at fetch time", () => {
  const alive = member("ALIVE", aliveSeries, { reserve: 50_000, trades24h: 10 });
  const dead = member("DEAD", [
    { d: 0, close: 1, vol: 5_000 },
    { d: 1, close: 0.5, vol: 5_000 },
  ], { reserve: 0, trades24h: 0 });
  const r = runBacktest([alive, dead], rule());
  assert.equal(r.honestLastClose.n, 2);
  assert.equal(r.biasedSurvivorsOnly.n, 1);
  assert.equal(r.honestTotalLoss.unexitableShare, 0.5);
});

test("mint-authority filter excludes active-mint tokens when required", () => {
  const risky = member("RISKY", aliveSeries, { mintActive: true });
  const r = runBacktest([risky], rule({ entry: { ...DEFAULT_RULE.entry, requireMintRevoked: true } }));
  assert.equal(r.entered, 0);
  assert.equal(r.filteredOut, 1);
  assert.equal(r.trades[0].exitReason, "filtered-mint-authority");
});

test("same snapshot + rule is byte-identical across runs", () => {
  const members = [member("A", aliveSeries), member("B", [{ d: 0, close: 1, vol: 100 }, { d: 1, close: 2, vol: 100 }])];
  const a = JSON.stringify(runBacktest(members, rule()));
  const b = JSON.stringify(runBacktest([...members].reverse(), rule()));
  assert.equal(a, b);
});

test("exit candle at the +1d window edge counts; at +2d it does not", () => {
  // Entry day 1, hold 30 -> target day 31, window [28, 32].
  const edge = member("EDGE", [
    { d: 0, close: 1, vol: 10_000 },
    { d: 1, close: 1, vol: 10_000 },
    { d: 32, close: 1.1, vol: 10_000 },
  ]);
  const rEdge = runBacktest([edge], rule());
  assert.equal(rEdge.trades[0].exitable, true);
  assert.equal(rEdge.trades[0].exitTimestamp, CREATED + 32 * DAY);

  const late = member("LATE", [
    { d: 0, close: 1, vol: 10_000 },
    { d: 1, close: 1, vol: 10_000 },
    { d: 33, close: 1.1, vol: 10_000 },
  ]);
  const rLate = runBacktest([late], rule());
  assert.equal(rLate.trades[0].exitable, false);
  assert.equal(rLate.trades[0].exitReason, "no-exit-candle");
});

test("zero-volume candle on entry day is skipped for the next traded candle", () => {
  const m = member("ZENTRY", [
    { d: 0, close: 1, vol: 5_000 },
    { d: 1, close: 9, vol: 0 },
    { d: 2, close: 2, vol: 5_000 },
    { d: 32, close: 2, vol: 5_000 },
  ]);
  const r = runBacktest([m], rule());
  assert.equal(r.trades[0].entered, true);
  assert.equal(r.trades[0].entryTimestamp, CREATED + 2 * DAY);
  assert.equal(r.trades[0].entryPriceUsd, 2);
});

test("pool with only a day-0 candle is counted not-entered, never dropped", () => {
  const m = member("STILLBORN", [{ d: 0, close: 1, vol: 5_000 }]);
  const r = runBacktest([m], rule());
  assert.equal(r.cohortSize, 1);
  assert.equal(r.entered, 0);
  assert.equal(r.trades[0].exitReason, "no-entry-candle");
  assert.equal(r.honestLastClose.n, 0);
});

test("volume-floor exit fires at the first thin post-entry candle", () => {
  const days = aliveSeries.map((c) => (c.d === 7 ? { ...c, vol: 50 } : c));
  const r = runBacktest([member("VFLOOR", days)], rule({ exit: { ...DEFAULT_RULE.exit, volumeFloorUsd: 100 } }));
  assert.equal(r.trades[0].exitReason, "volume-floor");
  assert.equal(r.trades[0].exitTimestamp, CREATED + 7 * DAY);
});

test("non-positive close rows are not trade evidence", () => {
  const m = member("ZEROCLOSE", [
    { d: 0, close: 1, vol: 5_000 },
    { d: 1, close: 0, vol: 5_000 },
    { d: 2, close: 1, vol: 5_000 },
  ]);
  const r = runBacktest([m], rule());
  assert.equal(r.trades[0].entryTimestamp, CREATED + 2 * DAY);
});

test("every entered trade carries endpoint provenance", () => {
  const r = runBacktest([member("ALIVE", aliveSeries)], rule());
  assert.match(r.trades[0].provenance.ohlcvEndpoint, /ohlcv\/day/);
  assert.equal(r.trades[0].provenance.cohortEndpoint, "/onchain/pools/megafilter");
});
