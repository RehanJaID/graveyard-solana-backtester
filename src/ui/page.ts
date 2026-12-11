/**
 * Dashboard page (single-file HTML/CSS/JS, no external assets so the demo
 * runs offline). Views: PDCA gate verdict, rule builder, biased-vs-honest
 * comparison, equity curve, exit-reason breakdown, decision log, live mode.
 * Every figure is labeled with its cohort + snapshot fetch timestamp.
 */
export const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GRAVEYARD — Survivorship-Free Solana DEX Backtester</title>
<style>
  :root{--bg:#0d1117;--card:#161b22;--line:#30363d;--text:#e6edf3;--muted:#9aa7b4;--accent:#3fb68b;--warn:#e3b341;--bad:#f47067;--link:#58a6ff}
  *{box-sizing:border-box} body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  header{padding:20px 24px 8px} h1{margin:0;font-size:26px;letter-spacing:.04em} h2{font-size:18px;margin:0 0 10px} h3{font-size:15px;margin:14px 0 6px}
  .sub{color:var(--muted);max-width:900px} main{padding:12px 24px 40px;display:grid;gap:16px;max-width:1240px;margin:0 auto}
  .card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px}
  .grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px}
  .kpi{font-size:28px;font-weight:700} .label{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
  .pos{color:var(--accent)} .neg{color:var(--bad)} .warn{color:var(--warn)}
  table{width:100%;border-collapse:collapse;font-size:13px} th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:right;white-space:nowrap}
  th:first-child,td:first-child{text-align:left} th{color:var(--muted);font-weight:600}
  .scroll{overflow:auto;max-height:460px}
  form.rule{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
  label.f{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}
  input,select{background:#0d1117;color:var(--text);border:1px solid var(--line);border-radius:6px;padding:7px 8px;font-size:14px}
  button{background:var(--accent);color:#06281c;border:0;border-radius:6px;padding:9px 16px;font-weight:700;cursor:pointer}
  button.ghost{background:transparent;color:var(--link);border:1px solid var(--line);font-weight:600}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center} .muted{color:var(--muted)} .small{font-size:12px}
  a{color:var(--link)} .badge{display:inline-block;padding:2px 8px;border-radius:99px;border:1px solid var(--line);font-size:12px}
  .badge.go{border-color:var(--accent);color:var(--accent)} .badge.bad{border-color:var(--bad);color:var(--bad)}
  .bar{height:10px;background:#0d1117;border:1px solid var(--line);border-radius:5px;overflow:hidden}.bar>i{display:block;height:100%;background:var(--warn)}
  ul{margin:6px 0;padding-left:18px} code{background:#0d1117;padding:1px 5px;border-radius:4px}
  .callout{border-left:3px solid var(--warn);padding:8px 12px;background:#0d1117;border-radius:0 8px 8px 0}
</style>
</head>
<body>
<header>
  <h1>GRAVEYARD</h1>
  <p class="sub">Survivorship-free Solana DEX backtester. Historical cohorts include the pools that died,
  so the biased number and the honest number can be shown side by side — including the share of
  positions that became impossible to exit. <span class="badge go">PDCA gate 2026-12-10: GO — Trading framing</span></p>
  <p class="small muted">Data by CoinGecko API · Snapshot mode works offline with no key · <span id="snapInfo">loading cohorts…</span></p>
</header>
<main>
  <section class="card" id="gateCard">
    <h2>PDCA Check gate — train vs held-out (14-day hold, rule fixed a priori)</h2>
    <div id="gateBody" class="muted">Loading validation…</div>
  </section>

  <section class="card">
    <h2>Rule builder</h2>
    <div class="row" style="margin-bottom:10px">
      <button type="button" class="ghost" data-preset="validation">Validation rule (14d)</button>
      <button type="button" class="ghost" data-preset="default30">Default (30d)</button>
      <button type="button" class="ghost" data-preset="stress">Stress: $1,000 position</button>
      <button type="button" class="ghost" data-preset="stoploss">Stop-loss −50%</button>
    </div>
    <form class="rule" id="ruleForm">
      <label class="f">Cohort (pool creation date)<select id="cohort"></select></label>
      <label class="f">Entry day (creation +Nd)<input id="entryDay" type="number" min="0" max="30" step="1" value="1"></label>
      <label class="f">Min entry volume USD<input id="minEntryVolumeUsd" type="number" min="0" step="any" value="0"></label>
      <label class="f">Require mint revoked (lookahead!)<select id="requireMintRevoked"><option value="false">No</option><option value="true">Yes</option></select></label>
      <label class="f">Hold days<input id="holdDays" type="number" min="1" max="90" step="1" value="14"></label>
      <label class="f">Exit window −Nd<input id="exitWindowBeforeDays" type="number" min="0" max="14" step="1" value="3"></label>
      <label class="f">Exit window +Nd<input id="exitWindowAfterDays" type="number" min="0" max="14" step="1" value="1"></label>
      <label class="f">Stop-loss % (blank = off)<input id="stopLossPct" type="number" min="1" max="99" step="any" placeholder="off"></label>
      <label class="f">Volume floor USD (blank = off)<input id="volumeFloorUsd" type="number" min="0" step="any" placeholder="off"></label>
      <label class="f">Position USD<input id="positionUsd" type="number" min="1" step="any" value="100"></label>
      <label class="f">Fee % / side<input id="feePctPerSide" type="number" min="0" max="10" step="any" value="0.3"></label>
      <label class="f">Depth multiple (proxy)<input id="depthMultiple" type="number" min="0.1" step="any" value="5"></label>
      <label class="f">Max exit impact %<input id="maxImpactPct" type="number" min="1" max="99" step="any" value="50"></label>
      <label class="f">&nbsp;<button type="submit" id="runBtn">Run backtest</button></label>
    </form>
    <p class="small muted">Fee and slippage assumptions are part of the rule and are printed with every result below.
    Depth uses a trailing-volume proxy (historical reserve is not published) — change the multiple to see the sensitivity live.</p>
  </section>

  <section class="card" id="resultCard">
    <h2>Biased vs honest</h2>
    <div id="resultBody" class="muted">Run a backtest to see the three accountings side by side.</div>
  </section>

  <section class="card" id="curveCard">
    <h2>Equity curve (equal-weight, honest last-close marks)</h2>
    <div id="curveBody" class="muted">No run yet.</div>
  </section>

  <section class="card" id="logCard">
    <h2>Decision log</h2>
    <div class="row" style="margin-bottom:8px">
      <select id="reasonFilter"><option value="">All exit reasons</option></select>
      <input id="logSearch" type="search" placeholder="Search pool name / address">
      <label class="small"><input type="checkbox" id="onlyEntered" checked> Entered only</label>
      <button type="button" class="ghost" id="memoBtn">Export risk memo (JSON)</button>
    </div>
    <div id="logBody" class="muted">No run yet.</div>
  </section>

  <section class="card">
    <h2>Live mode — today's new Solana pools (keyless GeckoTerminal)</h2>
    <p class="small muted">On-demand only. Exit impact is a constant-product estimate from current reserve
    (quote reserve ≈ reserve/2): impact = 1 − Rq/(Rq+V). If the fetch fails, the error is shown — no values are substituted.</p>
    <button type="button" id="liveBtn">Fetch new pools</button>
    <div id="liveBody" style="margin-top:10px" class="muted">Not fetched yet.</div>
  </section>

  <section class="card" id="walletCard">
    <h2>Wallet lens — can this wallet actually exit?</h2>
    <p class="small muted">Paste a Solana wallet address. Every token it holds is scored with the same
    validated exit-cost model as the backtest above (fee + constant-product impact from the depth proxy;
    fee/depth/ceiling follow the rule builder). <strong>Score = % of the position's marked value the model
    says survives an exit</strong>; unexitable holdings score 0. Read-only public data — no signature,
    no transaction, no wallet connection. Data by CoinGecko API.</p>
    <form class="rule" id="walletForm">
      <label class="f" style="grid-column:span 2">Wallet address (base58)<input id="walletAddress" type="text" spellcheck="false" placeholder="loading example…"></label>
      <label class="f">Mode<select id="walletMode"><option value="snapshot">Snapshot example (offline, no key)</option><option value="live">Live (public RPC + keyless pools)</option></select></label>
      <label class="f">&nbsp;<button type="submit" id="walletBtn">Score wallet</button></label>
    </form>
    <div id="walletBody" style="margin-top:10px" class="muted">Scoring the committed example wallet…</div>
  </section>

  <section class="card">
    <h2>Limitations (read before believing any number)</h2>
    <ul class="small">
      <li>Cohorts contain every CoinGecko-<em>tracked</em> pool created in the window, including dead ones. Pools that never traded may never enter tracking — a residual tracking-layer survivorship bias remains and is disclosed.</li>
      <li>Historical reserve depth is not published; exit impact uses a trailing-volume depth proxy. Validation bounds the headline numbers across multiples 2 / 5 / 10 and positions $100 / $1,000.</li>
      <li>Zero-volume OHLCV rows (<code>include_empty_intervals</code>) are treated as non-evidence: they can never manufacture an entry or an exit.</li>
      <li>Token-info filters (mint authority) reflect fetch-time state; enabling them carries a disclosed lookahead. The default rule does not use them.</li>
      <li>Wallet lens reads public holdings and public pool data only — it never asks for a signature or a private key. Scores inherit the depth-proxy approximation above; a mint with no snapshot pool scores "no-pool" in snapshot mode, quote-side holdings without an offline price score "quote-unpriced", and live-mode failures fall back to the labeled example instead of inventing values.</li>
      <li>Past cohort behavior does not predict future returns. This tool measures backtest bias and exit risk; it is not financial advice.</li>
    </ul>
  </section>
</main>
<script>
const $=id=>document.getElementById(id);
const fmt=(x,dp=1)=>x===null||x===undefined?"n/a":Number(x).toFixed(dp);
const pct=x=>x===null||x===undefined?"n/a":(x*100).toFixed(1)+"%";
const cls=x=>x===null||x===undefined?"":(x>0?"pos":(x<0?"neg":""));
const esc=s=>String(s??"").replace(/&amp;/g,"&").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
let lastResult=null, logShown=100;

async function loadCohorts(){
  const r=await fetch("/api/cohorts"); const d=await r.json();
  $("cohort").innerHTML=d.cohorts.map(c=>'<option value="'+c.cohortDate+'">'+c.cohortDate+" ("+c.pools+" pools)</option>").join("");
  $("cohort").value="2026-11-21";
  const first=d.cohorts[0];
  $("snapInfo").textContent="Snapshots fetched "+first.fetchedAt+" · "+d.cohorts.map(c=>c.cohortDate+": "+c.pools).join(" · ");
}
async function loadGate(){
  try{
    const r=await fetch("/api/validation"); if(!r.ok) throw new Error("validation unavailable");
    const v=await r.json(); const t=v.trainPooled14, h=v.heldOut14;
    const row=(label,s)=>"<tr><td>"+label+"</td><td>"+s.cohortSize+"</td><td>"+s.entered+"</td><td>"+fmt(s.honestLastClose.medianPct)+"</td><td>"+fmt(s.honestLastClose.meanPct)+"</td><td>"+pct(s.honestLastClose.unexitableShare)+"</td><td>"+fmt(s.honestTotalLoss.meanPct)+"</td><td>"+s.biasedSurvivorsOnly.n+"</td><td>"+fmt(s.biasedSurvivorsOnly.meanPct)+"</td><td><strong>"+fmt(s.biasDelta.biasedMinusHonestTotalLoss.meanPct)+"</strong></td></tr>";
    const per=Object.entries(v.perCohort14).map(([d,s])=>row(d+(d==="2026-11-21"?" (HELD-OUT)":" (train)"),s)).join("");
    const sens=v.sensitivity.heldOut;
    $("gateBody").innerHTML=
      '<div class="callout"><strong>Verdict: GO — Trading framing stands.</strong> Held-out bias Δmean '+
      fmt(h.biasDelta.biasedMinusHonestTotalLoss.meanPct)+' pts vs train pooled '+fmt(t.biasDelta.biasedMinusHonestTotalLoss.meanPct)+
      ' (inside the train per-cohort range); unexitable share rises out-of-sample ('+pct(t.honestLastClose.unexitableShare)+' → '+pct(h.honestLastClose.unexitableShare)+
      '), so the bias channel replicates instead of collapsing. Sensitivity on held-out: Δ '+fmt(sens.depth10.biasDelta.biasedMinusHonestTotalLoss.meanPct)+'–'+fmt(sens.depth2.biasDelta.biasedMinusHonestTotalLoss.meanPct)+' across depth ×2–×10.</div>'+
      '<div class="scroll"><table><thead><tr><th>Cohort</th><th>Pools</th><th>Entered</th><th>Honest LC median %</th><th>Honest LC mean %</th><th>Unexitable</th><th>Honest TL mean %</th><th>Biased n</th><th>Biased mean %</th><th>Bias Δmean (biased−TL)</th></tr></thead><tbody>'+
      per+row("train pooled",t)+'</tbody></table></div>'+
      '<p class="small muted">LC = unexitable valued at last close · TL = unexitable as total loss · Biased = survivors-only universe (reserve ≥ $1,000 + ≥1 trade/24h at fetch). '+
      'Note: against LC accounting the biased mean can look <em>worse</em> (held-out Δ '+fmt(h.biasDelta.biasedMinusHonestLastClose.meanPct)+') because dead pools stop near entry while survivors keep bleeding — the bias bites through positions that cannot be exited at all. Snapshots fetched '+esc(v.snapshotsFetchedAt)+'.</p>';
  }catch(e){ $("gateBody").textContent="Validation file unavailable — run: npm run validate"; }
}
function ruleParams(){
  const p=new URLSearchParams();
  for(const id of ["cohort","entryDay","minEntryVolumeUsd","requireMintRevoked","holdDays","exitWindowBeforeDays","exitWindowAfterDays","stopLossPct","volumeFloorUsd","positionUsd","feePctPerSide","depthMultiple","maxImpactPct"]){
    const v=$(id).value; if(v!=="") p.set(id,v);
  }
  return p;
}
async function runBacktest(ev){
  if(ev) ev.preventDefault();
  $("runBtn").disabled=true; $("resultBody").textContent="Running…";
  try{
    const r=await fetch("/api/backtest?"+ruleParams().toString());
    const d=await r.json(); if(!r.ok) throw new Error(d.error||"run failed");
    lastResult=d; logShown=100; renderResult(d); renderCurve(d); renderLog();
  }catch(e){ $("resultBody").innerHTML='<span class="neg">'+esc(e.message)+"</span>"; }
  $("runBtn").disabled=false;
}
function statsRow(label,s,note){
  return "<tr><td><strong>"+label+"</strong><br><span class='small muted'>"+note+"</span></td><td>"+s.n+"</td><td class='"+cls(s.meanPct)+"'>"+fmt(s.meanPct)+"</td><td class='"+cls(s.medianPct)+"'>"+fmt(s.medianPct)+"</td><td>"+pct(s.winRate)+"</td><td>"+pct(s.unexitableShare)+"</td></tr>";
}
function renderResult(d){
  const reasons=Object.entries(d.exitReasons).sort((a,b)=>b[1]-a[1]);
  const maxR=Math.max(...reasons.map(r=>r[1]),1);
  $("resultBody").innerHTML=
    '<p class="small muted">Cohort <strong>'+esc(d.cohort)+'</strong> · snapshot fetched '+esc(d.fetchedAt)+' · entered '+d.entered+" / "+d.cohortSize+
    " · filtered "+d.filteredOut+" · not entered (no entry candle, counted never dropped) "+d.notEntered+" · max drawdown "+fmt(d.maxDrawdownPct)+"%</p>"+
    '<div class="grid3">'+
    '<div class="card"><div class="label">Unexitable share</div><div class="kpi warn">'+pct(d.honestLastClose.unexitableShare)+'</div><div class="small muted">of entered positions could not be exited under this rule</div></div>'+
    '<div class="card"><div class="label">Bias Δmean vs total-loss</div><div class="kpi '+(d.biasDeltas.biasedMinusHonestTotalLossMeanPct>0?"neg":"")+'">'+fmt(d.biasDeltas.biasedMinusHonestTotalLossMeanPct)+' pts</div><div class="small muted">how much a survivors-only backtest overstates the mean</div></div>'+
    '<div class="card"><div class="label">Bias Δmean vs last-close</div><div class="kpi">'+fmt(d.biasDeltas.biasedMinusHonestLastCloseMeanPct)+' pts</div><div class="small muted">can be negative: dead pools stop near entry, survivors keep bleeding</div></div></div>'+
    '<div class="scroll"><table><thead><tr><th>Accounting</th><th>n</th><th>Mean %</th><th>Median %</th><th>Win rate</th><th>Unexitable</th></tr></thead><tbody>'+
    statsRow("Honest — total loss",d.honestTotalLoss,"full cohort incl. dead pools; unexitable = −100%")+
    statsRow("Honest — last close",d.honestLastClose,"full cohort; unexitable valued at last traded close")+
    statsRow("Biased — survivors only",d.biasedSurvivorsOnly,"only pools alive at fetch (reserve ≥ $1,000 + ≥1 trade/24h)")+
    "</tbody></table></div>"+
    "<h3>Exit reasons</h3>"+reasons.map(([k,v])=>'<div class="row small"><span style="min-width:190px">'+esc(k)+'</span><span class="bar" style="flex:1"><i style="width:'+(v/maxR*100)+'%"></i></span><span>'+v+"</span></div>").join("")+
    "<h3>Assumptions</h3><ul class='small'>"+d.assumptions.map(a=>"<li>"+esc(a)+"</li>").join("")+"</ul>";
  const sel=$("reasonFilter"); const cur=sel.value;
  sel.innerHTML='<option value="">All exit reasons</option>'+reasons.map(([k])=>'<option value="'+esc(k)+'">'+esc(k)+"</option>").join("");
  sel.value=cur;
}
function renderCurve(d){
  const pts=d.equityCurve; if(!pts.length){ $("curveBody").textContent="No entered positions — no curve."; return; }
  const W=900,H=260,P=36; const vals=pts.map(p=>p.value); const min=Math.min(...vals,1), max=Math.max(...vals,1);
  const x=i=>P+(W-2*P)*i/(pts.length-1||1), y=v=>H-P-(H-2*P)*(v-min)/((max-min)||1);
  const line=pts.map((p,i)=>(i?"L":"M")+x(i).toFixed(1)+","+y(p.value).toFixed(1)).join(" ");
  $("curveBody").innerHTML='<svg viewBox="0 0 '+W+" "+H+'" width="100%" role="img" aria-label="Equity curve">'+
    '<line x1="'+P+'" y1="'+y(1)+'" x2="'+(W-P)+'" y2="'+y(1)+'" stroke="#30363d" stroke-dasharray="4 4"/>'+
    '<path d="'+line+'" fill="none" stroke="#3fb68b" stroke-width="2"/>'+
    '<text x="'+P+'" y="16" fill="#9aa7b4" font-size="12">value multiple (start = 1.0) · max drawdown '+fmt(d.maxDrawdownPct)+'%</text>'+
    '<text x="'+P+'" y="'+(H-8)+'" fill="#9aa7b4" font-size="12">day 0</text><text x="'+(W-P-40)+'" y="'+(H-8)+'" fill="#9aa7b4" font-size="12">day '+pts[pts.length-1].dayOffset+'</text></svg>'+
    '<p class="small muted">Equal-weight marks at each traded close (entry costs sunk). Unexitable positions stay marked at their last close — the curve does not pretend they were sold.</p>';
}
function filteredTrades(){
  if(!lastResult) return [];
  const reason=$("reasonFilter").value, q=$("logSearch").value.toLowerCase(), only=$("onlyEntered").checked;
  return lastResult.trades.filter(t=>(!only||t.entered)&&(!reason||t.exitReason===reason)&&(!q||t.poolName.toLowerCase().includes(q)||t.poolAddress.toLowerCase().includes(q)));
}
function renderLog(){
  const rows=filteredTrades(); const shown=rows.slice(0,logShown);
  const dt=t=>t?new Date(t*1000).toISOString().slice(0,10):"—";
  $("logBody").innerHTML='<p class="small muted">Showing '+shown.length+" of "+rows.length+" trades. Every row carries endpoint provenance; pool links open Solscan.</p>"+
  '<div class="scroll"><table><thead><tr><th>Pool</th><th>Segment</th><th>Entry</th><th>Exit</th><th>Reason</th><th>Exitable</th><th>Return LC %</th><th>Return TL %</th><th>Exit slip %</th></tr></thead><tbody>'+
  shown.map(t=>"<tr><td><a target='_blank' rel='noopener' href='https://solscan.io/account/"+esc(t.poolAddress)+"' title='"+esc(t.provenance.ohlcvEndpoint)+" · fetched "+esc(t.provenance.fetchedAt)+"'>"+esc(t.poolName)+"</a><br><span class='small muted'>"+esc(t.dexId)+"</span></td><td>"+esc(t.segment)+"</td><td>"+dt(t.entryTimestamp)+"</td><td>"+dt(t.exitTimestamp)+"</td><td>"+esc(t.exitReason)+"</td><td>"+(t.entered?(t.exitable?'<span class="badge go">yes</span>':'<span class="badge bad">no</span>'):"—")+"</td><td class='"+cls(t.netReturnLastClosePct)+"'>"+fmt(t.netReturnLastClosePct)+"</td><td class='"+cls(t.netReturnTotalLossPct)+"'>"+fmt(t.netReturnTotalLossPct)+"</td><td>"+fmt(t.exitSlippagePct,2)+"</td></tr>").join("")+
  "</tbody></table></div>"+(rows.length>logShown?'<button type="button" class="ghost" id="moreBtn">Show more</button>':"");
  const mb=$("moreBtn"); if(mb) mb.onclick=()=>{logShown+=200; renderLog();};
}
$("memoBtn").onclick=()=>{
  if(!lastResult) return;
  const d=lastResult;
  const memo={generatedAt:new Date().toISOString(),cohort:d.cohort,snapshotFetchedAt:d.fetchedAt,rule:d.rule,cohortSize:d.cohortSize,entered:d.entered,notEntered:d.notEntered,exitReasons:d.exitReasons,honestLastClose:d.honestLastClose,honestTotalLoss:d.honestTotalLoss,biasedSurvivorsOnly:d.biasedSurvivorsOnly,biasDeltas:d.biasDeltas,maxDrawdownPct:d.maxDrawdownPct,assumptions:d.assumptions,attribution:"Data by CoinGecko API",disclaimer:"Past cohort behavior does not predict future returns. Not financial advice."};
  const a=document.createElement("a"); a.href=URL.createObjectURL(new Blob([JSON.stringify(memo,null,2)],{type:"application/json"})); a.download="graveyard-risk-memo-"+d.cohort+".json"; a.click();
};
$("liveBtn").onclick=async()=>{
  $("liveBody").textContent="Fetching…";
  try{
    const r=await fetch("/api/live"); const d=await r.json(); if(!r.ok) throw new Error(d.error||"fetch failed");
    $("liveBody").innerHTML='<p class="small muted">Fetched '+esc(d.fetchedAt)+' · '+d.pools.length+' pools · source: '+esc(d.pools[0]?.provenance?.endpoint??"keyless")+'</p>'+
    '<div class="scroll"><table><thead><tr><th>Pool</th><th>DEX</th><th>Created</th><th>Reserve $</th><th>Vol 24h $</th><th>Trades 24h</th><th>Exit impact $100 %</th><th>Exit impact $1,000 %</th></tr></thead><tbody>'+
    d.pools.map(p=>"<tr><td><a target='_blank' rel='noopener' href='https://solscan.io/account/"+esc(p.address)+"'>"+esc(p.name)+"</a></td><td>"+esc(p.dexId)+"</td><td>"+esc((p.poolCreatedAt??"").slice(0,10))+"</td><td>"+fmt(p.reserveUsd,0)+"</td><td>"+fmt(p.volume24hUsd,0)+"</td><td>"+(p.trades24h??"n/a")+"</td><td>"+fmt(p.exitImpact100Pct,2)+"</td><td>"+fmt(p.exitImpact1000Pct,2)+"</td></tr>").join("")+"</tbody></table></div>";
  }catch(e){ $("liveBody").innerHTML='<span class="neg">'+esc(e.message)+"</span><p class='small muted'>Snapshot mode above remains fully available.</p>"; }
};
const REASON_LABEL={"ok":"exitable","no-pool":"no pool in data","no-trade-candles":"no trade evidence","impact-too-high":"impact > ceiling","quote-unpriced":"quote-side, no offline price (use Live)","zero-balance":"zero balance","invalid-mint":"invalid mint"};
async function scoreWallet(ev){
  if(ev) ev.preventDefault();
  const addr=$("walletAddress").value.trim(), mode=$("walletMode").value;
  $("walletBtn").disabled=true; $("walletBody").textContent="Scoring…";
  try{
    const p=new URLSearchParams({address:addr,mode,feePctPerSide:$("feePctPerSide").value,depthMultiple:$("depthMultiple").value,maxImpactPct:$("maxImpactPct").value});
    const r=await fetch("/api/wallet?"+p.toString()); const d=await r.json();
    if(!r.ok) throw new Error(d.error||"wallet scoring failed");
    renderWallet(d);
  }catch(e){ $("walletBody").innerHTML='<span class="neg">'+esc(e.message)+"</span>"; }
  $("walletBtn").disabled=false;
}
function renderWallet(d){
  let head="";
  if(d.mode==="snapshot-fallback") head+='<div class="callout"><strong>Live lookup failed:</strong> '+esc(d.liveError)+"<br>"+esc(d.notice)+"</div>";
  else if(d.notice) head+='<div class="callout">'+esc(d.notice)+'</div>';
  if(!d.result){ $("walletBody").innerHTML=head+'<p class="small muted">Example wallet: <code>'+esc(d.exampleAddress)+'</code> — paste it above, or switch to Live mode.</p>'; return; }
  const r=d.result, s=r.summary;
  const modeLabel=d.mode==="live"?"Live · RPC fetched "+esc(d.rpcProvenance?.fetchedAt??"")+" · "+(d.livePoolsResolved??0)+" pool(s) resolved keyless":(d.mode==="snapshot-fallback"?"Snapshot fallback (example)":"Snapshot example · as of "+esc(r.asOf));
  const rows=r.holdings.map(h=>{
    const badge=h.exitable?'<span class="badge go">exitable</span>':'<span class="badge bad">unexitable</span>';
    const pool=h.poolAddress?'<a target="_blank" rel="noopener" href="https://solscan.io/account/'+esc(h.poolAddress)+'" title="'+esc(h.provenance?.ohlcvEndpoint??"")+" · fetched "+esc(h.provenance?.fetchedAt??"")+'">'+esc(h.poolName)+"</a>":"—";
    return "<tr><td><strong>"+esc(h.symbol??"?")+"</strong><br><span class='small muted'>"+esc(h.mint.slice(0,6))+"…"+esc(h.mint.slice(-4))+"</span></td><td>"+fmt(h.amountUi,h.amountUi>=1000?0:4)+"</td><td>"+pool+"<br><span class='small muted'>"+esc(h.segment??"")+"</span></td><td>"+fmt(h.positionUsd,2)+"</td><td>"+fmt(h.depthProxyUsd,0)+"</td><td>"+fmt(h.impactPct,2)+"</td><td>"+fmt(h.exitCostPct,2)+"</td><td>"+fmt(h.impact100Pct,2)+" / "+fmt(h.impact1000Pct,2)+"</td><td><strong>"+(h.score===null?"—":fmt(h.score,1))+"</strong></td><td>"+badge+"<br><span class='small muted'>"+esc(REASON_LABEL[h.reason]??h.reason)+(h.staleDays!==null&&h.staleDays>7?" · last trade "+h.staleDays+"d before as-of":"")+"</span></td></tr>";
  }).join("");
  $("walletBody").innerHTML=head+
    '<p class="small muted">'+modeLabel+' · wallet <code>'+esc(r.address)+'</code>'+(d.isExample?' · <span class="badge">example wallet</span>':"")+" · "+esc(d.attribution)+"</p>"+
    '<div class="grid3">'+
    '<div class="card"><div class="label">Weighted exitability score</div><div class="kpi">'+(s.weightedScore===null?"n/a":fmt(s.weightedScore,1))+'</div><div class="small muted">% of marked value recoverable on exit (position-weighted)</div></div>'+
    '<div class="card"><div class="label">Recoverable / marked</div><div class="kpi">$'+fmt(s.recoverableUsd,0)+' / $'+fmt(s.totalPositionUsd,0)+'</div><div class="small muted">model proceeds if every priced position exited now</div></div>'+
    '<div class="card"><div class="label">Unexitable holdings</div><div class="kpi warn">'+s.unexitable+" of "+s.holdings+'</div><div class="small muted">'+(s.unexitableShare===null?"none priced":pct(s.unexitableShare)+" of priced holdings cannot exit under the model")+"</div></div></div>"+
    '<div class="scroll"><table><thead><tr><th>Token</th><th>Amount</th><th>Scoring pool</th><th>Position $</th><th>Depth proxy $</th><th>Impact %</th><th>Exit cost %</th><th>Impact $100/$1k %</th><th>Score</th><th>Status</th></tr></thead><tbody>'+rows+"</tbody></table></div>"+
    ((d.notes&&d.notes.length)?"<h3>Lookup notes</h3><ul class='small'>"+d.notes.map(n=>"<li>"+esc(n)+"</li>").join("")+"</ul>":"")+
    "<h3>Assumptions</h3><ul class='small'>"+r.assumptions.map(a=>"<li>"+esc(a)+"</li>").join("")+"</ul>"+
    (d.exampleLabel?'<p class="small muted">'+esc(d.exampleLabel)+"</p>":"");
}
$("walletForm").addEventListener("submit",scoreWallet);
const presets={validation:{holdDays:14,positionUsd:100,stopLossPct:"",depthMultiple:5},default30:{holdDays:30,positionUsd:100,stopLossPct:"",depthMultiple:5},stress:{holdDays:14,positionUsd:1000,stopLossPct:"",depthMultiple:5},stoploss:{holdDays:30,positionUsd:100,stopLossPct:50,depthMultiple:5}};
document.querySelectorAll("[data-preset]").forEach(b=>b.onclick=()=>{const p=presets[b.dataset.preset]; for(const [k,v] of Object.entries(p)) $(k).value=v; runBacktest();});
$("ruleForm").addEventListener("submit",runBacktest);
$("reasonFilter").addEventListener("change",()=>{logShown=100;renderLog();});
$("logSearch").addEventListener("input",()=>{logShown=100;renderLog();});
$("onlyEntered").addEventListener("change",()=>{logShown=100;renderLog();});
(async()=>{
  await loadCohorts(); await loadGate(); await runBacktest();
  try{
    const h=await (await fetch("/api/health")).json();
    if(h.walletExampleAddress) $("walletAddress").value=h.walletExampleAddress;
  }catch(e){ /* wallet input stays empty; scoring reports the error honestly */ }
  await scoreWallet();
  if(location.hash){ const el=document.querySelector(location.hash); if(el) el.scrollIntoView(); }
})();
</script>
</body>
</html>
`;
