#!/usr/bin/env node
/**
 * GRAVEYARD phase-0 data spike.
 * Keyless GeckoTerminal + CoinGecko Analyst (via vault helper cg.py).
 * Every response is cached under spike/cache/ with a manifest entry
 * (endpoint, fetchedAt, status, count). Gentle pacing; stops on 429.
 * No API key ever touches this script: cg.py injects it via surrogate.
 */
import { execFile } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CACHE = path.join(HERE, "cache");
const SAMPLES = path.join(HERE, "samples");
const CG = path.join(process.env.HOME, "workspace/custom-connectors/custom.coingecko/bin/cg.py");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const manifest = [];
let stopped = false;

async function saveCache(name, endpoint, status, body) {
  const fetchedAt = new Date().toISOString();
  await writeFile(path.join(CACHE, `${name}.json`), JSON.stringify(body, null, 1));
  const count = Array.isArray(body?.data) ? body.data.length
    : Array.isArray(body?.data?.attributes?.ohlcv_list) ? body.data.attributes.ohlcv_list.length
    : null;
  manifest.push({ name, endpoint, fetchedAt, status, count });
  console.log(`[${status}] ${endpoint} -> ${count ?? "?"} records (${fetchedAt})`);
  return body;
}

async function keyless(name, p) {
  if (stopped) return null;
  const file = path.join(CACHE, `${name}.json`);
  if (existsSync(file)) { console.log(`[cache] ${name}`); return JSON.parse(await readFile(file, "utf8")); }
  await sleep(1300);
  const res = await fetch(`https://api.geckoterminal.com/api/v2${p}`, { headers: { accept: "application/json" } });
  if (res.status === 429) { stopped = true; manifest.push({ name, endpoint: p, fetchedAt: new Date().toISOString(), status: 429, count: null }); console.log(`[429] STOP ${p}`); return null; }
  const body = await res.json().catch(() => ({}));
  return saveCache(name, `GET api.geckoterminal.com/api/v2${p}`, res.status, body);
}

function cgCall(p, query) {
  return new Promise((resolve) => {
    execFile("python3", [CG, p, query], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      try { resolve(JSON.parse(stdout)); }
      catch { resolve({ http_status: 0, error_body: String(err?.message ?? stdout).slice(0, 300) }); }
    });
  });
}

async function pro(name, p, query = "") {
  if (stopped) return null;
  const file = path.join(CACHE, `${name}.json`);
  if (existsSync(file)) { console.log(`[cache] ${name}`); return JSON.parse(await readFile(file, "utf8")); }
  await sleep(350);
  const body = await cgCall(p, query);
  const status = body?.http_status ?? 200;
  if (status === 429) { stopped = true; manifest.push({ name, endpoint: `${p}?${query}`, fetchedAt: new Date().toISOString(), status: 429, count: null }); console.log(`[429] STOP ${p}`); return null; }
  return saveCache(name, `GET pro-api.coingecko.com/api/v3${p}${query ? "?" + query : ""}`, status, body);
}

const poolsOf = (b) => (b?.data ?? []).map((d) => ({
  address: d.attributes?.address,
  name: d.attributes?.name,
  created: d.attributes?.pool_created_at,
  reserve: Number(d.attributes?.reserve_in_usd ?? NaN),
  vol24: Number(d.attributes?.volume_usd?.h24 ?? NaN),
  trades24: (d.attributes?.transactions?.h24?.buys ?? 0) + (d.attributes?.transactions?.h24?.sells ?? 0),
  baseToken: String(d.relationships?.base_token?.data?.id ?? "").replace(/^solana_/, ""),
  dex: d.relationships?.dex?.data?.id,
}));

async function main() {
  await mkdir(CACHE, { recursive: true });
  await mkdir(SAMPLES, { recursive: true });
  const now = new Date();
  console.log(`Spike start ${now.toISOString()}`);

  // 1) Keyless baseline
  await keyless("keyless-new-pools-p1", "/networks/solana/new_pools?page=1");
  await keyless("keyless-trending-p1", "/networks/solana/trending_pools?page=1");

  // 2) Megafilter pagination depth (newest first)
  for (const page of [1, 50, 200]) {
    const b = await pro(`megafilter-desc-p${page}`, "/onchain/pools/megafilter", `networks=solana&sort=pool_created_at_desc&page=${page}`);
    const ps = poolsOf(b);
    if (ps.length) console.log(`  page ${page}: newest=${ps[0].created} oldest-on-page=${ps[ps.length - 1].created}`);
  }

  // 3) Historical cohort window: pools created 2026-11-07 (UTC) ± buffer.
  //    Age in hours at spike time; widen, then filter client-side by date.
  const target = Date.UTC(2026, 10, 7); // 2026-11-07T00:00Z
  const ageMaxH = Math.ceil((now.getTime() - target) / 3_600_000) + 2;
  const ageMinH = ageMaxH - 30;
  console.log(`Cohort window: pool_created_hour_min=${ageMinH} max=${ageMaxH} (target 2026-11-07)`);
  const cohortPools = [];
  for (let page = 1; page <= 25 && !stopped; page++) {
    const b = await pro(`megafilter-cohort-p${page}`, "/onchain/pools/megafilter",
      `networks=solana&sort=pool_created_at_desc&page=${page}&pool_created_hour_min=${ageMinH}&pool_created_hour_max=${ageMaxH}`);
    const ps = poolsOf(b);
    if (!ps.length) { console.log(`  cohort page ${page}: empty, stop`); break; }
    cohortPools.push(...ps);
    console.log(`  cohort page ${page}: ${ps.length} pools, ${ps[ps.length - 1].created} .. ${ps[0].created}`);
    if (ps.length < 20) break;
  }
  const onTarget = cohortPools.filter((p) => p.created?.startsWith("2026-11-07"));
  console.log(`Cohort candidates: ${cohortPools.length} in window, ${onTarget.length} created 2026-11-07`);
  await writeFile(path.join(CACHE, "cohort-candidates.json"), JSON.stringify({ fetchedAt: new Date().toISOString(), window: { ageMinH, ageMaxH }, pools: cohortPools }, null, 1));

  // 4) Dead vs alive picks from the cohort
  const sorted = [...onTarget].sort((a, b) => a.reserve - b.reserve);
  const dead = sorted.filter((p) => p.reserve < 100 || p.trades24 === 0).slice(0, 3);
  const alive = [...onTarget].sort((a, b) => b.reserve - a.reserve).filter((p) => p.reserve > 10_000).slice(0, 2);
  const picks = [...dead.map((p) => ({ ...p, pick: "dead" })), ...alive.map((p) => ({ ...p, pick: "alive" }))];
  console.log("Picks:", picks.map((p) => `${p.pick}:${p.name} reserve=$${p.reserve} trades24=${p.trades24}`).join(" | "));
  await writeFile(path.join(CACHE, "picks.json"), JSON.stringify(picks, null, 1));

  // 5) OHLCV proof (day + hour), trades, token info, top holders
  for (const p of picks) {
    await pro(`ohlcv-day-${p.address}`, `/onchain/networks/solana/pools/${p.address}/ohlcv/day`, "limit=1000&include_empty_intervals=false");
    if (p.pick === "dead") await pro(`ohlcv-hour-${p.address}`, `/onchain/networks/solana/pools/${p.address}/ohlcv/hour`, "limit=1000");
    await pro(`trades-${p.address}`, `/onchain/networks/solana/pools/${p.address}/trades`, "");
  }
  // before_timestamp paging proof on first alive pick
  if (alive[0]) {
    const before = Math.floor(Date.UTC(2026, 10, 20) / 1000);
    await pro(`ohlcv-day-paged-${alive[0].address}`, `/onchain/networks/solana/pools/${alive[0].address}/ohlcv/day`, `limit=1000&before_timestamp=${before}`);
  }
  for (const p of picks.slice(0, 3)) {
    await pro(`token-info-${p.baseToken}`, `/onchain/networks/solana/tokens/${p.baseToken}`, "");
    await pro(`top-holders-${p.baseToken}`, `/onchain/networks/solana/tokens/${p.baseToken}/top_holders`, "");
  }

  // 6) Keyless OHLCV comparison on first dead pick (fallback depth check)
  if (dead[0]) await keyless(`keyless-ohlcv-day-${dead[0].address}`, `/networks/solana/pools/${dead[0].address}/ohlcv/day?limit=1000`);

  await writeFile(path.join(HERE, "manifest.json"), JSON.stringify({ spikeRunAt: now.toISOString(), stoppedOn429: stopped, entries: manifest }, null, 1));
  console.log(`Spike done. stoppedOn429=${stopped} manifest entries=${manifest.length}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
