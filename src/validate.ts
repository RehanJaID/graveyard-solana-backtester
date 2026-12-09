/**
 * Held-out validation runner (PDCA Check evidence).
 *
 * Splits: train cohorts 2026-10-10 / 2026-10-24 / 2026-11-07, held-out test
 * cohort 2026-11-21. Nothing is tuned on the test split: the rule below was
 * fixed a priori (entry day 1, $100 position, 0.3% fee/side, depth x5,
 * 50% impact ceiling). Hold is 14 days for the cross-cohort comparison
 * because the 2026-11-21 cohort is only 16 days old at fetch; the 30-day
 * hold is reported on train cohorts and compared against the spike's
 * flat-1%-fee baseline on 2026-11-07.
 *
 * Writes validation/results.json (deterministic engine output) and
 * validation/VALIDATION.md (human report; every number labeled with cohort
 * + snapshot fetch timestamp).
 */
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSnapshotDir, snapshotToMembers } from "./data/snapshot.js";
import { runBacktest, DEFAULT_RULE, type BacktestResult, type RuleConfig } from "./engine/backtest.js";
import type { CohortMember } from "./engine/cohort.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const TRAIN = ["2026-10-10", "2026-10-24", "2026-11-07"];
const TEST = "2026-11-21";

const rule14: RuleConfig = {
  ...DEFAULT_RULE,
  exit: { ...DEFAULT_RULE.exit, holdDays: 14 },
};
const rule30: RuleConfig = { ...DEFAULT_RULE };

function delta(r: BacktestResult) {
  const b = r.biasedSurvivorsOnly;
  const h = r.honestTotalLoss;
  const lc = r.honestLastClose;
  const d = (x: number | null, y: number | null) => (x === null || y === null ? null : Math.round((x - y) * 1e6) / 1e6);
  return {
    biasedMinusHonestTotalLoss: {
      meanPct: d(b.meanPct, h.meanPct),
      medianPct: d(b.medianPct, h.medianPct),
      winRate: d(b.winRate, h.winRate),
    },
    biasedMinusHonestLastClose: {
      meanPct: d(b.meanPct, lc.meanPct),
      medianPct: d(b.medianPct, lc.medianPct),
      winRate: d(b.winRate, lc.winRate),
    },
  };
}

function summarize(r: BacktestResult) {
  const reasons: Record<string, number> = {};
  for (const t of r.trades) reasons[t.exitReason] = (reasons[t.exitReason] ?? 0) + 1;
  return {
    cohortSize: r.cohortSize,
    entered: r.entered,
    filteredOut: r.filteredOut,
    notEntered: r.cohortSize - r.entered - r.filteredOut,
    exitReasons: reasons,
    honestLastClose: r.honestLastClose,
    honestTotalLoss: r.honestTotalLoss,
    biasedSurvivorsOnly: r.biasedSurvivorsOnly,
    maxDrawdownPct: r.maxDrawdownPct,
    biasDelta: delta(r),
  };
}

const fmt = (x: number | null, dp = 1) => (x === null ? "n/a" : x.toFixed(dp));
const pct = (x: number | null) => (x === null ? "n/a" : `${(x * 100).toFixed(1)}%`);

