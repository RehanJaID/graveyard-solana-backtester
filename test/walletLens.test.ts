import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import {
  decodeBase58,
  scoreWallet,
  validateSolanaAddress,
  type WalletHoldingInput,
} from "../src/engine/walletLens.js";
import { DEFAULT_RULE } from "../src/engine/backtest.js";
import type { CohortMember } from "../src/engine/cohort.js";
import type { Candle } from "../src/data/types.js";
import { parseTokenAccounts, fetchWalletHoldings } from "../src/data/solanaRpc.js";
import { createAppServer, loadAppState } from "../src/ui/server.js";
import { PAGE_HTML } from "../src/ui/page.js";

const COSTS = DEFAULT_RULE.costs; // fee 0.3%, depth x5, ceiling 50%
const AS_OF = "2026-12-07T10:45:58.969Z";
const WALLET = "GLgQGP7R4PwFoAZB9jTWLfsXDFFktmcLpSRNrqWSVQzb";
const MINT_A = "So11111111111111111111111111111111111111112";
const MINT_B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function candle(t: number, close: number, volumeUsd: number): Candle {
  return { timestamp: t, open: close, high: close, low: close, close, volumeUsd };
}

function member(mint: string, poolAddress: string, candles: Candle[]): CohortMember {
  return {
    pool: {
      address: poolAddress,
      name: "TEST / SOL",
      baseTokenAddress: mint,
      quoteTokenAddress: MINT_A,
      dexId: "testdex",
      poolCreatedAt: "2026-11-21T00:00:00Z",
      priceUsd: candles.length ? candles[candles.length - 1].close : null,
      quotePriceUsd: null,
      reserveUsd: 12345,
      volume24hUsd: 1000,
      fdvUsd: null,
      marketCapUsd: null,
      trades24h: 10,
      provenance: { endpoint: "/onchain/pools/megafilter", fetchedAt: AS_OF, source: "snapshot" },
    },
    daily: {
      poolAddress,
      timeframe: "day",
      candles,
      provenance: {
        endpoint: `/onchain/networks/solana/pools/${poolAddress}/ohlcv/day`,
        fetchedAt: AS_OF,
        source: "snapshot",
      },
    },
    tokenInfo: null,
    segment: "other",
  };
}

const T0 = Math.floor(Date.parse("2026-12-05T00:00:00Z") / 1000);

test("validateSolanaAddress accepts 32-byte base58 and rejects malformed input clearly", () => {
  assert.deepEqual(validateSolanaAddress(WALLET), { ok: true, address: WALLET });
  assert.equal(validateSolanaAddress(MINT_B).ok, true); // USDC mint, 44 chars
  assert.equal(validateSolanaAddress("11111111111111111111111111111111").ok, true); // 32 zero bytes
  assert.equal(validateSolanaAddress(`  ${WALLET}  `).ok, true); // trimmed
  for (const bad of ["", "   ", "short", "0OIl".repeat(10), WALLET + "x".repeat(5), 42, null, undefined]) {
    const r = validateSolanaAddress(bad as never);
    assert.equal(r.ok, false, `expected rejection for ${String(bad)}`);
    if (!r.ok) assert.match(r.error, /invalid Solana address|required/);
  }
  // 44-char string that decodes to 33 bytes must fail the byte check, not crash.
  const r33 = validateSolanaAddress("z".repeat(44));
  assert.equal(r33.ok, false);
  if (!r33.ok) assert.match(r33.error, /bytes/);
});

test("decodeBase58 round-trips known values", () => {
  assert.deepEqual([...(decodeBase58("1") ?? [])], [0]);
  assert.deepEqual([...(decodeBase58("2") ?? [])], [1]);
  assert.deepEqual([...(decodeBase58("z") ?? [])], [57]);
  assert.equal(decodeBase58(WALLET)?.length, 32);
  assert.equal(decodeBase58("0"), null);
});

test("deep pool: score equals model proceeds ratio, computed with the engine formula", () => {
  // 3 candles x $100,000 volume -> depth proxy 500,000; Rq = 250,000.
  const m = member(MINT_A, "PoolDeep1111111111111111111111111111111111", [
    candle(T0, 2, 100_000),
    candle(T0 + 86_400, 2, 100_000),
    candle(T0 + 2 * 86_400, 2, 100_000),
  ]);
  const r = scoreWallet(WALLET, [{ mint: MINT_A, amountUi: 50 }], [m], COSTS, AS_OF);
  const h = r.holdings[0];
  assert.equal(h.exitable, true);
  assert.equal(h.reason, "ok");
  assert.equal(h.positionUsd, 100);
  assert.equal(h.depthProxyUsd, 500_000);
  const sellMult = 250_000 / 250_100;
  assert.ok(Math.abs((h.impactPct ?? 0) - (1 - sellMult) * 100) < 1e-6);
  assert.ok(Math.abs((h.score ?? 0) - sellMult * 0.997 * 100) < 1e-6);
  assert.ok(Math.abs((h.proceedsUsd ?? 0) - 100 * sellMult * 0.997) < 1e-6);
  assert.ok((h.impact1000Pct ?? 0) > (h.impact100Pct ?? 0));
  assert.equal(r.summary.weightedScore, h.score);
  assert.equal(r.summary.unexitableShare, 0);
});

test("position far above depth is unexitable (impact-too-high), never hidden", () => {
  // depth proxy = 10 * 5 = 50 -> Rq 25; $1,000 position -> impact ~97.6%.
  const m = member(MINT_A, "PoolThin1111111111111111111111111111111111", [candle(T0, 1, 10)]);
  const r = scoreWallet(WALLET, [{ mint: MINT_A, amountUi: 1000 }], [m], COSTS, AS_OF);
  const h = r.holdings[0];
  assert.equal(h.exitable, false);
  assert.equal(h.reason, "impact-too-high");
  assert.equal(h.score, 0);
  assert.ok((h.impactPct ?? 0) > 50);
  assert.equal(r.summary.unexitable, 1);
  assert.equal(r.summary.unexitableShare, 1);
  assert.equal(r.summary.recoverableUsd, 0);
});

test("mint without a pool and pool without trade evidence are unexitable with distinct reasons", () => {
  const zeroVol = member(MINT_A, "PoolZero1111111111111111111111111111111111", [
    candle(T0, 1, 0),
    candle(T0 + 86_400, 1, 0),
  ]);
  const r = scoreWallet(
    WALLET,
    [
      { mint: MINT_B, amountUi: 250 },
      { mint: MINT_A, amountUi: 10 },
    ],
    [zeroVol],
    COSTS,
    AS_OF,
  );
  const byMint = new Map(r.holdings.map((h) => [h.mint, h]));
  assert.equal(byMint.get(MINT_B)?.reason, "no-pool");
  assert.equal(byMint.get(MINT_B)?.score, 0);
  assert.equal(byMint.get(MINT_B)?.positionUsd, null);
  assert.equal(byMint.get(MINT_A)?.reason, "no-trade-candles");
  assert.equal(byMint.get(MINT_A)?.score, 0);
  assert.equal(r.summary.priced, 0);
  assert.equal(r.summary.weightedScore, null);
});

test("empty wallet and zero-balance holdings do not crash or distort the summary", () => {
  const empty = scoreWallet(WALLET, [], [], COSTS, AS_OF);
  assert.equal(empty.summary.holdings, 0);
  assert.equal(empty.summary.weightedScore, null);
  assert.equal(empty.summary.unexitableShare, null);
  assert.equal(empty.summary.totalPositionUsd, 0);

  const deep = member(MINT_A, "PoolDeep1111111111111111111111111111111111", [candle(T0, 2, 100_000)]);
  const r = scoreWallet(
    WALLET,
    [
      { mint: MINT_A, amountUi: 0 },
      { mint: MINT_B, amountUi: Number.NaN },
    ],
    [deep],
    COSTS,
    AS_OF,
  );
  assert.ok(r.holdings.every((h) => h.reason === "zero-balance" && h.score === null));
  assert.equal(r.summary.unexitable, 0);
  assert.equal(r.summary.priced, 0);
});

test("invalid mint inside holdings is reported, not thrown", () => {
  const r = scoreWallet(WALLET, [{ mint: "not-a-mint", amountUi: 5 }], [], COSTS, AS_OF);
  assert.equal(r.holdings[0].reason, "invalid-mint");
  assert.equal(r.holdings[0].score, 0);
});

test("scoring is deterministic and input-order independent (byte-identical)", () => {
  const deep = member(MINT_A, "PoolDeep1111111111111111111111111111111111", [
    candle(T0, 2, 100_000),
    candle(T0 + 86_400, 3, 50_000),
  ]);
  const holdings: WalletHoldingInput[] = [
    { mint: MINT_B, amountUi: 250 },
    { mint: MINT_A, amountUi: 50 },
  ];
  const a = JSON.stringify(scoreWallet(WALLET, holdings, [deep], COSTS, AS_OF));
  const b = JSON.stringify(scoreWallet(WALLET, [...holdings].reverse(), [deep], COSTS, AS_OF));
  const c = JSON.stringify(scoreWallet(WALLET, holdings, [deep], COSTS, AS_OF));
  assert.equal(a, b);
  assert.equal(a, c);
});

