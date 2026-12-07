#!/usr/bin/env node
/**
 * Builds committed snapshots from spike/cache + spike/cohorts-raw.json.
 * Trims every pool to the fields the backtester needs, segments pools
 * (launchpad / major / other), rounds candle numbers, and writes
 * snapshots/cohort-YYYY-MM-DD.json with full provenance. Deterministic:
 * pools sorted by address, fixed rounding.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const CACHE = path.join(HERE, "cache");
const OUT = path.join(ROOT, "snapshots");

const MAJOR_SYMBOLS = new Set([
  "SOL", "USDC", "USDT", "ETH", "WETH", "BTC", "WBTC", "ARB", "POL", "MATIC",
  "LINK", "UNI", "AAVE", "RAY", "ORCA", "JUP", "PYTH", "BONK", "WIF", "POPCAT",
  "JTO", "TNSR", "DRIFT", "KMNO", "HNT", "RENDER", "RNDR", "INJ", "SUI", "APT",
  "NEAR", "AVAX", "DOT", "ATOM", "LTC", "DOGE", "XRP", "ADA", "TRX", "PEPE",
  "SHIB", "FLOKI", "LDO", "MKR", "CRV", "SNX", "COMP", "SUSHI", "1INCH", "GRT",
  "SAND", "MANA", "AXS", "GALA", "APE", "ENS", "OP", "SEI", "TIA", "STRK",
]);
const LAUNCHPAD_DEXES = new Set([
  "pump-fun", "pumpswap", "raydium-launchlab", "bags-fm", "moonshot", "boop",
  "meteora-damm-v2", "launchlab", "believe", "jupiter-studio",
]);

const r = (x, dp = 6) => (x === null || x === undefined ? null : Math.round(Number(x) * 10 ** dp) / 10 ** dp);
const price = (x) => (x === null || x === undefined ? null : Number(Number(x).toPrecision(10)));

async function readCache(name) {
  const f = path.join(CACHE, name);
  if (!existsSync(f)) return null;
  return JSON.parse(await readFile(f, "utf8"));
}

function tokenTrim(info) {
  const a = info?.data?.attributes;
  if (!a) return null;
  const yn = (v) => (v === "yes" ? true : v === "no" ? false : null);
  return {
    symbol: a.symbol ?? null,
    mintAuthorityActive: yn(a.mint_authority),
    freezeAuthorityActive: yn(a.freeze_authority),
    gtScore: r(a.gt_score, 2),
    holdersCount: a.holders?.count ?? null,
    top10Pct: r(a.holders?.distribution_percentage?.top_10, 4),
    isHoneypot: a.is_honeypot === "yes" ? true : a.is_honeypot === "no" ? false : null,
    launchpad: a.launchpad_details ? "launchpad" : null,
    coingeckoCoinId: a.coingecko_coin_id ?? null,
  };
}

function segmentOf(pool, token) {
  const sym = (token?.symbol ?? "").toUpperCase();
  if (MAJOR_SYMBOLS.has(sym)) return "major";
  if (token?.coingeckoCoinId && (token.holdersCount ?? 0) >= 10_000) return "major";
  if (token?.launchpad) return "launchpad";
  if (LAUNCHPAD_DEXES.has(pool.dex)) return "launchpad";
  if ((pool.baseToken ?? "").endsWith("pump")) return "launchpad";
  return "other";
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const index = JSON.parse(await readFile(path.join(HERE, "cohorts-raw.json"), "utf8"));
  const summary = [];

  for (const [date, w] of Object.entries(index.windows)) {
    const pools = [];
    let noCandles = 0;
    for (const p of [...w.pools].sort((a, b) => a.address.localeCompare(b.address))) {
      const ohlcv = await readCache(`ohlcv-day-${p.address}.json`);
      const rows = (ohlcv?.data?.attributes?.ohlcv_list ?? [])
        .map((row) => [Number(row[0]), price(row[1]), price(row[2]), price(row[3]), price(row[4]), r(row[5], 4)])
        .filter((row) => row[4] > 0)
        .sort((a, b) => a[0] - b[0]);
      if (!rows.length) noCandles++;
      const token = p.baseToken ? tokenTrim(await readCache(`token-info-${p.baseToken}.json`)) : null;
      const { coingeckoCoinId, ...tokenOut } = token ?? {};
      pools.push({
        address: p.address,
        name: p.name,
        dex: p.dex,
        created: p.created,
        baseToken: p.baseToken,
        quoteToken: p.quoteToken,
        segment: segmentOf(p, token),
        reserveUsd: r(p.reserveUsd, 2),
        volume24hUsd: r(p.volume24hUsd, 2),
        trades24h: p.trades24h,
        fdvUsd: r(p.fdvUsd, 2),
        token: token ? tokenOut : null,
        candles: rows,
      });
    }
    const snap = {
      cohortDate: date,
      fetchedAt: index.fetchedAt,
      provenance: {
        cohortEndpoint: "/onchain/pools/megafilter",
        cohortQuery: `networks=solana&sort=pool_created_at_desc&pool_created_hour_min=${w.hourMin}&pool_created_hour_max=${w.hourMax} (${w.pages} pages, ${w.windowTotal} window pools, exact-date filtered)`,
        ohlcvEndpointTemplate: "/onchain/networks/solana/pools/{pool}/ohlcv/day?limit=1000",
        tokenInfoEndpointTemplate: "/onchain/networks/solana/tokens/{token}/info",
        source: "CoinGecko Pro API (Analyst hackathon key via Secure Vault helper)",
      },
      pools,
    };
    const file = path.join(OUT, `cohort-${date}.json`);
    const text = JSON.stringify(snap);
    await writeFile(file, text);
    const segs = pools.reduce((m, p) => ((m[p.segment] = (m[p.segment] ?? 0) + 1), m), {});
    summary.push({ date, pools: pools.length, noCandles, segs, bytes: text.length });
    console.log(`cohort-${date}.json: ${pools.length} pools, ${noCandles} without candles, segments ${JSON.stringify(segs)}, ${(text.length / 1048576).toFixed(2)} MiB`);
  }
  const total = summary.reduce((s, x) => s + x.bytes, 0);
  console.log(`Total snapshot size: ${(total / 1048576).toFixed(2)} MiB`);
  await writeFile(path.join(HERE, "snapshot-summary.json"), JSON.stringify({ builtAt: new Date().toISOString(), summary }, null, 1));
}

main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });
