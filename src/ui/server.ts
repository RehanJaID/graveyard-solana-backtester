/**
 * GRAVEYARD web UI server (zero-dependency Node http).
 *
 * Serves the dashboard page plus a small JSON API over the committed
 * snapshots, so the full biased-vs-honest story runs offline with no API
 * key. Live mode is an explicit, on-demand fetch (Analyst megafilter when
 * a key is in the server environment, keyless GeckoTerminal otherwise) —
 * it never runs at startup and never substitutes invented values.
 *
 * The CoinGecko Analyst key, when present, stays server-side: the API
 * exposes only a boolean "key present", never the key itself.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadSnapshotDir,
  loadWalletExample,
  snapshotToMembers,
  type CohortSnapshot,
  type WalletExample,
} from "../data/snapshot.js";
import { runBacktest, DEFAULT_RULE, type CostModel, type RuleConfig } from "../engine/backtest.js";
import type { CohortMember } from "../engine/cohort.js";
import { scoreWallet, validateSolanaAddress } from "../engine/walletLens.js";
import { loadLiveWallet, type WalletLiveDeps } from "../data/walletLive.js";
import { fetchNewPools } from "../data/geckoterminal.js";
import { fetchNewPoolsPro, hasApiKey } from "../data/coingecko.js";
import type { PoolSummary } from "../data/types.js";
import { PAGE_HTML } from "./page.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Project root = nearest ancestor holding snapshots/ + package.json (works from src/ via tsx and from dist/). */
export function findRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "snapshots")) && existsSync(path.join(dir, "package.json"))) return dir;
    dir = path.dirname(dir);
  }
  return path.join(start, "..", "..");
}
const ROOT = findRoot(HERE);

export interface AppState {
  snapshots: CohortSnapshot[];
  membersByDate: Map<string, CohortMember[]>;
  /** Union of every snapshot's members — the wallet lens scoring universe. */
  allMembers: CohortMember[];
  walletExample: WalletExample | null;
  validation: unknown;
}

export async function loadAppState(root: string = ROOT): Promise<AppState> {
  const snapshots = await loadSnapshotDir(path.join(root, "snapshots"));
  const membersByDate = new Map(snapshots.map((s) => [s.cohortDate, snapshotToMembers(s)]));
  const allMembers = snapshots.flatMap((s) => membersByDate.get(s.cohortDate) ?? []);
  const walletExample = await loadWalletExample(path.join(root, "snapshots"));
  let validation: unknown = null;
  try {
    validation = JSON.parse(await readFile(path.join(root, "validation", "results.json"), "utf8"));
  } catch {
    validation = null; // UI reports "validation file missing" rather than inventing numbers.
  }
  return { snapshots, membersByDate, allMembers, walletExample, validation };
}

function numParam(params: URLSearchParams, key: string, fallback: number, min: number, max: number): number {
  const raw = params.get(key);
  if (raw === null || raw === "") return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) {
    throw new Error(`parameter ${key} must be a number between ${min} and ${max}`);
  }
  return v;
}

function nullableNumParam(params: URLSearchParams, key: string, min: number, max: number): number | null {
  const raw = params.get(key);
  if (raw === null || raw === "" || raw === "null") return null;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) {
    throw new Error(`parameter ${key} must be a number between ${min} and ${max}, or empty`);
  }
  return v;
}