test("pool choice prefers the deepest pool for a mint, deterministically", () => {
  const thin = member(MINT_A, "PoolThin1111111111111111111111111111111111", [candle(T0, 1, 10)]);
  const deep = member(MINT_A, "PoolDeep1111111111111111111111111111111111", [candle(T0, 1, 100_000)]);
  const r = scoreWallet(WALLET, [{ mint: MINT_A, amountUi: 100 }], [thin, deep], COSTS, AS_OF);
  assert.equal(r.holdings[0].poolAddress, "PoolDeep1111111111111111111111111111111111");
  assert.equal(r.holdings[0].exitable, true);
});

test("quote-side holding scores with the symmetric impact formula when a quote price exists", () => {
  // Pool trades MINT_A (base) against MINT_B (quote). Holding MINT_B:
  // mark at quote price $1, depth proxy from pool volume $100k x5.
  const m = member(MINT_A, "PoolQuote111111111111111111111111111111111", [
    candle(T0, 2, 100_000),
    candle(T0 + 86_400, 2, 100_000),
    candle(T0 + 2 * 86_400, 2, 100_000),
  ]);
  m.pool.quoteTokenAddress = MINT_B;
  m.pool.quotePriceUsd = 1;
  const r = scoreWallet(WALLET, [{ mint: MINT_B, amountUi: 250 }], [m], COSTS, AS_OF);
  const h = r.holdings[0];
  assert.equal(h.side, "quote");
  assert.equal(h.exitable, true);
  assert.equal(h.positionUsd, 250);
  const sellMult = 250_000 / 250_250;
  assert.ok(Math.abs((h.score ?? 0) - sellMult * 0.997 * 100) < 1e-6);
});

test("quote-side holding without a quote price is quote-unpriced, never invented", () => {
  const m = member(MINT_A, "PoolQuote111111111111111111111111111111111", [candle(T0, 2, 100_000)]);
  m.pool.quoteTokenAddress = MINT_B;
  m.pool.quotePriceUsd = null;
  const r = scoreWallet(WALLET, [{ mint: MINT_B, amountUi: 250 }], [m], COSTS, AS_OF);
  assert.equal(r.holdings[0].reason, "quote-unpriced");
  assert.equal(r.holdings[0].score, 0);
  assert.equal(r.holdings[0].positionUsd, null);
  assert.equal(r.holdings[0].poolAddress, "PoolQuote111111111111111111111111111111111");
});

test("committed example wallet scores exitable + unexitable cases from snapshot data", async () => {
  const state = await loadAppState();
  assert.ok(state.walletExample, "wallet-example.json must be committed and loadable");
  const ex = state.walletExample;
  assert.equal(validateSolanaAddress(ex.address).ok, true);
  const r = scoreWallet(ex.address, ex.holdings, state.allMembers, COSTS, ex.asOf);
  const bySymbol = new Map(r.holdings.map((h) => [h.symbol ?? h.mint, h]));
  assert.equal(bySymbol.get("SOL")?.exitable, true);
  assert.ok((bySymbol.get("SOL")?.score ?? 0) > 99);
  assert.equal(bySymbol.get("Cybergeddon")?.exitable, true);
  assert.ok((bySymbol.get("Cybergeddon")?.impactPct ?? 0) > 1, "thin pool must show visible impact");
  assert.equal(bySymbol.get("KIP")?.reason, "impact-too-high");
  // USDC sits on the quote side of snapshot pools; snapshots carry no
  // quote USD price, so offline scoring must say so instead of pricing it.
  assert.equal(r.holdings.find((h) => h.mint === MINT_B)?.reason, "quote-unpriced");
  assert.equal(r.holdings.find((h) => h.mint === MINT_B)?.side, "quote");
  assert.ok(r.summary.exitable >= 3 && r.summary.unexitable >= 2);
  assert.ok(r.holdings.every((h) => h.reason === "no-pool" || h.provenance !== null));
  // Byte-identical rerun over the real snapshots.
  const again = scoreWallet(ex.address, ex.holdings, state.allMembers, COSTS, ex.asOf);
  assert.equal(JSON.stringify(r), JSON.stringify(again));
});

test("RPC parser aggregates token accounts by mint and tolerates uiAmount fallbacks", () => {
  const value = [
    { account: { data: { parsed: { info: { mint: MINT_A, tokenAmount: { uiAmount: 1.5 } } } } } },
    { account: { data: { parsed: { info: { mint: MINT_A, tokenAmount: { amount: "2500000", decimals: 6, uiAmount: null } } } } } },
    { account: { data: { parsed: { info: { mint: MINT_B, tokenAmount: { uiAmountString: "42.25" } } } } } },
    { account: { data: { parsed: { info: { tokenAmount: { uiAmount: 9 } } } } } },
    {},
  ];
  const parsed = parseTokenAccounts(value);
  assert.equal(parsed.get(MINT_A), 4);
  assert.equal(parsed.get(MINT_B), 42.25);
  assert.equal(parsed.size, 2);
});