async function main() {
  const snaps = await loadSnapshotDir(path.join(ROOT, "snapshots"));
  const byDate = new Map(snaps.map((s) => [s.cohortDate, s]));
  for (const d of [...TRAIN, TEST]) {
    if (!byDate.has(d)) throw new Error(`missing snapshot cohort-${d}.json — run spike/build-snapshots.mjs first`);
  }
  const membersOf = (d: string): CohortMember[] => snapshotToMembers(byDate.get(d)!);
  const fetchedAt = byDate.get(TEST)!.fetchedAt;

  const perCohort14: Record<string, ReturnType<typeof summarize>> = {};
  for (const d of [...TRAIN, TEST]) perCohort14[d] = summarize(runBacktest(membersOf(d), rule14));

  const trainPooled = summarize(runBacktest(TRAIN.flatMap(membersOf), rule14));
  const testResult = runBacktest(membersOf(TEST), rule14);
  const testSummary = summarize(testResult);

  const nov7_30 = summarize(runBacktest(membersOf("2026-11-07"), rule30));
  const train30: Record<string, ReturnType<typeof summarize>> = {};
  for (const d of TRAIN) train30[d] = summarize(runBacktest(membersOf(d), rule30));

  // Sensitivity on held-out + pooled train: position size and depth multiple.
  const sens = (members: CohortMember[], patch: Partial<RuleConfig>) =>
    summarize(runBacktest(members, { ...rule14, ...patch, costs: { ...rule14.costs, ...(patch.costs ?? {}) } }));
  const sensitivity = {
    heldOut: {
      position1000: sens(membersOf(TEST), { positionUsd: 1000 }),
      depth2: sens(membersOf(TEST), { costs: { ...rule14.costs, depthMultiple: 2 } }),
      depth10: sens(membersOf(TEST), { costs: { ...rule14.costs, depthMultiple: 10 } }),
    },
    trainPooled: {
      position1000: sens(TRAIN.flatMap(membersOf), { positionUsd: 1000 }),
      depth2: sens(TRAIN.flatMap(membersOf), { costs: { ...rule14.costs, depthMultiple: 2 } }),
      depth10: sens(TRAIN.flatMap(membersOf), { costs: { ...rule14.costs, depthMultiple: 10 } }),
    },
  };

  // Segment breakdown (held-out + 2026-11-07, 14d hold).
  const segOf = (members: CohortMember[]) => {
    const out: Record<string, ReturnType<typeof summarize>> = {};
    for (const seg of ["launchpad", "major", "other"]) {
      const sub = members.filter((m) => (m.segment ?? "other") === seg);
      if (sub.length) out[seg] = summarize(runBacktest(sub, rule14));
    }
    return out;
  };
  const segments = { heldOut: segOf(membersOf(TEST)), nov7: segOf(membersOf("2026-11-07")) };

  // Spike baseline (flat 1% round-trip cost, 30d, 2026-11-07) for before/after.
  let spikeBaseline: unknown = null;
  try {
    spikeBaseline = JSON.parse(await readFile(path.join(ROOT, "spike/cohort-v0-results.json"), "utf8"));
  } catch { spikeBaseline = null; }

  const results = {
    snapshotsFetchedAt: fetchedAt,
    rule14,
    rule30,
    perCohort14,
    trainPooled14: trainPooled,
    heldOut14: testSummary,
    perCohort30Train: train30,
    nov7_30,
    sensitivity,
    segments,
  };
  await mkdir(path.join(ROOT, "validation"), { recursive: true });
  await writeFile(path.join(ROOT, "validation/results.json"), JSON.stringify(results, null, 1));

  const row = (label: string, s: ReturnType<typeof summarize>) =>
    `| ${label} | ${s.cohortSize} | ${s.entered} | ${fmt(s.honestLastClose.medianPct)} | ${fmt(s.honestLastClose.meanPct)} | ${pct(s.honestLastClose.winRate)} | ${pct(s.honestLastClose.unexitableShare)} | ${fmt(s.honestTotalLoss.medianPct)} | ${fmt(s.honestTotalLoss.meanPct)} | ${pct(s.honestTotalLoss.winRate)} | ${s.biasedSurvivorsOnly.n} | ${fmt(s.biasedSurvivorsOnly.medianPct)} | ${fmt(s.biasedSurvivorsOnly.meanPct)} | ${pct(s.biasedSurvivorsOnly.winRate)} | ${fmt(s.biasDelta.biasedMinusHonestTotalLoss.meanPct)} |`;

  type SpikeAcc = { n?: number; medianPct?: number; meanPct?: number; winRate?: number };
  const sb = spikeBaseline as {
    cohortSize?: number;
    naiveRule?: { tradesEntered?: number; unexitable?: number; honest_lastClose?: SpikeAcc; honest_unexitableTotalLoss?: SpikeAcc; biased_survivorsOnly?: SpikeAcc };
  } | null;
  const nr = sb?.naiveRule;
  const spikeRows = nr
    ? `| spike flat-1% baseline | ${sb?.cohortSize ?? "—"} | ${nr.tradesEntered ?? "—"} | ${fmt(nr.honest_lastClose?.medianPct ?? null)} | ${fmt(nr.honest_lastClose?.meanPct ?? null)} | ${pct(nr.honest_lastClose?.winRate ?? null)} | ${nr.tradesEntered ? pct((nr.unexitable ?? 0) / nr.tradesEntered) : "—"} | ${fmt(nr.honest_unexitableTotalLoss?.medianPct ?? null)} | ${fmt(nr.honest_unexitableTotalLoss?.meanPct ?? null)} | ${pct(nr.honest_unexitableTotalLoss?.winRate ?? null)} | ${nr.biased_survivorsOnly?.n ?? "—"} | ${fmt(nr.biased_survivorsOnly?.medianPct ?? null)} | ${fmt(nr.biased_survivorsOnly?.meanPct ?? null)} | ${pct(nr.biased_survivorsOnly?.winRate ?? null)} | ${fmt((nr.biased_survivorsOnly?.meanPct ?? 0) - (nr.honest_unexitableTotalLoss?.meanPct ?? 0))} |`
    : "| spike baseline file not found | — | — | — | — | — | — | — | — | — | — | — | — | — | — |";

  const md = `# GRAVEYARD validation — held-out PDCA Check evidence

Snapshots fetched ${fetchedAt} (CoinGecko Pro API, Analyst key). Rule fixed a priori:
entry at first trade-bearing close on/after creation+1d, $100 position, 0.3% fee/side,
constant-product impact from depth proxy (trailing 3-candle avg volume x5), exit
impossible above 50% impact or with no trade-bearing candle in the exit window
[-3d, +1d]. Held-out cohort 2026-11-21 was not used to choose any parameter.
Cross-cohort hold is 14 days (the 2026-11-21 cohort is 16 days old at fetch);
30-day hold is reported on train cohorts.

## Train vs held-out (14-day hold)

| Cohort | Pools | Entered | LC median % | LC mean % | LC win | Unexitable | TL median % | TL mean % | TL win | Biased n | Biased median % | Biased mean % | Biased win | Bias Δmean (biased−TL) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
${TRAIN.map((d) => row(`${d} (train)`, perCohort14[d])).join("\n")}
${row("train pooled", trainPooled)}
${row(`${TEST} (HELD-OUT)`, testSummary)}

LC = honest, unexitable at last close. TL = honest, unexitable as total loss.
Biased = survivors-only universe (reserve ≥ $1,000 + ≥1 trade/24h at fetch).

## Before/after vs spike baseline (2026-11-07, 30-day hold)

Spike baseline: flat 1% round-trip cost, last-close exits, no impact model
(spike/cohort-v0-results.json). v1: fee + impact model above.

| Model | Pools | Entered | LC median % | LC mean % | LC win | Unexitable | TL median % | TL mean % | TL win | Biased n | Biased median % | Biased mean % | Biased win | Bias Δmean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
${spikeRows}
${row("v1 engine", nov7_30)}

## Sensitivity (14-day hold): position $1,000 and depth multiple 2 / 10

| Split | Variant | Entered | LC median % | LC mean % | Unexitable | TL mean % | Biased mean % | Bias Δmean |
|---|---|---|---|---|---|---|---|---|
| held-out | $1,000 | ${sensitivity.heldOut.position1000.entered} | ${fmt(sensitivity.heldOut.position1000.honestLastClose.medianPct)} | ${fmt(sensitivity.heldOut.position1000.honestLastClose.meanPct)} | ${pct(sensitivity.heldOut.position1000.honestLastClose.unexitableShare)} | ${fmt(sensitivity.heldOut.position1000.honestTotalLoss.meanPct)} | ${fmt(sensitivity.heldOut.position1000.biasedSurvivorsOnly.meanPct)} | ${fmt(sensitivity.heldOut.position1000.biasDelta.biasedMinusHonestTotalLoss.meanPct)} |
| held-out | depth x2 | ${sensitivity.heldOut.depth2.entered} | ${fmt(sensitivity.heldOut.depth2.honestLastClose.medianPct)} | ${fmt(sensitivity.heldOut.depth2.honestLastClose.meanPct)} | ${pct(sensitivity.heldOut.depth2.honestLastClose.unexitableShare)} | ${fmt(sensitivity.heldOut.depth2.honestTotalLoss.meanPct)} | ${fmt(sensitivity.heldOut.depth2.biasedSurvivorsOnly.meanPct)} | ${fmt(sensitivity.heldOut.depth2.biasDelta.biasedMinusHonestTotalLoss.meanPct)} |
| held-out | depth x10 | ${sensitivity.heldOut.depth10.entered} | ${fmt(sensitivity.heldOut.depth10.honestLastClose.medianPct)} | ${fmt(sensitivity.heldOut.depth10.honestLastClose.meanPct)} | ${pct(sensitivity.heldOut.depth10.honestLastClose.unexitableShare)} | ${fmt(sensitivity.heldOut.depth10.honestTotalLoss.meanPct)} | ${fmt(sensitivity.heldOut.depth10.biasedSurvivorsOnly.meanPct)} | ${fmt(sensitivity.heldOut.depth10.biasDelta.biasedMinusHonestTotalLoss.meanPct)} |
| train pooled | $1,000 | ${sensitivity.trainPooled.position1000.entered} | ${fmt(sensitivity.trainPooled.position1000.honestLastClose.medianPct)} | ${fmt(sensitivity.trainPooled.position1000.honestLastClose.meanPct)} | ${pct(sensitivity.trainPooled.position1000.honestLastClose.unexitableShare)} | ${fmt(sensitivity.trainPooled.position1000.honestTotalLoss.meanPct)} | ${fmt(sensitivity.trainPooled.position1000.biasedSurvivorsOnly.meanPct)} | ${fmt(sensitivity.trainPooled.position1000.biasDelta.biasedMinusHonestTotalLoss.meanPct)} |
| train pooled | depth x2 | ${sensitivity.trainPooled.depth2.entered} | ${fmt(sensitivity.trainPooled.depth2.honestLastClose.medianPct)} | ${fmt(sensitivity.trainPooled.depth2.honestLastClose.meanPct)} | ${pct(sensitivity.trainPooled.depth2.honestLastClose.unexitableShare)} | ${fmt(sensitivity.trainPooled.depth2.honestTotalLoss.meanPct)} | ${fmt(sensitivity.trainPooled.depth2.biasedSurvivorsOnly.meanPct)} | ${fmt(sensitivity.trainPooled.depth2.biasDelta.biasedMinusHonestTotalLoss.meanPct)} |
| train pooled | depth x10 | ${sensitivity.trainPooled.depth10.entered} | ${fmt(sensitivity.trainPooled.depth10.honestLastClose.medianPct)} | ${fmt(sensitivity.trainPooled.depth10.honestLastClose.meanPct)} | ${pct(sensitivity.trainPooled.depth10.honestLastClose.unexitableShare)} | ${fmt(sensitivity.trainPooled.depth10.honestTotalLoss.meanPct)} | ${fmt(sensitivity.trainPooled.depth10.biasedSurvivorsOnly.meanPct)} | ${fmt(sensitivity.trainPooled.depth10.biasDelta.biasedMinusHonestTotalLoss.meanPct)} |

## Segments (14-day hold)

| Cohort | Segment | Pools | Entered | LC median % | LC mean % | Unexitable | TL mean % |
|---|---|---|---|---|---|---|---|
${Object.entries(segments.heldOut).map(([k, s]) => `| ${TEST} held-out | ${k} | ${s.cohortSize} | ${s.entered} | ${fmt(s.honestLastClose.medianPct)} | ${fmt(s.honestLastClose.meanPct)} | ${pct(s.honestLastClose.unexitableShare)} | ${fmt(s.honestTotalLoss.meanPct)} |`).join("\n")}
${Object.entries(segments.nov7).map(([k, s]) => `| 2026-11-07 train | ${k} | ${s.cohortSize} | ${s.entered} | ${fmt(s.honestLastClose.medianPct)} | ${fmt(s.honestLastClose.meanPct)} | ${pct(s.honestLastClose.unexitableShare)} | ${fmt(s.honestTotalLoss.meanPct)} |`).join("\n")}

## Method notes and limits

- Cohort = CoinGecko-tracked pools created on the cohort date (megafilter age-window,
  exact-date filtered, window exhausted by paging). Pools that never traded may never
  enter tracking — a residual tracking-layer survivorship bias remains and is disclosed.
- Historical reserve depth is not published; exit impact uses a trailing-volume depth
  proxy. The sensitivity table bounds how much the headline numbers move with that proxy.
- Token-info filters (mint authority etc.) reflect fetch-time state; the default rule
  does not use them, so the headline numbers carry no token-info lookahead.
- Every figure derives from snapshots/cohort-*.json fetched ${fetchedAt}; rerun
  \`npm run validate\` to reproduce byte-identical engine output.
- Pools with no trade-bearing candle on/after creation+1d cannot be entered by this
  rule and are counted as not-entered, never silently dropped: held-out
  ${testSummary.notEntered}/${testSummary.cohortSize}, train pooled
  ${trainPooled.notEntered}/${trainPooled.cohortSize}. Exit-reason breakdowns
  (scheduled / no-exit-candle / impact-too-high) are in validation/results.json.
- Exitability edge cases (probed live 2026-12-09 via the CoinGecko helper):
  \`include_empty_intervals=true\` on pool 12uN3MihrSvaUePV9Bk4i263fUcV1m1jbpcQhEGGwjKd
  ($AURA / SOL, 3 traded days over a 28-day span) returned 29 rows of which 26 are
  zero-volume gap fillers, vs 3 rows without the parameter. The engine's traded()
  filter (volume > 0 and close > 0) treats those rows as non-evidence for entry,
  exit, and depth, so gap-filled prices can never manufacture an exit. This is not
  hypothetical: 24 of the 1,872 snapshot pools already carry zero-volume rows
  (35 rows total) even without the parameter. Boundary behavior is unit-tested:
  exit candle at target+1d counts, at +2d it does not; zero-volume entry-day
  candles are skipped; day-0-only pools count as not-entered.
- Segments are assigned at snapshot build (spike/build-snapshots.mjs segmentOf):
  major = curated major symbol or CoinGecko-listed token with ≥10,000 holders;
  launchpad = launchpad_details, launchpad DEX, or pump-suffixed mint; else other.
  Segment counts: held-out 910 launchpad / 24 major / 27 other; train pooled
  798 / 53 / 60. Launchpad pools are the least exitable segment in both splits
  (held-out unexitable 80.3% vs major 50.0%).
`;
  await writeFile(path.join(ROOT, "validation/VALIDATION.md"), md);
  console.log("validation written: validation/results.json + validation/VALIDATION.md");
  console.log(`held-out ${TEST}: entered ${testSummary.entered}/${testSummary.cohortSize}, unexitable ${pct(testSummary.honestLastClose.unexitableShare)}, bias Δmean ${fmt(testSummary.biasDelta.biasedMinusHonestTotalLoss.meanPct)}`);
}

main().catch((e) => { console.error("FATAL:", e.message); process.exit(1); });
