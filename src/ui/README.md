# UI (built 2026-12-10, PDCA gate day)

Zero-dependency Node http server (`server.ts`) + single-file dashboard page
(`page.ts`, no external assets — runs offline). Start with `npm run dev`
(tsx) or `npm run build && npm start`; open http://localhost:3000.

Views:

1. **PDCA Check gate** — train vs held-out table and the 2026-12-10 GO verdict
   (full reasoning in `docs/PDCA-GATE-2026-12-10.md`).
2. **Rule builder** — cohort, entry/exit rule, position size, fee/depth/impact
   assumptions, with presets (validation 14d, default 30d, $1,000 stress,
   stop-loss −50%). Assumptions are printed with every result.
3. **Biased vs honest** — the three accountings side by side, bias deltas vs
   both total-loss and last-close accounting (with the framing note), exit-reason
   breakdown.
4. **Equity curve** — equal-weight honest last-close marks as inline SVG;
   unexitable positions stay marked at last close, never shown as sold.
5. **Decision log** — every simulated trade with exitability flag, returns
   under both honest accountings, Solscan link, and endpoint provenance;
   filter by exit reason / search; risk-memo JSON export.
6. **Live mode** — on-demand keyless fetch of today's new Solana pools with
   $100 / $1,000 constant-product exit-impact estimates. Failures are shown,
   never substituted.

API: `GET /api/cohorts`, `GET /api/validation`, `GET /api/backtest?cohort=…&…`,
`GET /api/live`, `GET /api/health`. Rule parameters are range-validated
(HTTP 400 on invalid input). The Analyst key, when present, stays server-side;
the API exposes only a boolean.

Attribution: every data view carries "Data by CoinGecko API".

Still open (2026-12-11 review): screenshots for the README, wallet-lens scope
decision.
