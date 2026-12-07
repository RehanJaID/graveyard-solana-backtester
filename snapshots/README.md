# Snapshots

Committed data snapshots power the no-key demo path: judges can run the full
backtester offline, and every figure traces to a dated snapshot file.

`cohort-YYYY-MM-DD.json` files hold every CoinGecko-tracked Solana pool created
on that UTC date (megafilter age-window reconstruction, exact-date filtered,
window exhausted by paging), with day OHLCV per pool, trimmed token risk info,
and a launchpad / major / other segment flag. Each file's `provenance` block
records the exact endpoints, query, page count, and fetch timestamp.

Cohorts: 2026-10-10, 2026-10-24, 2026-11-07 (train) and 2026-11-21 (held-out
test for validation — see `../validation/VALIDATION.md`).

Rebuild (requires the Analyst key via the Secure Vault helper; raw responses
cache under `../spike/cache/`, gitignored):

```bash
npm run cohorts    # fetch megafilter windows + OHLCV + token info
npm run snapshots  # trim + segment + write cohort-*.json
```

Phase-0 spike evidence lives in `../spike/` (report, manifest, trimmed
samples, cohort-v0 results).
