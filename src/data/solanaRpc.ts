/**
 * Read-only Solana JSON-RPC client for the wallet lens.
 *
 * Only public read methods are used (getTokenAccountsByOwner). The
 * client never signs, never sends a transaction, and never asks for a
 * key — an address is all it takes, and an address is public.
 *
 * The RPC endpoint is a public mainnet endpoint by default and can be
 * overridden with SOLANA_RPC_URL. No credential is required or sent.
 */
import type { WalletHoldingInput } from "../engine/walletLens.js";

export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export interface RpcDeps {
  fetchImpl?: typeof fetch;
  rpcUrl?: string;
  timeoutMs?: number;
}

export interface WalletHoldingsResult {
  holdings: WalletHoldingInput[];
  provenance: { endpoint: string; fetchedAt: string; source: "live" };
}

interface TokenAccountEntry {
  account?: {
    data?: {
      parsed?: {
        info?: {
          mint?: string;
          tokenAmount?: { amount?: string; decimals?: number; uiAmount?: number | null; uiAmountString?: string };
        };
      };
    };
  };
}

type TokenAmount = { amount?: string; decimals?: number; uiAmount?: number | null; uiAmountString?: string };

function uiAmountOf(info: { tokenAmount?: TokenAmount } | undefined): number | null {
  const ta = info?.tokenAmount;
  if (!ta) return null;
  if (typeof ta.uiAmount === "number" && Number.isFinite(ta.uiAmount)) return ta.uiAmount;
  if (ta.uiAmountString !== undefined) {
    const n = Number(ta.uiAmountString);
    if (Number.isFinite(n)) return n;
  }
  if (ta.amount !== undefined && typeof ta.decimals === "number") {
    const n = Number(ta.amount) / 10 ** ta.decimals;
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** Parse one getTokenAccountsByOwner result value into mint -> amount. Exported for tests. */
export function parseTokenAccounts(value: unknown): Map<string, number> {
  const out = new Map<string, number>();
  const entries = Array.isArray(value) ? (value as TokenAccountEntry[]) : [];
  for (const e of entries) {
    const info = e?.account?.data?.parsed?.info;
    const mint = info?.mint;
    if (!mint) continue;
    const amount = uiAmountOf(info);
    if (amount === null) continue;
    out.set(mint, (out.get(mint) ?? 0) + amount);
  }
  return out;
}

async function rpcCall(rpcUrl: string, method: string, params: unknown, deps: RpcDeps): Promise<unknown> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 10_000);
  try {
    const res = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Solana RPC ${method} -> HTTP ${res.status}`);
    const body = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (body.error) throw new Error(`Solana RPC ${method} error: ${body.error.message ?? "unknown"}`);
    return body.result;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch all SPL token holdings (Token + Token-2022 programs) for a
 * wallet address via public RPC. Throws with a clear message on any
 * failure — callers decide the fallback; nothing is invented here.
 */
export async function fetchWalletHoldings(address: string, deps: RpcDeps = {}): Promise<WalletHoldingsResult> {
  const rpcUrl = deps.rpcUrl ?? process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
  const merged = new Map<string, number>();
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const result = (await rpcCall(
      rpcUrl,
      "getTokenAccountsByOwner",
      [address, { programId }, { encoding: "jsonParsed" }],
      deps,
    )) as { value?: unknown } | null;
    for (const [mint, amount] of parseTokenAccounts(result?.value)) {
      merged.set(mint, (merged.get(mint) ?? 0) + amount);
    }
  }
  const holdings = [...merged.entries()]
    .map(([mint, amountUi]) => ({ mint, amountUi }))
    .sort((a, b) => a.mint.localeCompare(b.mint));
  return {
    holdings,
    provenance: {
      endpoint: "getTokenAccountsByOwner (Solana JSON-RPC, public)",
      fetchedAt: new Date().toISOString(),
      source: "live",
    },
  };
}
