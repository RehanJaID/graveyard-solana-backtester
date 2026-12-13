# GRAVEYARD — Survivorship-Free Solana DEX Backtester

> Backtests that only see today's surviving pools overstate returns. GRAVEYARD rebuilds
> historical Solana pool cohorts **including the pools that died**, simulates entries and
> exits with explicit fees and slippage, and shows the biased number and the honest number
> side by side — including the share of positions that became impossible to exit.

Built for the CoinGecko × Superteam **Long Tail** hackathon (Trading & Financial Markets
track), 1–15 December 2026. Project built from scratch during the hackathon.

**Live preview:** https://rehanjaid.github.io/graveyard-solana-backtester/
(precomputed snapshot preview; full app runs locally per Setup below, no key needed).

## Setup

Requirements: Node.js 20+.

```bash
npm install
npm run spike    # keyless data spike (no API key needed)
npm run cohort   # cohort v0 survival proof from spike data
npm run validate # held-out validation from committed snapshots (no key needed)
npm test         # unit tests
npm run dev      # run the web UI at http://localhost:3000 (snapshot mode, no key needed)
npm run build && npm start   # same UI from the compiled build
```

The dashboard shows the PDCA gate verdict (train vs held-out), a rule builder,
the biased-vs-honest comparison with an equity curve, a per-trade decision log
with endpoint provenance, a risk-memo export, and an on-demand live mode for
today's new Solana pools.

**No API key? It still runs.** Without a key the app uses the public GeckoTerminal API
(keyless, rate-limited) plus the committed snapshot in `snapshots/`, so every figure in
the demo is reproducible offline.

**With a CoinGecko Analyst key** (live mode): copy `.env.example` to `.env`, set
`COINGECKO_API_KEY`, and restart. The key is read server-side only — it is never sent to
the browser, never logged, and never committed. Live pools then come from the Analyst
megafilter; if that call fails, the keyless result is served and labeled as a fallback.

**Static preview** (GitHub Pages): `docs/` holds a precomputed snapshot preview
(gate verdict, default-rule backtests, held-out presets, wallet-lens example) generated
by `npm run export-static`. Custom rules, live pools, and live wallet scoring need the
local server above; the preview says so instead of substituting values.

## How CoinGecko API is used

Data by CoinGecko API. Endpoint map (Analyst = requires the hackathon Analyst key;
Keyless = public GeckoTerminal fallback used when no key is present):

| Feature | Endpoint | Tier | Fallback without key |
|---|---|---|---|
| Historical pool cohorts incl. dead pools | `GET /onchain/pools/megafilter` (networks=solana, sort=pool_created_at) | Analyst | GeckoTerminal new/trending pools + snapshot |
| Backtest price history (day/hour) | `GET /onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}` | Analyst (history since Sep 2021) | GeckoTerminal OHLCV (keyless, shallower) |
| Entry-rule risk filters | `GET /onchain/networks/solana/tokens/{token}/info` (gt_score, mint/freeze authority, honeypot, holder distribution) | Analyst | Partial (pool attributes only) |
| Holder concentration risk flag | `GET /onchain/networks/solana/tokens/{token}/top_holders` | Analyst | Not available keyless — flagged as missing, never faked |
| Slippage calibration | Pool trades (recent) | Keyless + Analyst | Keyless trades endpoint |
| Live mode: today's new pools | Megafilter / new pools | Analyst | GeckoTerminal `new_pools` |
| Wallet lens: pool resolution + depth evidence | `GET /onchain/networks/solana/tokens/{token}/pools` + pool OHLCV | Analyst | GeckoTerminal keyless (same paths) |
| Wallet lens: token holdings | Solana JSON-RPC `getTokenAccountsByOwner` (Token + Token-2022) | Public RPC, no key | Snapshot example wallet (offline) |

Every number in the UI carries its endpoint and fetch timestamp. If a data source is
unavailable, the UI says so — it never substitutes invented values.

## How Solana is used

- **Universe:** Solana DEX pools only (Raydium, Orca, PumpSwap, Meteora, …) via CoinGecko
  onchain data — every cohort member is a real Solana pool address, linked to Solscan.
- **Live mode:** today's new Solana pools scored by the user's rule, with $100 / $1,000
  exit-cost estimates from current reserve depth.
- **Wallet lens:** paste a Solana wallet address; its token holdings are read via Solana
  RPC (`getTokenAccountsByOwner`, Token + Token-2022 programs) and every holding is scored
  with the same validated exit-cost model as the backtest (fee + constant-product impact
  from the depth proxy, same 50% ceiling). Score = percent of the position's marked value
  the model says survives an exit; unexitable holdings score 0 with the reason named
  (no pool, no trade evidence, impact above ceiling, quote-side without an offline price).
  Constant-product impact is symmetric, so quote-side holdings (e.g. USDC) score through
  the same formula marked at the pool's quote USD price. Snapshot mode scores a committed
  example wallet (`snapshots/wallet-example.json`) offline with no key; live mode resolves
  unknown mints keyless (top pool by reserve + 30 day candles, capped lookups) and falls
  back to the labeled example on any network failure. Read-only public data — the app
  never asks for a signature, a private key, or a wallet connection.

## Screenshots

| PDCA gate + rule builder | Biased vs honest |
| --- | --- |
| ![PDCA gate verdict and rule builder](screenshots/01-gate-dan-rule-builder.png) | ![Biased versus honest backtest comparison](screenshots/02-biased-vs-honest.png) |

| Equity curve | Decision log |
| --- | --- |
| ![Equity curve of the honest backtest](screenshots/03-equity-curve.png) | ![Decision log with per-pool exitability reasons](screenshots/04-decision-log.png) |

![Wallet lens: per-holding exitability scores](screenshots/05-wallet-lens.png)

Wallet lens (05): paste a Solana wallet address to score each holding's exitability with the
same validated engine model. Read-only public data — no signing, no transactions.

## PDCA gate verdict (2026-12-10): GO — Trading framing

The held-out cohort replicates the train evidence: bias Δmean **52.9 pts**
(held-out) vs **56.3** (train pooled, per-cohort range 52.1–60.6), and the
unexitable share rises out-of-sample (**62.8% → 78.3%**). Sensitivity across
depth proxy ×2–×10 and a $1,000 position keeps the held-out delta at
51.8–55.8. Full criteria, residual gaps, and the decision record:
`docs/PDCA-GATE-2026-12-10.md`.

## Validation (how the numbers earn trust)

- Backtest rules are evaluated **held-out**: the rule is fixed a priori and reported on
  train cohorts (2026-10-10, 2026-10-24, 2026-11-07) versus a held-out cohort
  (2026-11-21) that played no part in choosing any parameter. Full tables, sensitivity
  runs, and segment breakdowns live in `validation/VALIDATION.md`; rerun them with
  `npm run validate` — engine output is deterministic (same snapshot + rule =
  byte-identical JSON).
- The biased-vs-honest gap is reported with its sample size; small-sample figures are
  labeled as such.
- Fee and slippage assumptions are printed next to every result, with a sensitivity range.

## Limitations

- **Tracked-pool residual bias:** cohorts contain every CoinGecko-*tracked* pool created
  in the window, including dead ones (the window is exhausted by paging). Pools that
  never traded may never enter tracking at all, so a residual tracking-layer
  survivorship bias remains. It is disclosed wherever cohort numbers appear.
- **No historical reserve depth:** the API publishes current reserve, not reserve
  history. Exit impact therefore uses a depth proxy (trailing 3-candle average volume
  × a disclosed multiple) with a constant-product formula. Validation reports how much
  headline numbers move across proxy multiples 2 / 5 / 10 and position sizes $100 / $1,000.
- Slippage uses a constant-product approximation; real fills vary with pool type
  (CLMM vs AMM) and intra-block ordering. Sensitivity is shown, not hidden.
