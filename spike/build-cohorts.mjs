#!/usr/bin/env node
/**
 * Phase 1 cohort builder: reconstructs Solana pool cohorts for creation
 * windows 2026-10-10, 2026-10-24, 2026-11-07, 2026-11-21 (UTC, exact date
 * filtered client-side from a ±1 day megafilter age window), fetches day
 * OHLCV for every member and token-info per unique base token. All raw
 * responses cached under spike/cache/ (gitignored). Gentle pacing; hard
 * stop on HTTP 429. Writes spike/cohorts-raw.json (pool metadata index)
 * for the snapshot builder.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(HERE, "cache");
const CG = path.join(process.env.HOME, "workspace/custom-connectors/custom.coingecko/bin/cg.py");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PACE_MS = 300;
const WINDOWS = ["2026-10-10", "2026-10-24", "2026-11-07", "2026-11-21"];
const DAY = 86_400;

let calls = 0;
function cgCall(p, query) {
  return new Promise((resolve) => {
    execFile("python3", [CG, p, query], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      calls++;
      try { resolve(JSON.parse(stdout)); }
      catch { resolve({ http_status: 0, raw: String(stdout).slice(0, 200) }); }
    });
  });
}

async function cached(name, p, query) {
  const file = path.join(CACHE, name);
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8"));
  await sleep(PACE_MS);
  const body = await cgCall(p, query);
  if (body?.http_status === 429) throw new Error(`429 on ${p} — hard stop`);
  if (body?.http_status) throw new Error(`HTTP ${body.http_status} on ${p}: ${JSON.stringify(body).slice(0, 300)}`);
  await writeFile(file, JSON.stringify(body));
  return body;
}

const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

function poolRow(p) {
  const a = p.attributes ?? {};
  const rel = p.relationships ?? {};
  const strip = (id) => (id ? String(id).replace(/^solana_/, "") : null);
  const tx = a.transactions?.h24 ?? {};
  return {
    address: a.address,
    name: a.name ?? null,
    dex: rel.dex?.data?.id ?? null,
    created: a.pool_created_at ?? null,
    baseToken: strip(rel.base_token?.data?.id),
    quoteToken: strip(rel.quote_token?.data?.id),
    priceUsd: num(a.base_token_price_usd),
    reserveUsd: num(a.reserve_in_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    trades24h: (tx.buys ?? 0) + (tx.sells ?? 0),
  };
}

async function fetchWindow(dateStr) {
  const start = Date.parse(`${dateStr}T00:00:00Z`) / 1000;
  const now = Math.floor(Date.now() / 1000);
  // Age window covering [date-1d, date+2d), widened 2h on each side.
  const hourMax = Math.ceil((now - (start - DAY)) / 3600) + 2;
  const hourMin = Math.max(0, Math.floor((now - (start + 2 * DAY)) / 3600) - 2);
  const pools = [];
  let page = 1;
  for (;;) {
    const q = `networks=solana&sort=pool_created_at_desc&pool_created_hour_min=${hourMin}&pool_created_hour_max=${hourMax}&page=${page}`;
    const body = await cached(`megafilter-${dateStr}-p${page}.json`, "/onchain/pools/megafilter", q);
    const rows = (body?.data ?? []).map(poolRow);
    pools.push(...rows);
    console.log(`[${dateStr}] page ${page}: ${rows.length} pools (total ${pools.length})`);
    if (rows.length < 20) break;
    page++;
    if (page > 200) throw new Error(`window ${dateStr} exceeded 200 pages — investigate`);
  }
  const cohort = pools.filter((p) => p.created?.startsWith(dateStr));
  const seen = new Set();
  const dedup = cohort.filter((p) => (seen.has(p.address) ? false : (seen.add(p.address), true)));
  console.log(`[${dateStr}] cohort exact-date pools: ${dedup.length} (window total ${pools.length}, pages ${page})`);
  return { dateStr, hourMin, hourMax, pages: page, windowTotal: pools.length, pools: dedup };
}

async function main() {
  await mkdir(CACHE, { recursive: true });
  const fetchedAt = new Date().toISOString();
  const index = { fetchedAt, windows: {} };

  for (const w of WINDOWS) {
    index.windows[w] = await fetchWindow(w);
  }

  // Bounded concurrency: 4 workers, each paced — peak ~4 calls/s, well
  // under the 500 RPM Analyst budget. Cache makes restarts lossless.
  async function poolMap(items, label, fn) {
    let done = 0;
    let idx = 0;
    async function worker() {
      while (idx < items.length) {
        const item = items[idx++];
        await fn(item);
        done++;
        if (done % 100 === 0) console.log(`[${label}] ${done}/${items.length} (calls so far ${calls})`);
      }
    }
    await Promise.all([worker(), worker(), worker(), worker()]);
    console.log(`[${label}] complete: ${items.length}`);
  }

  // Day OHLCV for every cohort member (cache reuse from phase 0).
  for (const w of WINDOWS) {
    await poolMap(index.windows[w].pools, `${w} OHLCV`, (p) =>
      cached(`ohlcv-day-${p.address}.json`, `/onchain/networks/solana/pools/${p.address}/ohlcv/day`, "limit=1000"));
  }

  // Token info per unique base token across all cohorts.
  const tokens = new Set();
  for (const w of WINDOWS) for (const p of index.windows[w].pools) if (p.baseToken) tokens.add(p.baseToken);
  await poolMap([...tokens], "token-info", (t) =>
    cached(`token-info-${t}.json`, `/onchain/networks/solana/tokens/${t}/info`, ""));

  // include_empty_intervals probe on one dead pool (phase-0 evidence pool ALT/SOL).
  const probe = await cached(
    "ohlcv-day-include-empty-9e4NaRkr.json",
    "/onchain/networks/solana/pools/9e4NaRkrcddfSyw7gteCkvi8Fnu3xo1YL7mM1CsrWgq8/ohlcv/day",
    "limit=1000&include_empty_intervals=true",
  ).catch(() => null);
  if (probe) {
    const rows = probe?.data?.attributes?.ohlcv_list ?? [];
    const zeroVol = rows.filter((r) => Number(r[5] ?? 0) === 0).length;
    console.log(`[probe] include_empty_intervals=true on dead pool: ${rows.length} rows, ${zeroVol} zero-volume`);
    index.includeEmptyIntervalsProbe = { rows: rows.length, zeroVolumeRows: zeroVol };
  }

  index.totalCalls = calls;
  await writeFile(path.join(HERE, "cohorts-raw.json"), JSON.stringify(index, null, 1));
  console.log(`DONE. Total live calls this run: ${calls}. Index: spike/cohorts-raw.json`);
}

main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });
