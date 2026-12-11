/**
 * Shared data types for GRAVEYARD.
 * Every figure that reaches the UI must carry provenance: endpoint + fetch time.
 */

export interface Provenance {
  /** Exact endpoint path called, e.g. "/onchain/pools/megafilter" */
  endpoint: string;
  /** ISO-8601 UTC timestamp of the fetch that produced the value. */
  fetchedAt: string;
  /** "live" = fetched with an API key, "keyless" = public GeckoTerminal, "snapshot" = committed file. */
  source: "live" | "keyless" | "snapshot";
}

export interface PoolSummary {
  address: string;
  name: string;
  baseTokenAddress: string;
  quoteTokenAddress: string;
  dexId: string;
  /** ISO-8601 pool creation time, if the source provides it. */
  poolCreatedAt: string | null;
  priceUsd: number | null;
  /** Quote-token USD price when the source provides it (live fetches). Null in snapshots. */
  quotePriceUsd: number | null;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  /** Trades in the last 24h (buys + sells), if provided. */
  trades24h: number | null;
  provenance: Provenance;
}

export interface Candle {
  /** Unix seconds, start of interval. */
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

export interface OhlcvSeries {
  poolAddress: string;
  timeframe: "day" | "hour" | "minute";
  candles: Candle[];
  provenance: Provenance;
}

export interface PoolTrade {
  timestamp: string;
  kind: "buy" | "sell" | "unknown";
  priceUsd: number | null;
  volumeUsd: number | null;
  txHash: string | null;
}

export interface TokenRiskInfo {
  address: string;
  symbol: string | null;
  /** true = mint authority still active (risk), false = revoked, null = unknown. */
  mintAuthorityActive: boolean | null;
  freezeAuthorityActive: boolean | null;
  gtScore: number | null;
  holdersCount: number | null;
  /** Share of supply held by top 10 holders, percent. */
  top10Pct: number | null;
  isHoneypot: boolean | null;
  /** Launchpad name when the token was born on one, else null. */
  launchpad: string | null;
  provenance: Provenance;
}