- OHLCV intervals with no trades are skipped by the API by default; zero-volume rows
  returned under `include_empty_intervals=true` are treated as non-evidence. A position
  is "unexitable" when no trade-bearing candle exists in the exit window or modeled
  impact exceeds the disclosed ceiling — the exact rule is in the decision log.
- Token-info filters (mint authority, gt_score) reflect fetch-time state. The default
  rule does not use them; enabling them carries a disclosed lookahead.
- Pool segmentation (launchpad / major / other) is a disclosed heuristic: launchpad
  details or launchpad DEX, a curated major-symbol set, or CoinGecko-listed tokens
  with ≥10,000 holders.
- Keyless mode has shallower history than Analyst mode; the snapshot date is always shown.
- **Wallet lens limits:** scores inherit the depth-proxy approximation and mark positions
  at the last trade-bearing candle (staleness in days is shown). Snapshots store base-token
  candles only, so quote-side holdings are `quote-unpriced` offline and resolve in live
  mode. Live pool resolution is capped at 8 unknown mints per wallet; beyond that, mints
  score against snapshots only and the cap is reported. A score is a model estimate of
  exit cost, not a quote and not financial advice.
- Past cohort behavior does not predict future returns. This tool measures backtest bias
  and exit risk; it is not financial advice.

## Repository layout

```
src/data/     CoinGecko Analyst + keyless GeckoTerminal clients, Solana RPC (provenance on every value)
src/engine/   Cohort assembly, survival stats, backtest engine, wallet-lens exitability scoring
src/ui/       Dashboard (gate verdict, rule builder, biased-vs-honest, equity curve, decision log, live mode, wallet lens)
docs/         PDCA gate decision record (2026-12-10) + static GitHub Pages preview (index.html, api/)
validation/   Held-out validation report + machine-readable results
spike/        Keyless feasibility spike + SPIKE-REPORT.md (pivot-gate evidence)
snapshots/    Committed data snapshots for the no-key demo path
test/         Unit tests (incl. edge cases: empty cohort, stillborn pool, unexitable position)
```

## Long Tail requirements — evidence map

| Requirement | Evidence in this repo |
|---|---|
| Live app / working end-to-end demo | https://rehanjaid.github.io/graveyard-solana-backtester/ (static preview) + full local app from Setup, no key needed (committed snapshots) |
| Public GitHub repository | This repository (MIT) |
| Demo video ≤ 3 minutes, publicly accessible | Linked in the submission; recording script in `docs/DEMO-SCRIPT.md` |
| README setup + `.env.example` with no real key | Setup section above; `.env.example` value is empty; secret scan clean over tree and full git history (verified 2026-12-13) |
| "How CoinGecko API is used" | Endpoint table above (megafilter, OHLCV, token info, top holders, trades, token pools) |
| "How Solana is used" | Section above: real Solana pools linked to Solscan, live mode, wallet lens via public Solana RPC (`getTokenAccountsByOwner`), read-only — no signing, no transactions |
| 2–4 screenshots / GIF | 5 screenshots embedded above (`screenshots/01–05.png`, present in this repository) |
| CoinGecko attribution | "Data by CoinGecko API" in the UI and in this README |
| CoinGecko data is core | Historical cohorts including dead pools exist only through CoinGecko onchain data; without the API the product does not exist |
| Meaningful Solana use | Real Solana pool cohorts, onchain exitability model, RPC wallet lens |
| Built during the hackathon | Repository created 2026-12-07; all code written 7–15 December 2026; public commit history |
| Honest numbers, visible risk (Trading lens) | Held-out validation (`validation/VALIDATION.md`), fee/slippage assumptions next to every result, unexitable positions named per pool with reasons, limitations disclosed above |
| Tests | 42/42 unit tests (`npm test`), including edge cases: empty cohort, pool with no exit candle, position above pool depth, invalid wallet address, empty wallet, token without a pool; deterministic byte-identical validation output |

## License

MIT
