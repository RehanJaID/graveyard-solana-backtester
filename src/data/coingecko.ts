/**
 * CoinGecko Analyst (Pro) client — server-side only.
 * The key is read from COINGECKO_API_KEY in the environment and is never
 * logged, never sent to the browser, and never written to disk.
 * Judges may supply their own key or run entirely on the committed snapshot.
 *
 * Cohort reconstruction (proven 2026-12-07, see spike/SPIKE-REPORT.md):
 * megafilter `pool_created_hour_min/max` selects pools by age in hours, so a
 * historical cohort (e.g. pools created 2026-11-07) is reachable in ~24 pages
 * of 20 — plain pool_created_at_desc paging would need ~17k pages for 30 days.
 * Dead pools are retained: pools with $0 reserve still return OHLCV history.
 */
import type { Candle, OhlcvSeries, PoolSummary, TokenRiskInfo } from "./types.js";

const HOST = process.env.COINGECKO_PRO_HOST ?? "pro-api.coingecko.com";

export function hasApiKey(): boolean {
  return Boolean(process.env.COINGECKO_API_KEY);
}

async function getJson(path: string): Promise<any> {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) throw new Error("COINGECKO_API_KEY not set — use the keyless path");
  const res = await fetch(`https://${HOST}/api/v3${path}`, {
    headers: { accept: "application/json", "x-cg-pro-api-key": key },
  });
  if (res.status === 429) throw new Error(`429 rate limited on ${path} — stop`);
  if (!res.ok) throw new Error(`GET ${path} -> HTTP ${res.status}`);
  return res.json();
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
    address: String(a.address ?? ""),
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
    provenance: { endpoint, fetchedAt, source: "live" },
  };
}

/** Live mode with an Analyst key: today's newest Solana pools via megafilter. */
export async function fetchNewPoolsPro(page = 1): Promise<PoolSummary[]> {
  const q = `networks=solana&sort=pool_created_at_desc&page=${page}`;
  const path = `/onchain/pools/megafilter?${q}`;
  const body = await getJson(path);
  const fetchedAt = new Date().toISOString();
  return (body?.data ?? []).map((p: any) => parsePool(p, path, fetchedAt));
}

export interface CohortWindow {
  /** Pools created on this UTC date, e.g. "2026-11-07". */
  dateUtc: string;
  maxPages?: number;
}

/**
 * Fetch every tracked Solana pool created on a UTC date, including dead ones.
 * Age window is widened by a few hours, then filtered client-side by date.
 */
export async function fetchCohortByDate(window: CohortWindow): Promise<PoolSummary[]> {
  const dayStart = Date.parse(`${window.dateUtc}T00:00:00Z`);
  const ageMaxH = Math.ceil((Date.now() - dayStart) / 3_600_000) + 2;
  const ageMinH = ageMaxH - 30;
  const out: PoolSummary[] = [];
  const maxPages = window.maxPages ?? 40;
  for (let page = 1; page <= maxPages; page++) {
    const q = `networks=solana&sort=pool_created_at_desc&page=${page}` +
      `&pool_created_hour_min=${ageMinH}&pool_created_hour_max=${ageMaxH}`;
    const body = await getJson(`/onchain/pools/megafilter?${q}`);
    const fetchedAt = new Date().toISOString();
    const pools = (body?.data ?? []).map((p: any) => parsePool(p, `/onchain/pools/megafilter?${q}`, fetchedAt));
    out.push(...pools.filter((p: PoolSummary) => p.poolCreatedAt?.startsWith(window.dateUtc)));
    if (pools.length < 20) break;
  }
  return out;
}

export async function fetchPoolOhlcvPro(
  poolAddress: string,
  timeframe: "day" | "hour" | "minute",
  opts: { limit?: number; beforeTimestamp?: number } = {},
): Promise<OhlcvSeries> {
  const q = new URLSearchParams({ limit: String(opts.limit ?? 1000) });
  if (opts.beforeTimestamp) q.set("before_timestamp", String(opts.beforeTimestamp));
  const path = `/onchain/networks/solana/pools/${poolAddress}/ohlcv/${timeframe}?${q}`;
  const body = await getJson(path);
  const candles: Candle[] = (body?.data?.attributes?.ohlcv_list ?? [])
    .map((r: any) => ({
      timestamp: Number(r[0]), open: Number(r[1]), high: Number(r[2]),
      low: Number(r[3]), close: Number(r[4]), volumeUsd: Number(r[5] ?? 0),
    }))
    .sort((x: Candle, y: Candle) => x.timestamp - y.timestamp);
  return { poolAddress, timeframe, candles, provenance: { endpoint: path, fetchedAt: new Date().toISOString(), source: "live" } };
}

/** Token risk info from /tokens/{address}/info (gt_score, authorities, holders). */
export async function fetchTokenRisk(tokenAddress: string): Promise<TokenRiskInfo> {
  const path = `/onchain/networks/solana/tokens/${tokenAddress}/info`;
  const body = await getJson(path);
  const a = body?.data?.attributes ?? {};
  const auth = (v: unknown): boolean | null => (v === "yes" ? true : v === "no" ? false : null);
  return {
    address: tokenAddress,
    symbol: a.symbol ?? null,
    mintAuthorityActive: auth(a.mint_authority),
    freezeAuthorityActive: auth(a.freeze_authority),
    gtScore: num(a.gt_score),
    holdersCount: a.holders?.count ?? null,
    top10Pct: num(a.holders?.distribution_percentage?.top_10),
    isHoneypot: auth(a.is_honeypot),
    launchpad: a.launchpad_details ? "launchpad" : null,
    provenance: { endpoint: path, fetchedAt: new Date().toISOString(), source: "live" },
  };
}
