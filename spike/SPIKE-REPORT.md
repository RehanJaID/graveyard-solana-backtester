# SPIKE REPORT — GRAVEYARD phase 0 (2026-12-07)

Run: 2026-12-07 10:24–10:25 UTC (spike), cohort fetch immediately after.
Sources: CoinGecko Pro API (Analyst hackathon key, via Secure Vault helper — key never
in this repo) and keyless GeckoTerminal public API. Every response cached under
`spike/cache/` (gitignored); trimmed samples in `spike/samples/`; full call log in
`spike/manifest.json` + `spike/spike-run.log`.

## Verdict for the 2026-12-10 pivot gate: GO (Trading framing stands)

**Dead-pool OHLCV is real.** Pools with $0 reserve and zero trades in the last 24h
return full historical day/hour candle series, on both the Analyst endpoint and the
keyless GeckoTerminal endpoint. Historical cohorts including dead pools are
reconstructible in ~24 megafilter pages per day-window. The survivorship-free
backtester is feasible as designed; no pivot to Analytics is needed on data grounds.

Evidence (fetched 2026-12-07 10:24–10:25 UTC):

| Pool | State at fetch | Day candles | Hour candles | Candle range (UTC) |
|---|---|---|---|---|
| ALT / SOL `9e4NaRkr…gq8` | reserve $0.00, 0 trades/24h | 24 | 154 | 2026-11-07 → 2026-12-03 |
| Hyper / SOL `AXMWjoQz…zz8H` | reserve $0.0027, 0 trades/24h | 4 | 5 | 2026-11-07 → 2026-11-30 |
| ALTC / LTC `9unrCYPG…cwu` | reserve $0.00, 0 trades/24h | 5 | 10 | 2026-11-17 → 2026-11-29 |
| ARB / USDC `8UvarRAV…CcY5m` (alive control) | reserve $167M, 28 trades/24h | 31 | — | 2026-11-07 → 2026-12-07 |
| POL / USDC `12fdGLeq…B2Vy` (alive control) | reserve $90M, 20 trades/24h | 31 | — | 2026-11-07 → 2026-12-07 |

Notes on the evidence:
- `before_timestamp` paging works (ARB/USDC day series before 2026-11-20 returned 14 candles).
- Empty intervals are skipped by default: dead pools show sparse candles (only days with
  trades), which is exactly the signal the "unexitable" rule needs.
- ALTC/LTC was created 2026-11-07 but its first candle is 2026-11-17 — pool creation
  and first trade can be days apart. Entry rules must key off first trade, not creation.
- Keyless GeckoTerminal returned the same 5 day-candles for dead pool ALTC/LTC, so the
  no-key demo path also has dead-pool history (same underlying data).

## Endpoints tested (all HTTP 200, no 429 encountered)

