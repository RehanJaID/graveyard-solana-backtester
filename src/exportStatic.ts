/**
 * Static preview export for GitHub Pages (docs/).
 *
 * Precomputes the snapshot API responses the dashboard needs — health,
 * cohorts, validation, the default-rule backtest for every cohort, the
 * preset backtests for the held-out cohort, and the wallet-lens example —
 * and injects a fetch shim that maps /api/* calls onto those files.
 * Anything outside the precomputed set (custom rules, live pools, live
 * wallet) returns a labeled error pointing at the local server; the static
 * preview never substitutes invented values.
 *
 * Run: npm run export-static   (writes docs/index.html + docs/api/*.json)
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { createAppServer, findRoot, loadAppState } from "./ui/server.js";
import { PAGE_HTML } from "./ui/page.js";
import { fileURLToPath } from "node:url";

const ROOT = findRoot(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, "docs");

/** Form defaults from page.ts — the only rule the static preview precomputes per cohort. */
const DEFAULT_PARAMS: Record<string, string> = {
  entryDay: "1",
  minEntryVolumeUsd: "0",
  requireMintRevoked: "false",
  holdDays: "14",
  exitWindowBeforeDays: "3",
  exitWindowAfterDays: "1",
  positionUsd: "100",
  feePctPerSide: "0.3",
  depthMultiple: "5",
  maxImpactPct: "50",
};

/** Preset variants precomputed for the held-out cohort only (page.ts presets). */
const HELD_OUT = "2026-11-21";
const PRESETS: Record<string, Record<string, string>> = {
  default30: { holdDays: "30" },
  stress: { positionUsd: "1000" },
  stoploss: { holdDays: "30", stopLossPct: "50" },
};

function shimScript(exampleAddress: string): string {
  const defaults = JSON.stringify(DEFAULT_PARAMS);
  return `<script>
/* Static preview shim: maps /api/* onto precomputed snapshot JSON in api/. */
(function(){
  var DEFAULTS=${defaults};
  var EXAMPLE=${JSON.stringify(exampleAddress)};
  var realFetch=window.fetch.bind(window);
  function jsonResponse(body,status){
    return Promise.resolve(new Response(JSON.stringify(body),{status:status||200,headers:{"content-type":"application/json"}}));
  }
  function staticError(what){
    return jsonResponse({error:"Static preview: "+what+" needs the local server (npm run dev). Snapshot views above remain fully available."},502);
  }
  window.fetch=function(input,init){
    var url=typeof input==="string"?input:(input&&input.url)||"";
    if(url.indexOf("/api/")!==0) return realFetch(input,init);
    var u=new URL(url,"http://static.preview");
    var p=u.searchParams;
    if(u.pathname==="/api/health") return realFetch("api/health.json");
    if(u.pathname==="/api/cohorts") return realFetch("api/cohorts.json");
    if(u.pathname==="/api/validation") return realFetch("api/validation.json");
    if(u.pathname==="/api/live") return staticError("live pools");
    if(u.pathname==="/api/backtest"){
      for(var k in DEFAULTS){
        var v=p.get(k);
        if(k==="holdDays"||k==="positionUsd") continue;
        if(v!==null&&v!==""&&v!==DEFAULTS[k]) return staticError("custom rule parameters");
      }
      if(p.get("stopLossPct")&&p.get("stopLossPct")!=="50") return staticError("custom stop-loss");
      if(p.get("volumeFloorUsd")) return staticError("custom volume floor");
      var cohort=p.get("cohort")||"${HELD_OUT}";
      var hold=p.get("holdDays")||"14", pos=p.get("positionUsd")||"100", sl=p.get("stopLossPct")||"";
      var variant="default";
      if(hold==="30"&&pos==="100"&&sl==="") variant="default30";
      else if(hold==="14"&&pos==="1000"&&sl==="") variant="stress";
      else if(hold==="30"&&pos==="100"&&sl==="50") variant="stoploss";
      else if(!(hold==="14"&&pos==="100"&&sl==="")) return staticError("this rule combination");
      if(variant!=="default"&&cohort!=="${HELD_OUT}") return staticError("preset rules for non-held-out cohorts");
      return realFetch("api/backtest-"+cohort+"-"+variant+".json");
    }
    if(u.pathname==="/api/wallet"){
      var mode=p.get("mode")||"snapshot";
      if(mode!=="snapshot") return staticError("live wallet scoring");
      if((p.get("feePctPerSide")||"0.3")!=="0.3"||(p.get("depthMultiple")||"5")!=="5"||(p.get("maxImpactPct")||"50")!=="50")
        return staticError("custom wallet cost parameters");
      if(p.get("address")!==EXAMPLE){
        return jsonResponse({mode:"snapshot",requestedAddress:p.get("address"),exampleAddress:EXAMPLE,result:null,
          notice:"Static preview scores only the committed example wallet (offline, no key). Run the local server in Live mode to score this address from public RPC data.",
          attribution:"Data by CoinGecko API"});
      }
      return realFetch("api/wallet-example.json");
    }
    return staticError(u.pathname);
  };
})();
</script>`;
}

const BANNER = `<div style="margin:12px 24px 0" class="callout"><strong>Static preview</strong> (GitHub Pages, committed snapshot, no key): gate verdict, default-rule backtests for every cohort, preset rules for the held-out cohort, and the wallet-lens example are precomputed. Custom rules, live pools, and live wallet scoring need the local server — clone the repo and run <code>npm install &amp;&amp; npm run dev</code>.</div>`;

async function main(): Promise<void> {
  const state = await loadAppState(ROOT);
  const server = createAppServer(state);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const port = (server.address() as AddressInfo).port;
  const get = async (p: string): Promise<unknown> => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`);
    if (!r.ok) throw new Error(`GET ${p} -> HTTP ${r.status}`);
    return r.json();
  };
  try {
    await mkdir(path.join(OUT, "api"), { recursive: true });
    const write = async (name: string, body: unknown) => {
      const text = JSON.stringify(body);
      await writeFile(path.join(OUT, "api", name), text);
      console.log(`docs/api/${name} ${text.length}B`);
    };
    const health = (await get("/api/health")) as { walletExampleAddress: string };
    await write("health.json", health);
    await write("cohorts.json", await get("/api/cohorts"));
    await write("validation.json", await get("/api/validation"));
    const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
    for (const snap of state.snapshots) {
      await write(
        `backtest-${snap.cohortDate}-default.json`,
        await get(`/api/backtest?${q({ cohort: snap.cohortDate, ...DEFAULT_PARAMS })}`),
      );
    }
    for (const [name, over] of Object.entries(PRESETS)) {
      await write(
        `backtest-${HELD_OUT}-${name}.json`,
        await get(`/api/backtest?${q({ cohort: HELD_OUT, ...DEFAULT_PARAMS, ...over })}`),
      );
    }
    await write(
      "wallet-example.json",
      await get(`/api/wallet?${q({ address: health.walletExampleAddress, mode: "snapshot" })}`),
    );
    const html = PAGE_HTML.replace("<main>", `${BANNER}\n<main>`).replace(
      "<script>\nconst $=",
      `${shimScript(health.walletExampleAddress)}\n<script>\nconst $=`,
    );
    if (!html.includes("Static preview shim") || !html.includes("Static preview</strong>")) {
      throw new Error("shim/banner injection failed — page.ts anchors changed");
    }
    await writeFile(path.join(OUT, "index.html"), html);
    console.log(`docs/index.html ${html.length}B`);
  } finally {
    server.close();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
