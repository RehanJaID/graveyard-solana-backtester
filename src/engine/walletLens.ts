/**
 * Wallet lens (narrow version) — "can this wallet actually exit?"
 *
 * Scores every token a wallet holds with the SAME validated cost model as
 * the backtest engine: constant-product sell impact from the trailing-
 * volume depth proxy (depthProxy / sellMultiplier imported from
 * backtest.ts — the formula is never duplicated), the same per-side fee,
 * and the same max-impact ceiling. A holding is unexitable when no
 * snapshot pool trades its mint, when the pool has no trade-bearing
 * candle, or when modeled exit impact exceeds the ceiling.
 *
 * Score definition (traceable, no invented weights): the percentage of
 * the position's marked value the model says survives an exit —
 * score = 100 * sellMultiplier * (1 - fee). Unexitable holdings score 0.
 *
 * Read-only by construction: this module only consumes public holdings
 * and public pool data. It never signs, never connects a wallet, and
 * never sees a key.
 *
 * Deterministic: holdings are processed in mint order and every number
 * is rounded to 6 decimals, so the same snapshot + holdings produce
 * byte-identical JSON.
 */
import { traded, depthProxy, sellMultiplier, round6, type CostModel } from "./backtest.js";
import type { CohortMember } from "./cohort.js";

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Decode base58 to bytes. Returns null on any non-alphabet character. */
export function decodeBase58(input: string): Uint8Array | null {
  if (!input) return null;
  let leadingZeros = 0;
  while (leadingZeros < input.length && input[leadingZeros] === "1") leadingZeros++;
  const bytes: number[] = []; // little-endian accumulator
  for (let i = leadingZeros; i < input.length; i++) {
    const v = B58_ALPHABET.indexOf(input[i]);
    if (v < 0) return null;
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  const out = new Uint8Array(leadingZeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[leadingZeros + i] = bytes[bytes.length - 1 - i];
  return out;
}

export type AddressValidation =
  | { ok: true; address: string }
  | { ok: false; error: string };

/** A Solana address is base58 encoding exactly 32 bytes (32–44 chars). */
export function validateSolanaAddress(raw: unknown): AddressValidation {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { ok: false, error: "wallet address is required" };
  }
  const address = raw.trim();
  if (address.length < 32 || address.length > 44) {
    return { ok: false, error: `invalid Solana address: expected 32-44 base58 characters, got ${address.length}` };
  }
  const bad = [...address].find((c) => !B58_ALPHABET.includes(c));
  if (bad !== undefined) {
    return { ok: false, error: `invalid Solana address: character "${bad}" is not in the base58 alphabet` };
  }
  const decoded = decodeBase58(address);
  if (!decoded || decoded.length !== 32) {
    return { ok: false, error: `invalid Solana address: decodes to ${decoded?.length ?? 0} bytes, expected 32` };
  }
  return { ok: true, address };
}

export interface WalletHoldingInput {
  mint: string;
  /** UI amount (decimal-adjusted). Must be finite; <= 0 is reported, not hidden. */
  amountUi: number;
}

export type WalletExitReason =
  | "ok"
  | "no-pool"
  | "no-trade-candles"
  | "impact-too-high"
  | "quote-unpriced"
  | "zero-balance"
  | "invalid-mint";

export interface HoldingScore {
  mint: string;
  symbol: string | null;
  amountUi: number;
  poolAddress: string | null;
  poolName: string | null;
  dexId: string | null;
  segment: string | null;
  /** Which side of the scoring pool the held mint sits on. */
  side: "base" | "quote" | null;
  /** Last trade-bearing close in the chosen pool (USD). Null when unpriced. */
  priceUsd: number | null;
  positionUsd: number | null;
  depthProxyUsd: number | null;
  reserveUsd: number | null;
  /** Modeled price impact of exiting the full position, percent. */
  impactPct: number | null;
  /** Total exit cost vs marked value (impact + fee), percent. */
  exitCostPct: number | null;
  proceedsUsd: number | null;
  /** Percent of marked value recoverable on exit under the model; 0 when unexitable, null for zero balances. */
  score: number | null;
  exitable: boolean;
  reason: WalletExitReason;
  /** Exit impact for reference sizes in the same pool, percent. */
  impact100Pct: number | null;
  impact1000Pct: number | null;
  /** ISO date of the last trade-bearing candle used as price/depth evidence. */
  lastTradeAt: string | null;
  /** Whole days between last trade evidence and asOf. Null when unpriced. */
  staleDays: number | null;
  provenance: { poolEndpoint: string; ohlcvEndpoint: string; fetchedAt: string } | null;
}

export interface WalletLensSummary {
  holdings: number;
  priced: number;
  exitable: number;
  unexitable: number;
  totalPositionUsd: number;
  recoverableUsd: number;
  /** Position-weighted mean score over priced holdings. Null when nothing is priced. */
  weightedScore: number | null;
  /** Unexitable share of priced holdings. Null when nothing is priced. */
  unexitableShare: number | null;
}

export interface WalletLensResult {
  address: string;
  /** ISO timestamp the scoring is "as of" (snapshot fetch time or live fetch time). */
  asOf: string;
  costs: CostModel;
  holdings: HoldingScore[];
  summary: WalletLensSummary;
  assumptions: string[];
}

/**
 * Index members by base-token mint. A mint may trade in several pools.
 * Used by the live path to decide which mints still need a keyless
 * lookup (quote-only snapshot knowledge cannot price a holding).
 */
export function buildPoolIndex(members: CohortMember[]): Map<string, CohortMember[]> {
  const index = new Map<string, CohortMember[]>();
  for (const m of members) {
    const list = index.get(m.pool.baseTokenAddress) ?? [];
    list.push(m);
    index.set(m.pool.baseTokenAddress, list);
  }
  return index;
}

function impactFor(sizeUsd: number, depthUsd: number | null): number | null {
  if (depthUsd === null) return null;
  const mult = sellMultiplier(sizeUsd, depthUsd);
  return mult === null ? null : round6((1 - mult) * 100);
}

interface PoolChoice {
  member: CohortMember;
  side: "base" | "quote";
  /** Usable = has trade-bearing candles and a price for the held side. */
  usable: boolean;
  depth: number;
}

/**
 * Pick the scoring pool for a mint from pools where it sits on either
 * side. Constant-product impact is symmetric (selling quote value V
 * into quote reserve Rq recovers the same Rq/(Rq+V) fraction), so one
 * formula scores both sides; the held side only changes the marking
 * price (base: last close; quote: the pool's quote USD price).
 *
 * Preference order, all deterministic: usable pools first (deepest
 * depth proxy at the last trade-bearing candle, ties by address), then
 * quote-side pools missing a quote price, then pools with no trade
 * evidence — so the reported reason names the real blocker.
 */
function pickPool(candidates: CohortMember[], mint: string, costs: CostModel): PoolChoice | null {
  const choices: PoolChoice[] = candidates.map((member) => {
    const side = member.pool.baseTokenAddress === mint ? "base" : "quote";
    const candles = member.daily ? traded(member.daily.candles) : [];
    const depth = candles.length ? depthProxy(candles, candles.length - 1, costs.depthMultiple) : -1;
    const priced = side === "base" || (member.pool.quotePriceUsd !== null && member.pool.quotePriceUsd > 0);
    return { member, side, usable: candles.length > 0 && priced, depth };
  });
  if (!choices.length) return null;
  const rank = (c: PoolChoice): number => (c.usable ? 0 : c.depth >= 0 ? 1 : 2);
  choices.sort(
    (a, b) =>
      rank(a) - rank(b) || b.depth - a.depth || a.member.pool.address.localeCompare(b.member.pool.address),
  );
  return choices[0];
}

export function scoreWallet(
  address: string,
  holdings: WalletHoldingInput[],
  members: CohortMember[],
  costs: CostModel,
  asOf: string,
): WalletLensResult {
  const fee = costs.feePctPerSide / 100;
  const asOfUnix = Math.floor(Date.parse(asOf) / 1000);

  const sorted = [...holdings].sort((a, b) => a.mint.localeCompare(b.mint));
  const scores: HoldingScore[] = [];

  for (const h of sorted) {
    const base: HoldingScore = {
      mint: h.mint,
      symbol: null,
      amountUi: h.amountUi,
      poolAddress: null,
      poolName: null,
      dexId: null,
      segment: null,
      side: null,
      priceUsd: null,
      positionUsd: null,
      depthProxyUsd: null,
      reserveUsd: null,
      impactPct: null,
      exitCostPct: null,
      proceedsUsd: null,
      score: null,
      exitable: false,
      reason: "no-pool",
      impact100Pct: null,
      impact1000Pct: null,
      lastTradeAt: null,
      staleDays: null,
      provenance: null,
    };

    const mintCheck = validateSolanaAddress(h.mint);
    if (!mintCheck.ok) {
      base.reason = "invalid-mint";
      base.score = 0;
      scores.push(base);
      continue;
    }
    if (!Number.isFinite(h.amountUi) || h.amountUi <= 0) {
      base.reason = "zero-balance";
      base.amountUi = Number.isFinite(h.amountUi) ? h.amountUi : 0;
      scores.push(base);
      continue;
    }

    const candidates = members.filter(
      (m) => m.pool.baseTokenAddress === h.mint || m.pool.quoteTokenAddress === h.mint,
    );
    const choice = pickPool(candidates, h.mint, costs);
    if (!choice) {
      base.score = 0;
      scores.push(base);
      continue;
    }
    const pool = choice.member;

    base.poolAddress = pool.pool.address;
    base.poolName = pool.pool.name;
    base.dexId = pool.pool.dexId;
    base.segment = pool.segment ?? "other";
    base.side = choice.side;
    base.symbol = choice.side === "base" ? (pool.tokenInfo?.symbol ?? null) : null;
    base.reserveUsd = pool.pool.reserveUsd === null ? null : round6(pool.pool.reserveUsd);
    base.provenance = {
      poolEndpoint: pool.pool.provenance.endpoint,
      ohlcvEndpoint:
        pool.daily?.provenance.endpoint ?? `/onchain/networks/solana/pools/${pool.pool.address}/ohlcv/day`,
      fetchedAt: pool.pool.provenance.fetchedAt,
    };

    const candles = pool.daily ? traded(pool.daily.candles) : [];
    if (!candles.length) {
      base.reason = "no-trade-candles";
      base.score = 0;
      scores.push(base);
      continue;
    }
    if (!choice.usable) {
      // Candles exist but the held side is the quote token and the data
      // source carries no quote USD price (committed snapshots store
      // base-token candles only). Reported, never priced by invention.
      base.reason = "quote-unpriced";
      base.score = 0;
      scores.push(base);
      continue;
    }

    const lastIdx = candles.length - 1;
    const last = candles[lastIdx];
    const depth = depthProxy(candles, lastIdx, costs.depthMultiple);
    const markPrice = choice.side === "base" ? last.close : (pool.pool.quotePriceUsd as number);
    const positionUsd = h.amountUi * markPrice;
    const sellMult = sellMultiplier(positionUsd, depth);

    // Prices can be ~1e-11 USD; 6-decimal rounding would erase them.
    // 8 significant digits keeps the displayed price honest and deterministic.
    base.priceUsd = Number(markPrice.toPrecision(8));
    base.positionUsd = round6(positionUsd);
    base.depthProxyUsd = round6(depth);
    base.lastTradeAt = new Date(last.timestamp * 1000).toISOString();
    base.staleDays = Number.isFinite(asOfUnix)
      ? Math.max(0, Math.floor((asOfUnix - last.timestamp) / 86_400))
      : null;
    base.impact100Pct = impactFor(100, depth);
    base.impact1000Pct = impactFor(1000, depth);

    if (sellMult === null || (1 - sellMult) * 100 > costs.maxImpactPct) {
      base.reason = "impact-too-high";
      base.score = 0;
      base.impactPct = sellMult === null ? null : round6((1 - sellMult) * 100);
      scores.push(base);
      continue;
    }

    const proceedsRatio = sellMult * (1 - fee);
    base.reason = "ok";
    base.exitable = true;
    base.impactPct = round6((1 - sellMult) * 100);
    base.exitCostPct = round6((1 - proceedsRatio) * 100);
    base.proceedsUsd = round6(positionUsd * proceedsRatio);
    base.score = round6(proceedsRatio * 100);
    scores.push(base);
  }

  const priced = scores.filter((s) => s.positionUsd !== null);
  const totalPositionUsd = round6(priced.reduce((sum, s) => sum + (s.positionUsd ?? 0), 0));
  const recoverableUsd = round6(priced.reduce((sum, s) => sum + (s.proceedsUsd ?? 0), 0));
  const unexitablePriced = priced.filter((s) => !s.exitable).length;

  return {
    address,
    asOf,
    costs,
    holdings: scores,
    summary: {
      holdings: scores.length,
      priced: priced.length,
      exitable: scores.filter((s) => s.exitable).length,
      unexitable: scores.filter((s) => !s.exitable && s.reason !== "zero-balance").length,
      totalPositionUsd,
      recoverableUsd,
      weightedScore:
        totalPositionUsd > 0
          ? round6(
              priced.reduce((sum, s) => sum + (s.score ?? 0) * (s.positionUsd ?? 0), 0) / totalPositionUsd,
            )
          : null,
      unexitableShare: priced.length ? round6(unexitablePriced / priced.length) : null,
    },
    assumptions: [
      `Exit model: identical to the backtest engine — ${costs.feePctPerSide}% fee + constant-product impact from the depth proxy (trailing 3-candle average volume x ${costs.depthMultiple}); exit impossible above ${costs.maxImpactPct}% impact or with no trade-bearing candle.`,
      "Score = percent of the position's marked value the model says survives an exit (100 x sell multiplier x (1 - fee)); unexitable holdings score 0.",
      "Scoring pool per mint: deepest depth proxy at its last trade-bearing candle. Base-side holdings mark at that candle's close; quote-side holdings mark at the pool's quote USD price (constant-product impact is symmetric across sides). Snapshots carry no quote price, so quote-side holdings score quote-unpriced offline and resolve in live mode. Historical reserve depth is not published, so the volume-based depth proxy is an approximation (sensitivity in validation).",
      "Holdings and pool data are public and read-only. No signature, transaction, or wallet connection is ever requested. Scores are model estimates as of the stated timestamp — not financial advice.",
    ],
  };
}
