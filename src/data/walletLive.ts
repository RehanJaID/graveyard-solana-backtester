/**
 * Wallet lens live path: public RPC holdings + pool resolution.
 *
 * Holdings come from Solana public RPC (read-only). Pools resolve
 * against the committed snapshots first; mints outside the snapshots
 * get one keyless GeckoTerminal lookup (top pool by reserve + 30 day
 * candles) so the same depth-proxy model can score them. Every lookup
 * failure is recorded as a note and the holding is scored "no-pool" —
 * values are never substituted.
 *
 * Lookups are capped (MAX_LIVE_POOL_LOOKUPS) and processed in mint
 * order; the keyless client additionally enforces its own pacing and
 * 429 hard-stop.
 */
import type { CohortMember } from "../engine/cohort.js";
import { buildPoolIndex, type WalletHoldingInput } from "../engine/walletLens.js";
import { fetchWalletHoldings, type WalletHoldingsResult } from "./solanaRpc.js";
import { fetchTokenTopPool, fetchPoolOhlcv } from "./geckoterminal.js";
import type { OhlcvSeries, PoolSummary } from "./types.js";

export const MAX_LIVE_POOL_LOOKUPS = 8;

export interface WalletLiveDeps {
  fetchHoldings?: (address: string) => Promise<WalletHoldingsResult>;
  fetchTopPool?: (mint: string) => Promise<PoolSummary | null>;
  fetchOhlcv?: (poolAddress: string) => Promise<OhlcvSeries>;
}

export interface LiveWalletData {
  holdings: WalletHoldingInput[];
  /** Snapshot members plus any live-resolved members for unknown mints. */
  members: CohortMember[];
  /** Human-readable notes for every lookup that did not produce a pool. */
  notes: string[];
  rpcProvenance: WalletHoldingsResult["provenance"];
  livePoolsResolved: number;
}

export async function loadLiveWallet(
  address: string,
  snapshotMembers: CohortMember[],
  deps: WalletLiveDeps = {},
): Promise<LiveWalletData> {
  const fetchHoldings = deps.fetchHoldings ?? ((a: string) => fetchWalletHoldings(a));
  const fetchTopPool = deps.fetchTopPool ?? fetchTokenTopPool;
  const fetchOhlcv = deps.fetchOhlcv ?? ((p: string) => fetchPoolOhlcv(p, "day", { limit: 30 }));

  const { holdings, provenance } = await fetchHoldings(address);
  const index = buildPoolIndex(snapshotMembers);
  const members = [...snapshotMembers];
  const notes: string[] = [];
  let livePoolsResolved = 0;

  const unknownMints = holdings
    .filter((h) => h.amountUi > 0 && !index.has(h.mint))
    .map((h) => h.mint)
    .sort((a, b) => a.localeCompare(b));

  for (const mint of unknownMints.slice(0, MAX_LIVE_POOL_LOOKUPS)) {
    try {
      const pool = await fetchTopPool(mint);
      if (!pool) {
        notes.push(`mint ${mint}: no keyless GeckoTerminal pool found — scored as no-pool`);
        continue;
      }
      const daily = await fetchOhlcv(pool.address);
      members.push({ pool, daily, tokenInfo: null, segment: "other" });
      livePoolsResolved++;
    } catch (e) {
      notes.push(
        `mint ${mint}: live pool lookup failed (${e instanceof Error ? e.message : "unknown error"}) — scored as no-pool`,
      );
    }
  }
  if (unknownMints.length > MAX_LIVE_POOL_LOOKUPS) {
    notes.push(
      `${unknownMints.length - MAX_LIVE_POOL_LOOKUPS} additional mint(s) beyond the ${MAX_LIVE_POOL_LOOKUPS}-lookup live cap were scored against snapshots only`,
    );
  }

  return { holdings, members, notes, rpcProvenance: provenance, livePoolsResolved };
}
