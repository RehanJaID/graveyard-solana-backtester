# GRAVEYARD — Demo video script (≤ 3 minutes)

Recording plan: screen-record the live preview
(https://rehanjaid.github.io/graveyard-solana-backtester/) or the local app
(`npm run dev`), 1080p, English voiceover below. Target runtime **2:45–2:55**.
Read at a calm pace (~130 words/min); total narration ≈ 360 words.
Do not show any API key, `.env` file, or wallet private data on screen.

## 0:00–0:25 — The problem: survivorship bias

**On screen:** Dashboard top — PDCA gate verdict card.

> "Most DEX backtests quietly cheat. They only test on pools that still exist
> today — and on Solana, that erases most of the market. GRAVEYARD is a
> backtester that rebuilds historical Solana pool cohorts including the pools
> that died, using CoinGecko's onchain data."

## 0:25–0:55 — Rule builder

**On screen:** Rule builder; set cohort to held-out 2026-11-21, keep defaults
($100 position, 14-day hold), run the backtest.

> "You define an entry rule — position size, hold period, exit conditions.
> The engine enters at the first traded close after pool creation, charges
> explicit fees, and models slippage from pool depth with a constant-product
> formula. If a position cannot exit — no trades in the exit window, or impact
> above the disclosed ceiling — it is counted as unexitable, never dropped."

## 0:55–1:40 — Biased vs honest numbers

**On screen:** Biased-vs-honest comparison, then equity curve. Point at the
held-out numbers.

> "Here is the same rule, two ways. Survivors-only accounting — the biased
> universe — reports a mean of minus 35.7 percent. The honest universe, where
> unexitable positions count as total losses, reports minus 88.7. That is a
> 52.9-point overstatement, out of sample: this held-out cohort of 961 pools
> played no part in choosing any parameter, and it replicates the train
> result of 56.3 points. 78.3 percent of entered positions became impossible
> to exit. Sensitivity across depth proxies and position sizes is published
> in the validation report — the delta stays between 51.8 and 55.8."

## 1:40–2:10 — Wallet lens

**On screen:** Wallet lens card with the example wallet; show per-holding
scores and the two unexitable holdings.

> "The same validated model powers the wallet lens. Paste any Solana wallet
> address: holdings are read through public Solana RPC — read-only, no
> signing, no transactions — and each holding gets an exitability score: the
> share of its marked value the model says survives an exit. In this example
> wallet, two of five holdings are unexitable, with the reason named for each."

## 2:10–2:35 — Decision log and provenance

**On screen:** Decision log; scroll a few rows showing exit reasons and
endpoint provenance.

> "Every trade is in the decision log with its exit reason, and every figure
> carries its CoinGecko endpoint and fetch timestamp. Nothing is substituted
> or invented — if data is missing, the UI says so. The whole demo also runs
> offline from committed snapshots, with no API key, and the engine output is
> deterministic: same snapshot, same rule, byte-identical results."

## 2:35–2:55 — Close

**On screen:** Back to the gate verdict / biased-vs-honest headline.

> "GRAVEYARD doesn't promise returns. It measures how much of your backtest
> was survivorship bias — and how much of your position you could actually
> exit. Data by CoinGecko API. Thank you."

## Recording checklist

- [ ] Total runtime ≤ 3:00 (aim 2:45–2:55); trim pauses, not numbers.
- [ ] Numbers spoken match `validation/VALIDATION.md` held-out row
      (961 pools, 838 entered, 78.3% unexitable, biased −35.7%, honest TL
      −88.7%, Δ52.9; train Δ56.3; sensitivity 51.8–55.8).
- [ ] Wallet example shows 5 holdings, 2 unexitable (snapshot example).
- [ ] No API key, `.env`, or private data visible in any frame.
- [ ] Upload as public/unlisted-but-link-accessible per submission rules;
      paste the URL into the submit draft `[VIDEO_URL]` slot.
