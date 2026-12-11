/**
 * Keyless GeckoTerminal client (public API, IP rate-limited).
 * Used for the no-key demo path and as a fallback. Responses are cached to
 * disk by the spike scripts; this client keeps an in-memory cache and a
 * minimum interval between calls. A 429 is a hard stop: callers must not
 * retry in a loop.
 */
import type { Candle, OhlcvSeries, PoolSummary, PoolTrade } from "./types.js";

const HOST = process.env.GECKOTERMINAL_HOST ?? "api.geckoterminal.com";
const BASE = `https://${HOST}/api/v2`;
const MIN_INTERVAL_MS = 1200;

export class RateLimitedError extends Error {
  constructor(path: string) {
    super(`429 rate limited on ${path} — stop and wait, do not retry in a loop`);
    this.name = "RateLimitedError";
  }
}

let lastCallAt = 0;
const cache = new Map<string, unknown>();

async function getJson(path: string): Promise<unknown> {
  const hit = cache.get(path);
  if (hit !== undefined) return hit;
  const wait = MIN_INTERVAL_MS - (Date.now() - lastCallAt);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    headers: { accept: "application/json" },
  });
  if (res.status === 429) throw new RateLimitedError(path);
  if (!res.ok) throw new Error(`GET ${path} -> HTTP ${res.status}`);
  const body: unknown = await res.json();
  cache.set(path, body);
  return body;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "string" ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : null;
}

function parsePool(item: any, endpoint: string, fetchedAt: string): PoolSummary {
  const a = item?.attributes ?? {};
  const rel = item?.relationships ?? {};
  const buys = num(a.transactions?.h24?.buys);
  const sells = num(a.transactions?.h24?.sells);
  return {
    address: String(a.address ?? item?.id ?? ""),
    name: String(a.name ?? ""),
    baseTokenAddress: String(rel.base_token?.data?.id ?? "").replace(/^solana_/, ""),
    quoteTokenAddress: String(rel.quote_token?.data?.id ?? "").replace(/^solana_/, ""),
    dexId: String(rel.dex?.data?.id ?? ""),
    poolCreatedAt: a.pool_created_at ?? null,
    priceUsd: num(a.base_token_price_usd),
    quotePriceUsd: num(a.quote_token_price_usd),
    reserveUsd: num(a.reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    trades24h: buys === null && sells === null ? null : (buys ?? 0) + (sells ?? 0),
    provenance: { endpoint, fetchedAt, source: "keyless" },
  };
}

export async function fetchNewPools(page = 1): Promise<PoolSummary[]> {
  const path = `/networks/solana/new_pools?page=${page}`;
  const body: any = await getJson(path);
  const fetchedAt = new Date().toISOString();
  return (body?.data ?? []).map((p: any) => parsePool(p, path, fetchedAt));
}

export async function fetchTrendingPools(page = 1): Promise<PoolSummary[]> {
  const path = `/networks/solana/trending_pools?page=${page}`;
  const body: any = await getJson(path);
  const fetchedAt = new Date().toISOString();
  return (body?.data ?? []).map((p: any) => parsePool(p, path, fetchedAt));
}

/**
 * Top pool for a token by current reserve (keyless). Used by the wallet
 * lens live path for mints outside the committed snapshots. Returns
 * null when the token has no listed pool — never a substitute.
 */
export async function fetchTokenTopPool(tokenAddress: string): Promise<PoolSummary | null> {
  const path = `/networks/solana/tokens/${tokenAddress}/pools?page=1`;
  const body: any = await getJson(path);
  const fetchedAt = new Date().toISOString();
  const pools: PoolSummary[] = (body?.data ?? []).map((p: any) => parsePool(p, path, fetchedAt));
  // The token may sit on either side of the pool; the wallet lens scores
  // both (constant-product impact is symmetric — see walletLens.ts).
  const usable = pools.filter(
    (p) => p.address && (p.baseTokenAddress === tokenAddress || p.quoteTokenAddress === tokenAddress),
  );
  if (!usable.length) return null;
  usable.sort((a, b) => (b.reserveUsd ?? -1) - (a.reserveUsd ?? -1) || a.address.localeCompare(b.address));
  return usable[0];
}

export async function fetchPoolOhlcv(
  poolAddress: string,
  timeframe: "day" | "hour" | "minute",
  opts: { limit?: number; beforeTimestamp?: number; includeEmpty?: boolean } = {},
): Promise<OhlcvSeries> {
  const q = new URLSearchParams();
  q.set("limit", String(opts.limit ?? 1000));
  if (opts.beforeTimestamp) q.set("before_timestamp", String(opts.beforeTimestamp));
  if (opts.includeEmpty) q.set("include_empty_intervals", "true");
  const path = `/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}?${q}`;
  const body: any = await getJson(path);
  const rows: unknown[] = body?.data?.attributes?.ohlcv_list ?? [];
  const candles: Candle[] = rows
    .map((r: any) => ({
      timestamp: Number(r[0]),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volumeUsd: Number(r[5] ?? 0),
    }))
    .sort((x, y) => x.timestamp - y.timestamp);
  return {
    poolAddress,
    timeframe,
    candles,
    provenance: { endpoint: path, fetchedAt: new Date().toISOString(), source: "keyless" },
  };
}

export async function fetchPoolTrades(poolAddress: string): Promise<PoolTrade[]> {
  const path = `/networks/solana/pools/${poolAddress}/trades`;
  const body: any = await getJson(path);
  return (body?.data ?? []).map((t: any) => {
    const a = t?.attributes ?? {};
    return {
      timestamp: String(a.block_timestamp ?? ""),
      kind: a.kind === "buy" || a.kind === "sell" ? a.kind : "unknown",
      priceUsd: num(a.price_from_in_usd ?? a.price_to_in_usd),
      volumeUsd: num(a.volume_in_usd),
      txHash: a.tx_hash ?? null,
    } satisfies PoolTrade;
  });
}
