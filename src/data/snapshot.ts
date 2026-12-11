/**
 * Committed snapshot loader. Snapshots are the no-key data path: each file
 * carries its own provenance (endpoint + fetch timestamp per cohort), so
 * every figure the backtester shows traces to a dated fetch.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CohortMember, PoolSegment } from "../engine/cohort.js";
import type { Candle, Provenance, TokenRiskInfo } from "./types.js";

export interface SnapshotPool {
  address: string;
  name: string;
  dex: string;
  created: string | null;
  baseToken: string;
  quoteToken: string;
  segment: PoolSegment;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  trades24h: number | null;
  fdvUsd: number | null;
  token: {
    symbol: string | null;
    mintAuthorityActive: boolean | null;
    freezeAuthorityActive: boolean | null;
    gtScore: number | null;
    holdersCount: number | null;
    top10Pct: number | null;
    isHoneypot: boolean | null;
    launchpad: string | null;
  } | null;
  /** [timestamp, open, high, low, close, volumeUsd] rows, ascending. */
  candles: [number, number, number, number, number, number][];
}

export interface CohortSnapshot {
  cohortDate: string;
  fetchedAt: string;
  provenance: {
    cohortEndpoint: string;
    cohortQuery: string;
    ohlcvEndpointTemplate: string;
    tokenInfoEndpointTemplate: string;
    source: string;
  };
  pools: SnapshotPool[];
}

export async function loadSnapshot(file: string): Promise<CohortSnapshot> {
  return JSON.parse(await readFile(file, "utf8")) as CohortSnapshot;
}

export interface WalletExample {
  kind: string;
  address: string;
  label: string;
  asOf: string;
  provenance: { holdingsSource: string; poolEndpoint: string; ohlcvEndpointTemplate: string };
  holdings: { mint: string; symbol: string | null; amountUi: number; note: string }[];
}

/** Load the committed wallet-lens example (no-key demo path). Null when absent — never faked. */
export async function loadWalletExample(dir: string): Promise<WalletExample | null> {
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, "wallet-example.json"), "utf8")) as WalletExample;
    if (parsed.kind !== "graveyard-wallet-example" || !Array.isArray(parsed.holdings)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function loadSnapshotDir(dir: string): Promise<CohortSnapshot[]> {
  const { readdir } = await import("node:fs/promises");
  const files = (await readdir(dir)).filter((f) => /^cohort-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const out: CohortSnapshot[] = [];
  for (const f of files) out.push(await loadSnapshot(path.join(dir, f)));
  return out;
}

export function snapshotToMembers(snap: CohortSnapshot): CohortMember[] {
  const poolProv: Provenance = {
    endpoint: snap.provenance.cohortEndpoint,
    fetchedAt: snap.fetchedAt,
    source: "snapshot",
  };
  return snap.pools.map((p) => {
    const candles: Candle[] = p.candles.map(([t, o, h, l, c, v]) => ({
      timestamp: t, open: o, high: h, low: l, close: c, volumeUsd: v,
    }));
    const tokenInfo: TokenRiskInfo | null = p.token
      ? {
          address: p.baseToken,
          symbol: p.token.symbol,
          mintAuthorityActive: p.token.mintAuthorityActive,
          freezeAuthorityActive: p.token.freezeAuthorityActive,
          gtScore: p.token.gtScore,
          holdersCount: p.token.holdersCount,
          top10Pct: p.token.top10Pct,
          isHoneypot: p.token.isHoneypot,
          launchpad: p.token.launchpad,
          provenance: {
            endpoint: snap.provenance.tokenInfoEndpointTemplate.replace("{token}", p.baseToken),
            fetchedAt: snap.fetchedAt,
            source: "snapshot",
          },
        }
      : null;
    return {
      pool: {
        address: p.address,
        name: p.name,
        baseTokenAddress: p.baseToken,
        quoteTokenAddress: p.quoteToken,
        dexId: p.dex,
        poolCreatedAt: p.created,
        priceUsd: candles.length ? candles[candles.length - 1].close : null,
        quotePriceUsd: null, // snapshots store base-token candles only; quote-side pricing is a live-mode input
        reserveUsd: p.reserveUsd,
        volume24hUsd: p.volume24hUsd,
        fdvUsd: p.fdvUsd,
        marketCapUsd: null,
        trades24h: p.trades24h,
        provenance: poolProv,
      },
      daily: {
        poolAddress: p.address,
        timeframe: "day",
        candles,
        provenance: {
          endpoint: snap.provenance.ohlcvEndpointTemplate.replace("{pool}", p.address),
          fetchedAt: snap.fetchedAt,
          source: "snapshot",
        },
      },
      tokenInfo,
      segment: p.segment,
    };
  });
}