test("fetchWalletHoldings merges both token programs and surfaces RPC errors", async () => {
  const okFetch = (async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { params: [string, { programId: string }] };
    const is2022 = body.params[1].programId.startsWith("Tokenz");
    return {
      ok: true,
      status: 200,
      json: async () => ({
        result: {
          value: [
            {
              account: {
                data: {
                  parsed: {
                    info: { mint: is2022 ? MINT_B : MINT_A, tokenAmount: { uiAmount: is2022 ? 7 : 3 } },
                  },
                },
              },
            },
          ],
        },
      }),
    };
  }) as never;
  const r = await fetchWalletHoldings(WALLET, { fetchImpl: okFetch, rpcUrl: "http://rpc.test" });
  assert.deepEqual(r.holdings, [
    { mint: MINT_B, amountUi: 7 },
    { mint: MINT_A, amountUi: 3 },
  ]);
  assert.equal(r.provenance.source, "live");

  const errFetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ error: { message: "Invalid param: WrongSize" } }),
  })) as never;
  await assert.rejects(() => fetchWalletHoldings(WALLET, { fetchImpl: errFetch }), /WrongSize/);
});

test("wallet endpoint: snapshot, invalid address, foreign address, live, and labeled fallback", async () => {
  const state = await loadAppState();
  const example = state.walletExample;
  assert.ok(example);

  const liveDeps = {
    walletLiveDeps: {
      fetchHoldings: async () => ({
        holdings: [{ mint: MINT_A, amountUi: 2 }],
        provenance: { endpoint: "getTokenAccountsByOwner (stub)", fetchedAt: AS_OF, source: "live" as const },
      }),
    },
  };
  const server = createAppServer(state, liveDeps);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const snap = (await (await fetch(`http://127.0.0.1:${port}/api/wallet?address=${example.address}`)).json()) as {
      mode: string;
      result: { summary: { holdings: number } };
      attribution: string;
    };
    assert.equal(snap.mode, "snapshot");
    assert.equal(snap.result.summary.holdings, example.holdings.length);
    assert.equal(snap.attribution, "Data by CoinGecko API");

    const bad = await fetch(`http://127.0.0.1:${port}/api/wallet?address=0OIl-invalid`);
    assert.equal(bad.status, 400);
    const badBody = (await bad.json()) as { error: string };
    assert.match(badBody.error, /invalid Solana address/);

    const foreign = (await (
      await fetch(`http://127.0.0.1:${port}/api/wallet?address=${MINT_B}&mode=snapshot`)
    ).json()) as { result: unknown; notice: string; exampleAddress: string };
    assert.equal(foreign.result, null);
    assert.match(foreign.notice, /Snapshot mode scores only/);
    assert.equal(foreign.exampleAddress, example.address);

    const badMode = await fetch(`http://127.0.0.1:${port}/api/wallet?address=${example.address}&mode=sideways`);
    assert.equal(badMode.status, 400);
    const badCosts = await fetch(`http://127.0.0.1:${port}/api/wallet?address=${example.address}&maxImpactPct=100`);
    assert.equal(badCosts.status, 400);

    const live = (await (
      await fetch(`http://127.0.0.1:${port}/api/wallet?address=${WALLET}&mode=live`)
    ).json()) as { mode: string; result: { holdings: { mint: string; exitable: boolean }[] } };
    assert.equal(live.mode, "live");
    assert.equal(live.result.holdings.length, 1);
    assert.equal(live.result.holdings[0].mint, MINT_A);
    assert.equal(live.result.holdings[0].exitable, true);
  } finally {
    server.close();
  }

  const failing = createAppServer(state, {
    walletLiveDeps: {
      fetchHoldings: async () => {
        throw new Error("Solana RPC getTokenAccountsByOwner -> HTTP 503");
      },
    },
  });
  await new Promise<void>((resolve) => failing.listen(0, resolve));
  const fport = (failing.address() as AddressInfo).port;
  try {
    const fb = (await (
      await fetch(`http://127.0.0.1:${fport}/api/wallet?address=${WALLET}&mode=live`)
    ).json()) as { mode: string; liveError: string; notice: string; result: { address: string } };
    assert.equal(fb.mode, "snapshot-fallback");
    assert.match(fb.liveError, /503/);
    assert.match(fb.notice, /NOT the requested wallet/);
    assert.equal(fb.result.address, example.address);
  } finally {
    failing.close();
  }
});

test("dashboard page carries the wallet lens view", () => {
  for (const needle of ["Wallet lens", "Score wallet", "walletAddress", "walletMode", "/api/wallet"]) {
    assert.ok(PAGE_HTML.includes(needle), `page missing: ${needle}`);
  }
});
