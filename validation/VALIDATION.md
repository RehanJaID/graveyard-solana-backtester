# GRAVEYARD validation — held-out PDCA Check evidence

Snapshots fetched 2026-12-07T10:45:58.969Z (CoinGecko Pro API, Analyst key). Rule fixed a priori:
entry at first trade-bearing close on/after creation+1d, $100 position, 0.3% fee/side,
constant-product impact from depth proxy (trailing 3-candle avg volume x5), exit
impossible above 50% impact or with no trade-bearing candle in the exit window
[-3d, +1d]. Held-out cohort 2026-11-21 was not used to choose any parameter.
Cross-cohort hold is 14 days (the 2026-11-21 cohort is 16 days old at fetch);
30-day hold is reported on train cohorts.

## Train vs held-out (14-day hold)

| Cohort | Pools | Entered | LC median % | LC mean % | LC win | Unexitable | TL median % | TL mean % | TL win | Biased n | Biased median % | Biased mean % | Biased win | Bias Δmean (biased−TL) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-10-10 (train) | 272 | 272 | -46.1 | -35.6 | 7.0% | 63.6% | -100.0 | -74.3 | 4.0% | 62 | -46.8 | -22.2 | 9.7% | 52.1 |
| 2026-10-24 (train) | 264 | 262 | -44.4 | 3.0 | 11.8% | 59.5% | -100.0 | -74.8 | 7.3% | 55 | -43.2 | -14.1 | 20.0% | 60.6 |
| 2026-11-07 (train) | 375 | 375 | -36.2 | -34.7 | 6.4% | 64.5% | -100.0 | -83.5 | 2.1% | 75 | -30.2 | -27.4 | 9.3% | 56.1 |
| train pooled | 911 | 909 | -42.3 | -24.1 | 8.1% | 62.8% | -100.0 | -78.2 | 4.2% | 192 | -38.4 | -21.9 | 12.5% | 56.3 |
| 2026-11-21 (HELD-OUT) | 961 | 838 | -19.3 | -24.8 | 9.3% | 78.3% | -100.0 | -88.7 | 1.1% | 141 | -28.3 | -35.7 | 6.4% | 52.9 |

LC = honest, unexitable at last close. TL = honest, unexitable as total loss.
Biased = survivors-only universe (reserve ≥ $1,000 + ≥1 trade/24h at fetch).

## Before/after vs spike baseline (2026-11-07, 30-day hold)

Spike baseline: flat 1% round-trip cost, last-close exits, no impact model
(spike/cohort-v0-results.json). v1: fee + impact model above.

| Model | Pools | Entered | LC median % | LC mean % | LC win | Unexitable | TL median % | TL mean % | TL win | Biased n | Biased median % | Biased mean % | Biased win | Bias Δmean |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| spike flat-1% baseline | 375 | 375 | -24.7 | -19.6 | 13.3% | 49.3% | -100.0 | -60.6 | 6.7% | 78 | -30.0 | -29.3 | 10.3% | 31.3 |
| v1 engine | 375 | 375 | -36.3 | -35.6 | 5.3% | 84.5% | -100.0 | -95.1 | 0.3% | 75 | -34.0 | -38.0 | 6.7% | 57.1 |

## Sensitivity (14-day hold): position $1,000 and depth multiple 2 / 10

| Split | Variant | Entered | LC median % | LC mean % | Unexitable | TL mean % | Biased mean % | Bias Δmean |
|---|---|---|---|---|---|---|---|---|
| held-out | $1,000 | 838 | -28.2 | -36.9 | 88.1% | -95.5 | -42.1 | 53.4 |
| held-out | depth x2 | 838 | -21.8 | -28.7 | 82.8% | -92.0 | -36.1 | 55.8 |
| held-out | depth x10 | 838 | -18.3 | -22.2 | 74.7% | -86.1 | -34.2 | 51.8 |
| train pooled | $1,000 | 909 | -49.4 | -45.2 | 77.4% | -88.9 | -26.8 | 62.1 |
| train pooled | depth x2 | 909 | -44.5 | -33.9 | 69.3% | -83.4 | -18.6 | 64.8 |
| train pooled | depth x10 | 909 | -38.7 | -9.4 | 59.3% | -74.9 | -20.2 | 54.8 |

## Segments (14-day hold)

| Cohort | Segment | Pools | Entered | LC median % | LC mean % | Unexitable | TL mean % |
|---|---|---|---|---|---|---|---|
| 2026-11-21 held-out | launchpad | 910 | 787 | -19.2 | -24.3 | 80.3% | -90.2 |
| 2026-11-21 held-out | major | 24 | 24 | -19.6 | -31.5 | 50.0% | -66.4 |
| 2026-11-21 held-out | other | 27 | 27 | -24.3 | -33.8 | 44.4% | -65.0 |
| 2026-11-07 train | launchpad | 332 | 332 | -33.8 | -32.5 | 66.6% | -84.2 |
| 2026-11-07 train | major | 20 | 20 | -60.5 | -48.8 | 50.0% | -78.1 |
| 2026-11-07 train | other | 23 | 23 | -58.1 | -55.3 | 47.8% | -77.8 |

## Method notes and limits

- Cohort = CoinGecko-tracked pools created on the cohort date (megafilter age-window,
  exact-date filtered, window exhausted by paging). Pools that never traded may never
  enter tracking — a residual tracking-layer survivorship bias remains and is disclosed.
- Historical reserve depth is not published; exit impact uses a trailing-volume depth
  proxy. The sensitivity table bounds how much the headline numbers move with that proxy.
- Token-info filters (mint authority etc.) reflect fetch-time state; the default rule
  does not use them, so the headline numbers carry no token-info lookahead.
- Every figure derives from snapshots/cohort-*.json fetched 2026-12-07T10:45:58.969Z; rerun
  `npm run validate` to reproduce byte-identical engine output.
- Pools with no trade-bearing candle on/after creation+1d cannot be entered by this
  rule and are counted as not-entered, never silently dropped: held-out
  123/961, train pooled
  2/911. Exit-reason breakdowns
  (scheduled / no-exit-candle / impact-too-high) are in validation/results.json.
- Exitability edge cases (probed live 2026-12-09 via the CoinGecko helper):
  `include_empty_intervals=true` on pool 12uN3MihrSvaUePV9Bk4i263fUcV1m1jbpcQhEGGwjKd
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