/** Parse + validate a rule from query parameters. Throws on invalid input. */
export function parseRule(params: URLSearchParams): RuleConfig {
  const d = DEFAULT_RULE;
  return {
    entry: {
      entryDay: Math.round(numParam(params, "entryDay", d.entry.entryDay, 0, 30)),
      minEntryVolumeUsd: numParam(params, "minEntryVolumeUsd", d.entry.minEntryVolumeUsd, 0, 1_000_000),
      requireMintRevoked: params.get("requireMintRevoked") === "true",
    },
    exit: {
      holdDays: Math.round(numParam(params, "holdDays", d.exit.holdDays, 1, 90)),
      exitWindowBeforeDays: Math.round(numParam(params, "exitWindowBeforeDays", d.exit.exitWindowBeforeDays, 0, 14)),
      exitWindowAfterDays: Math.round(numParam(params, "exitWindowAfterDays", d.exit.exitWindowAfterDays, 0, 14)),
      stopLossPct: nullableNumParam(params, "stopLossPct", 1, 99),
      volumeFloorUsd: nullableNumParam(params, "volumeFloorUsd", 0, 1_000_000),
    },
    positionUsd: numParam(params, "positionUsd", d.positionUsd, 1, 100_000),
    costs: parseCosts(params),
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(payload);
}

function biasDeltas(result: ReturnType<typeof runBacktest>) {
  const d = (a: number | null, b: number | null) =>
    a === null || b === null ? null : Math.round((a - b) * 1e6) / 1e6;
  return {
    biasedMinusHonestTotalLossMeanPct: d(result.biasedSurvivorsOnly.meanPct, result.honestTotalLoss.meanPct),
    biasedMinusHonestLastCloseMeanPct: d(result.biasedSurvivorsOnly.meanPct, result.honestLastClose.meanPct),
    biasedMinusHonestTotalLossMedianPct: d(result.biasedSurvivorsOnly.medianPct, result.honestTotalLoss.medianPct),
  };
}

/** Parse the shared cost-model parameters (same ranges as the rule builder). Throws on invalid input. */
export function parseCosts(params: URLSearchParams): CostModel {
  const d = DEFAULT_RULE.costs;
  return {
    feePctPerSide: numParam(params, "feePctPerSide", d.feePctPerSide, 0, 10),
    depthMultiple: numParam(params, "depthMultiple", d.depthMultiple, 0.1, 100),
    maxImpactPct: numParam(params, "maxImpactPct", d.maxImpactPct, 1, 99),
  };
}

export interface AppServerDeps {
  walletLiveDeps?: WalletLiveDeps;
  /** Injectable live-mode fetchers (tests); defaults hit the real APIs. */
  liveDeps?: {
    analystKeyPresent?: () => boolean;
    fetchAnalyst?: (page: number) => Promise<PoolSummary[]>;
    fetchKeyless?: (page: number) => Promise<PoolSummary[]>;
  };
}

export function createAppServer(state: AppState, deps: AppServerDeps = {}): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" });

      if (url.pathname === "/") {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
        });
        return res.end(PAGE_HTML);
      }

      if (url.pathname === "/api/health") {
        return sendJson(res, 200, {
          ok: true,
          mode: "snapshot",
          analystKeyPresent: hasApiKey(),
          cohorts: state.snapshots.map((s) => s.cohortDate),
          walletExampleAddress: state.walletExample?.address ?? null,
        });
      }

      if (url.pathname === "/api/cohorts") {
        return sendJson(res, 200, {
          cohorts: state.snapshots.map((s) => ({
            cohortDate: s.cohortDate,
            fetchedAt: s.fetchedAt,
            pools: s.pools.length,
            segments: s.pools.reduce<Record<string, number>>((acc, p) => {
              acc[p.segment] = (acc[p.segment] ?? 0) + 1;
              return acc;
            }, {}),
            provenance: s.provenance,
          })),
        });
      }

      if (url.pathname === "/api/validation") {
        if (!state.validation) return sendJson(res, 404, { error: "validation/results.json missing — run npm run validate" });
        const v = state.validation as Record<string, unknown>;
        return sendJson(res, 200, {
          snapshotsFetchedAt: v.snapshotsFetchedAt,
          perCohort14: v.perCohort14,
          trainPooled14: v.trainPooled14,
          heldOut14: v.heldOut14,
          sensitivity: v.sensitivity,
          segments: v.segments,
        });
      }

      if (url.pathname === "/api/backtest") {
        const cohort = url.searchParams.get("cohort") ?? "";
        const members = state.membersByDate.get(cohort);
        if (!members) {
          return sendJson(res, 400, {
            error: `unknown cohort "${cohort}"`,
            cohorts: [...state.membersByDate.keys()],
          });
        }
        let rule: RuleConfig;
        try {
          rule = parseRule(url.searchParams);
        } catch (e) {
          return sendJson(res, 400, { error: e instanceof Error ? e.message : "invalid rule" });
        }
        const result = runBacktest(members, rule);
        const exitReasons: Record<string, number> = {};
        for (const t of result.trades) exitReasons[t.exitReason] = (exitReasons[t.exitReason] ?? 0) + 1;
        const snap = state.snapshots.find((s) => s.cohortDate === cohort);
        return sendJson(res, 200, {
          cohort,
          fetchedAt: snap?.fetchedAt ?? null,
          rule: result.rule,
          cohortSize: result.cohortSize,
          entered: result.entered,
          filteredOut: result.filteredOut,
          notEntered: result.cohortSize - result.entered - result.filteredOut,
          exitReasons,
          honestLastClose: result.honestLastClose,
          honestTotalLoss: result.honestTotalLoss,
          biasedSurvivorsOnly: result.biasedSurvivorsOnly,
          biasDeltas: biasDeltas(result),
          equityCurve: result.equityCurve,
          maxDrawdownPct: result.maxDrawdownPct,
          assumptions: result.assumptions,
          trades: result.trades,
        });
      }

      if (url.pathname === "/api/wallet") {
        // Wallet lens: read-only exitability scoring. Snapshot mode scores
        // the committed example wallet with zero network calls; live mode
        // reads public RPC holdings and falls back to the labeled example
        // on any failure. No key, signature, or transaction is involved.
        const checked = validateSolanaAddress(url.searchParams.get("address") ?? "");
        if (!checked.ok) return sendJson(res, 400, { error: checked.error });
        const mode = url.searchParams.get("mode") ?? "snapshot";
        if (mode !== "snapshot" && mode !== "live") {
          return sendJson(res, 400, { error: `mode must be "snapshot" or "live", got "${mode}"` });
        }
        let costs: CostModel;
        try {
          costs = parseCosts(url.searchParams);
        } catch (e) {
          return sendJson(res, 400, { error: e instanceof Error ? e.message : "invalid costs" });
        }
        const example = state.walletExample;
        if (!example) {
          return sendJson(res, 500, { error: "snapshots/wallet-example.json missing — wallet lens snapshot path unavailable" });
        }
        const scoreExample = () =>
          scoreWallet(example.address, example.holdings, state.allMembers, costs, example.asOf);
        const attribution = "Data by CoinGecko API";

        if (mode === "snapshot") {
          if (checked.address !== example.address) {
            return sendJson(res, 200, {
              mode: "snapshot",
              requestedAddress: checked.address,
              exampleAddress: example.address,
              result: null,
              notice:
                "Snapshot mode scores only the committed example wallet (offline, no key). Switch to Live mode to score this address from public RPC data.",
              attribution,
            });
          }
          return sendJson(res, 200, {
            mode: "snapshot",
            requestedAddress: checked.address,
            exampleAddress: example.address,
            isExample: true,
            exampleLabel: example.label,
            result: scoreExample(),
            attribution,
          });
        }

        // Live mode.
        try {
          const live = await loadLiveWallet(checked.address, state.allMembers, deps.walletLiveDeps ?? {});
          return sendJson(res, 200, {
            mode: "live",
            requestedAddress: checked.address,
            isExample: checked.address === example.address,
            rpcProvenance: live.rpcProvenance,
            livePoolsResolved: live.livePoolsResolved,
            notes: live.notes,
            result: scoreWallet(checked.address, live.holdings, live.members, costs, live.rpcProvenance.fetchedAt),
            attribution,
          });
        } catch (e) {
          return sendJson(res, 200, {
            mode: "snapshot-fallback",
            requestedAddress: checked.address,
            exampleAddress: example.address,
            isExample: true,
            exampleLabel: example.label,
            liveError: e instanceof Error ? e.message : "unknown live lookup failure",
            notice:
              "Live lookup failed, so the committed snapshot example is shown instead. This is NOT the requested wallet — no live values were substituted.",
            result: scoreExample(),
            attribution,
          });
        }
      }

      if (url.pathname === "/api/live") {
        // Explicit user-triggered fetch. With an Analyst key in the server
        // environment the megafilter path is used; without one, keyless
        // GeckoTerminal. If the Analyst call fails, the keyless result is
        // served and labeled as a fallback — never silently substituted.
        try {
          const keyPresent = (deps.liveDeps?.analystKeyPresent ?? hasApiKey)();
          let pools: PoolSummary[];
          let source: string;
          let analystError: string | null = null;
          if (keyPresent) {
            try {
              pools = await (deps.liveDeps?.fetchAnalyst ?? fetchNewPoolsPro)(1);
              source = "coingecko-analyst";
            } catch (e) {
              analystError = e instanceof Error ? e.message : "unknown Analyst fetch failure";
              pools = await (deps.liveDeps?.fetchKeyless ?? fetchNewPools)(1);
              source = "geckoterminal-keyless-fallback";
            }
          } else {
            pools = await (deps.liveDeps?.fetchKeyless ?? fetchNewPools)(1);
            source = "geckoterminal-keyless";
          }
          const withCosts = pools.map((p) => {
            const impact = (usd: number) => {
              if (p.reserveUsd === null || p.reserveUsd <= 0) return null;
              const rq = p.reserveUsd / 2;
              return Math.round((1 - rq / (rq + usd)) * 100 * 1e4) / 1e4;
            };
            return {
              name: p.name,
              address: p.address,
              dexId: p.dexId,
              poolCreatedAt: p.poolCreatedAt,
              reserveUsd: p.reserveUsd,
              volume24hUsd: p.volume24hUsd,
              trades24h: p.trades24h,
              exitImpact100Pct: impact(100),
              exitImpact1000Pct: impact(1000),
              provenance: p.provenance,
            };
          });
          return sendJson(res, 200, {
            fetchedAt: new Date().toISOString(),
            source,
            analystKeyPresent: keyPresent,
            analystError,
            pools: withCosts,
          });
        } catch (e) {
          return sendJson(res, 502, {
            error: `live fetch failed: ${e instanceof Error ? e.message : "unknown error"}`,
            note: "Snapshot mode remains fully available; no live values were substituted.",
          });
        }
      }

      return sendJson(res, 404, { error: "not found" });
    } catch (e) {
      return sendJson(res, 500, { error: e instanceof Error ? e.message : "internal error" });
    }
  });
}

export async function startServer(port: number = Number(process.env.PORT ?? 3000)): Promise<Server> {
  const state = await loadAppState();
  const server = createAppServer(state);
  await new Promise<void>((resolve) => server.listen(port, resolve));
  console.log(`GRAVEYARD UI: http://localhost:${port}`);
  console.log(
    `Snapshot cohorts: ${state.snapshots.map((s) => `${s.cohortDate} (${s.pools.length} pools)`).join(", ")}`,
  );
  console.log(`CoinGecko Analyst key: ${hasApiKey() ? "present (server-side only)" : "not set — snapshot + keyless live mode"}`);
  return server;
}