| Endpoint | Tier | Result |
|---|---|---|
| `GET /onchain/pools/megafilter?networks=solana&sort=pool_created_at_desc` | Analyst | 20/page. Page 1: 10:23:59–10:23:21 UTC; page 50: ~09:50; page 200: ~07:36 same day. Desc paging alone ≈ 20 pools per ~50s of creation time → ~17k pages for 30 days. Not viable alone. |
| Megafilter + `pool_created_hour_min/max` | Analyst | **Cohort window works.** Age 703–733h selected pools created 2026-11-06 21:24 → 2026-11-08 03:02 UTC in 24 pages (470 pools; page 24 partial = window exhausted). 375 pools created on 2026-11-07. |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/day` + `/hour` | Analyst | Dead and alive pools both return history (table above). `limit=1000`, `before_timestamp` paging verified. |
| `GET /onchain/networks/solana/pools/{pool}/trades` | Analyst | Alive pools: 20–28 recent trades with kind/volume/price/tx_hash — sufficient for slippage calibration. Dead pools: 0 (expected). |
| `GET /onchain/networks/solana/tokens/{token}/info` | Analyst | gt_score + details, mint_authority/freeze_authority ("yes"/"no"), is_honeypot, holders count + distribution %, launchpad_details. All entry-rule filters supported. |
| `GET /onchain/networks/solana/tokens/{token}/top_holders` | Analyst | Ranked holders with address, label (e.g. "LP"), percentage, USD value. |
| `GET api.geckoterminal.com/api/v2/networks/solana/new_pools` / `trending_pools` | Keyless | 20 pools each, same pool schema. Good no-key fallback for live mode. |
| Keyless pool OHLCV | Keyless | Dead-pool history present (5 candles, ALTC/LTC). |

Rate limits: 50 spike calls + 375 cohort OHLCV calls at ~1 call/s; zero 429s on either
API. Analyst budget is 500 RPM / 500k calls — cohort building for several date windows
fits comfortably. Keyless is IP-limited; the client enforces ≥1.2s spacing and treats
429 as a hard stop.

## Cohort v0 — pools created 2026-11-07 (UTC)

Full results: `spike/cohort-v0-results.json` (computed 2026-12-07 10:32 UTC; cohort
from megafilter age-window 703–733h, 24 pages; day OHLCV fetched for all 375 members).

- **Cohort size: 375 tracked pools** created 2026-11-07 (pump-fun 154, pumpswap 82,
  meteora-damm-v2 29, raydium 23, raydium-launchlab 22, bags-fm 21, orca 15, others 29).
  Every member returned day OHLCV (0 empty series; 5,440 candles total, median 12/pool).
- **Survival (window definition — a volume>0 candle inside the window):**
  trading on days 6–8: **59.2%** (222/375); trading on days 29–31: **22.4%** (84/375).
  Alive now by liquidity (reserve ≥$1,000 + ≥1 trade/24h): **20.8%** (78/375).
- **Economic survival is far lower than candle presence:** median last-candle volume is
  **$4.43**. Day-30 survival requiring ≥$100 daily volume: **4.5%** (17/375); ≥$1,000:
  **1.9%** (7/375). Candle-presence survival alone would mislead — the product reports
  volume-threshold survival next to it. (External cross-check: CoinGecko's pump.fun
  study reports ~4.55% of tokens surviving >90 days — same order of magnitude.)
- **Naive rule** (enter close of first candle ≥ creation+1d; exit close nearest day 30;
  flat 1% round-trip cost, spike-grade): 375 trades entered; **185 (49.3%) unexitable**
  (no candle in the day-27+ exit window).
  - Honest, unexitable at last close: median **−24.7%**, mean −19.6%, win rate 13.3%.
  - Honest, unexitable = total loss: median **−100%**, mean −60.6%, win rate 6.7%.
  - Biased (survivors-only universe, n=78): median −30.0%, mean −29.3%, win rate 10.3%.
- **Bias reading (honest, not cherry-picked):** on median return the survivors-only
  backtest looks *worse* than honest-at-last-close, because dead pools often stop
  trading near their entry price while survivors keep bleeding for 30 days. The bias
  bites through the **unexitable channel**: a survivors-only backtest never sees the
  49.3% of positions that could not be exited at all, and against the
  unexitable-as-loss accounting it overstates the mean by **+31.3 points** and the win
  rate by **+3.6 points**. The Dec 10 model replaces flat cost + last-close accounting
  with reserve-aware exitability and slippage, and reports all three accountings.
- Segments: pump-fun/pumpswap (n=236) median −22.5%, unexitable 52.5%; other DEXes
  (n=139) median −29.2%, unexitable 43.9%. Top honest winner: $LIBRE/SOL +2,701%
  (last-close accounting — exitability at size is exactly what v1 must model).
- **Universe caveat:** cohort = CoinGecko-*tracked* pools. Pools that never traded may
  never enter tracking, so a residual tracking-layer survivorship bias remains; within
  the tracked universe the window is complete (page 24 partial = exhausted). Disclosed
  in README and UI.

## Recommended cohort approach (2026-12-09 build)

1. **Cohort source:** megafilter age-window (`pool_created_hour_min/max`, widened ±2h,
   filtered client-side by `pool_created_at` date). ~24 pages/day-window, all tracked
   pools including dead ones. Build 3–4 weekly cohorts (e.g. Oct 10, Oct 24, Nov 7,
   Nov 21) for held-out validation splits.
2. **History:** day OHLCV per member (1 call each, cached to snapshot). Hour OHLCV only
   for entry/exit refinement on traded positions.
3. **Risk filters:** token `/info` per base token (mint/freeze, gt_score, honeypot,
   holder distribution) — cache per token; many pools share tokens.
4. **Slippage calibration:** pool `/trades` on liquid pools; constant-product model
   from reserve depth, sensitivity disclosed.
5. **No-key path:** committed snapshot + keyless GeckoTerminal (new/trending + OHLCV).
   Keyless cannot do age-window cohorts (no megafilter), so the snapshot carries the
   historical cohorts; live refresh uses keyless endpoints.
6. **Universe caveat:** cohort includes new pools for old bridged tokens (e.g. ARB/USDC
   $167M reserve). The backtest UI must segment by base-token age / launchpad vs major
   pairs, or the majors will dominate "honest" returns. Disclosed in README limitations.

## Open items for 2026-12-08

- Build cohort snapshots for additional windows (Oct/Nov) + token-info cache.
- Reserve-history gap: no historical reserve endpoint found; exitability is inferred
  from candle absence + current reserve. Documented as a limitation; sensitivity shown.
- Confirm `include_empty_intervals=true` behavior for exitability edge cases.
