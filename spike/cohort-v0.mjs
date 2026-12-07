#!/usr/bin/env node
/**
 * Cohort v0 proof: pools created 2026-11-07 (UTC) on Solana, from the
 * megafilter age-window reconstruction. Fetches day OHLCV for every member
 * (cached), computes day-7/day-30 survival and a naive-rule biased-vs-honest
 * delta. Spike-grade: flat 1% round-trip cost, disclosed; the real
 * fee/slippage model lands 2026-12-10. Every number traces to cached files.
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
const DAY = 86_400;

function cgCall(p, query) {
  return new Promise((resolve) => {
    execFile("python3", [CG, p, query], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      try { resolve(JSON.parse(stdout)); }
      catch { resolve({ http_status: 0 }); }
    });
  });
}

async function ohlcvDay(address) {
  const file = path.join(CACHE, `ohlcv-day-${address}.json`);
  if (existsSync(file)) return JSON.parse(await readFile(file, "utf8"));
  await sleep(300);
  const body = await cgCall(`/onchain/networks/solana/pools/${address}/ohlcv/day`, "limit=1000");
  if (body?.http_status === 429) throw new Error("429 — stop");
  await writeFile(file, JSON.stringify(body, null, 1));
  return body;
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

async function main() {
  await mkdir(CACHE, { recursive: true });
  const cand = JSON.parse(await readFile(path.join(CACHE, "cohort-candidates.json"), "utf8"));
  const cohort = cand.pools.filter((p) => p.created?.startsWith("2026-11-07"));
  console.log(`Cohort 2026-11-07: ${cohort.length} pools. Fetching day OHLCV (cached where present)...`);

  const members = [];
  let fetched = 0;
  for (const p of cohort) {
    const body = await ohlcvDay(p.address);
    fetched++;
    if (fetched % 50 === 0) console.log(`  ${fetched}/${cohort.length}`);
    const rows = (body?.data?.attributes?.ohlcv_list ?? [])
      .map((r) => ({ t: Number(r[0]), o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5] ?? 0) }))
      .sort((a, b) => a.t - b.t);
    members.push({ pool: p, candles: rows });
  }

  const now = Math.floor(Date.now() / 1000);
  const created = (m) => Math.floor(Date.parse(m.pool.created) / 1000);
  const aliveAt = (m, day) => {
    if (!m.candles.length) return null;
    const target = created(m) + day * DAY;
    return m.candles.some((c) => c.t >= target - DAY && c.v > 0);
  };

  const noCandles = members.filter((m) => !m.candles.length);
  const diedDay0 = members.filter((m) => m.candles.length && m.candles[m.candles.length - 1].t - m.candles[0].t < DAY);
  const alive7 = members.filter((m) => aliveAt(m, 7) === true);
  const alive30 = members.filter((m) => aliveAt(m, 30) === true);
  const aliveNowLiq = members.filter((m) => (m.pool.reserve ?? 0) >= 1000 && m.pool.trades24 > 0);

  // Naive rule: enter at close of first candle on/after creation+1d (fallback: first candle),
  // exit at close of candle nearest creation+30d (fallback: last candle).
  // Unexitable = last candle is before creation+27d (no exit window near day 30).
  const COST = 0.01;
  const trades = [];
  for (const m of members) {
    if (!m.candles.length) continue;
    const c0 = created(m);
    const entry = m.candles.find((c) => c.t >= c0 + DAY) ?? m.candles[0];
    const exitTarget = c0 + 30 * DAY;
    const exit = [...m.candles].reverse().find((c) => c.t <= exitTarget + DAY) ?? m.candles[m.candles.length - 1];
    if (!entry || entry.c <= 0) continue;
    const last = m.candles[m.candles.length - 1];
    const exitable = last.t >= c0 + 27 * DAY;
    const gross = exit.c / entry.c - 1;
    trades.push({
      address: m.pool.address, name: m.pool.name, dex: m.pool.dex,
      reserveNow: m.pool.reserve, trades24Now: m.pool.trades24,
      entryT: entry.t, entryClose: entry.c, exitT: exit.t, exitClose: exit.c,
      exitable, grossPct: gross * 100, netPct: (gross - COST) * 100,
      aliveToday: (m.pool.reserve ?? 0) >= 1000 && m.pool.trades24 > 0,
    });
  }
  const summarize = (ts, ret) => ({
    n: ts.length,
    medianPct: median(ts.map(ret)),
    meanPct: mean(ts.map(ret)),
    winRate: ts.length ? ts.filter((t) => ret(t) > 0).length / ts.length : null,
  });
  const honestA = summarize(trades, (t) => t.netPct); // unexitable at last close
  const honestB = summarize(trades, (t) => (t.exitable ? t.netPct : -100)); // unexitable = total loss
  const biased = summarize(trades.filter((t) => t.aliveToday), (t) => t.netPct);

  const out = {
    cohortDate: "2026-11-07",
    computedAt: new Date().toISOString(),
    sources: {
      cohort: "GET /onchain/pools/megafilter?networks=solana&sort=pool_created_at_desc&pool_created_hour_min=703&pool_created_hour_max=733 (24 pages, cached megafilter-cohort-p*.json)",
      ohlcv: "GET /onchain/networks/solana/pools/{address}/ohlcv/day?limit=1000 (cached ohlcv-day-*.json)",
    },
    cohortSize: members.length,
    noCandles: noCandles.length,
    diedDay0: diedDay0.length,
    aliveDay7: { n: alive7.length, share: alive7.length / members.length },
    aliveDay30: { n: alive30.length, share: alive30.length / members.length },
    aliveNowLiquidity: { n: aliveNowLiq.length, share: aliveNowLiq.length / members.length, definition: "reserve >= $1000 and >=1 trade in last 24h at fetch time" },
    survivalDefinition: "Alive at day N = a daily candle with volume > 0 exists at/after creation+N days (1-day tolerance).",
    naiveRule: {
      description: "Enter at close of first candle on/after creation+1d; exit at close nearest creation+30d; flat 1% round-trip cost (spike-grade).",
      tradesEntered: trades.length,
      unexitable: trades.filter((t) => !t.exitable).length,
      honest_lastClose: honestA,
      honest_unexitableTotalLoss: honestB,
      biased_survivorsOnly: biased,
      biasDeltaMedianPct: biased.medianPct !== null && honestA.medianPct !== null ? biased.medianPct - honestA.medianPct : null,
    },
    trades,
  };
  await writeFile(path.join(HERE, "cohort-v0-results.json"), JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ ...out, trades: undefined }, null, 1));
}

main().catch((e) => { console.error(e.message); process.exit(1); });
