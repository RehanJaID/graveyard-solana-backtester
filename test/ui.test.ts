import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { parseRule, createAppServer, loadAppState, findRoot } from "../src/ui/server.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PAGE_HTML } from "../src/ui/page.js";

test("parseRule applies defaults and accepts explicit values", () => {
  const d = parseRule(new URLSearchParams(""));
  assert.equal(d.positionUsd, 100);
  assert.equal(d.exit.stopLossPct, null);
  const r = parseRule(new URLSearchParams("holdDays=14&positionUsd=1000&stopLossPct=50&requireMintRevoked=true"));
  assert.equal(r.exit.holdDays, 14);
  assert.equal(r.positionUsd, 1000);
  assert.equal(r.exit.stopLossPct, 50);
  assert.equal(r.entry.requireMintRevoked, true);
});

test("parseRule rejects out-of-range and non-numeric values", () => {
  assert.throws(() => parseRule(new URLSearchParams("positionUsd=-5")), /positionUsd/);
  assert.throws(() => parseRule(new URLSearchParams("holdDays=abc")), /holdDays/);
  assert.throws(() => parseRule(new URLSearchParams("maxImpactPct=100")), /maxImpactPct/);
});

test("findRoot resolves the project root from both src/ and dist/ layouts", () => {
  const here = path.dirname(fileURLToPath(import.meta.url)); // test/
  const root = findRoot(here);
  assert.ok(root.endsWith("graveyard"));
  // Simulated compiled layout: dist/src/ui must resolve to the same root.
  assert.equal(findRoot(path.join(root, "dist", "src", "ui")), root);
  assert.equal(findRoot(path.join(root, "src", "ui")), root);
});

test("dashboard page carries the required views and attribution", () => {
  for (const needle of ["Rule builder", "Biased vs honest", "Equity curve", "Decision log", "Data by CoinGecko API", "PDCA Check gate"]) {
    assert.ok(PAGE_HTML.includes(needle), `page missing: ${needle}`);
  }
});

test("API serves cohorts, validation gate numbers, and a backtest over snapshots", async () => {
  const state = await loadAppState();
  const server = createAppServer(state);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    const cohorts = (await (await fetch(`http://127.0.0.1:${port}/api/cohorts`)).json()) as { cohorts: unknown[] };
    assert.equal(cohorts.cohorts.length, 4);

    const validation = (await (await fetch(`http://127.0.0.1:${port}/api/validation`)).json()) as {
      heldOut14: { biasDelta: { biasedMinusHonestTotalLoss: { meanPct: number } } };
      trainPooled14: { biasDelta: { biasedMinusHonestTotalLoss: { meanPct: number } } };
    };
    assert.ok(Math.abs(validation.heldOut14.biasDelta.biasedMinusHonestTotalLoss.meanPct - 52.93761) < 1e-6);
    assert.ok(Math.abs(validation.trainPooled14.biasDelta.biasedMinusHonestTotalLoss.meanPct - 56.306868) < 1e-6);

    const bt = (await (await fetch(`http://127.0.0.1:${port}/api/backtest?cohort=2026-11-21&holdDays=14`)).json()) as {
      entered: number;
      cohortSize: number;
      trades: { provenance: { ohlcvEndpoint: string } }[];
      equityCurve: unknown[];
    };
    assert.equal(bt.entered, 838);
    assert.equal(bt.cohortSize, 961);
    assert.equal(bt.trades.length, 961);
    assert.ok(bt.equityCurve.length > 0);
    assert.ok(bt.trades.every((t) => t.provenance.ohlcvEndpoint.length > 0));

    const bad = await fetch(`http://127.0.0.1:${port}/api/backtest?cohort=2099-01-01`);
    assert.equal(bad.status, 400);
    const badRule = await fetch(`http://127.0.0.1:${port}/api/backtest?cohort=2026-11-21&positionUsd=-1`);
    assert.equal(badRule.status, 400);
  } finally {
    server.close();
  }
});
