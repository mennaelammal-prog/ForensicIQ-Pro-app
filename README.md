# ForensicIQ Pro v5.0 — Autonomous Agent Edition

## Project Overview
- **Name**: ForensicIQ Pro v5.0
- **Goal**: An autonomous, multi-agent forensic financial investigation platform that ingests real financial statements and transaction ledgers, runs quantitative fraud-detection tools, and self-critiques its own confidence before concluding — escalating to a human reviewer when appropriate.
- **Architecture**: Planner → Executor → Critic agent triad running a **reflexion loop** (Diagnose → Execute → Critique → Replan), exactly as scoped in the original design brief recovered from the uploaded transcript (`genpark app1.txt`). This is a full rebuild — the original session's `forensiciq_v5_agent.html` / `ARCHITECTURE.md` files were never actually saved to this project, only described in that chat transcript.
- **File import problem — solved**: The original app had no working "attach file" affordance. This build adds a real, always-visible import surface directly inside the app (drag & drop, click-to-browse, paste-to-import, manual entry, sample dataset) — no dependency on the Genspark chat attachment button at all.

## Features Implemented
- ✅ **File Import** — drag & drop or click-to-browse CSV / XLSX / XLS / JSON (parsed **client-side** via SheetJS, no upload to any server), paste-to-import CSV/JSON text, manual 2-year entry form, and a seeded "Load Sample Case" demo dataset (with an intentional circular payment chain, Benford skew, a duplicate payment pair, a statistical-outlier transaction, and a payroll extract with two ghost-employee patterns, for demoing red flags across every tool).
- ✅ **Structured data models** — `InvestigationPlan`, `InvestigationStep`, `Evidence`, `CritiqueResult` (typed JS classes, never free-text plans).
- ✅ **Real forensic tool modules** (actual formulas, not mocked):
  - Beneish M-Score (8-variable earnings-manipulation model, with DSRI/TATA/SGAI drill-down)
  - Altman Z-Score / Z′-Score (auto-selects public vs. private-firm model)
  - Benford's Law first-digit test (Nigrini MAD statistic, ≥30 txn threshold)
  - Receivables growth vs. revenue growth + DSO trend
  - Related-party transaction materiality + circular payment-flow graph detection (DFS cycle search)
  - High-risk / secrecy-jurisdiction transaction scan
  - Gross margin trend anomaly detection
  - Duplicate payment/invoice detection (composite-key match: same payee + same amount within a 5-day window — Purchases & Payments cycle)
  - Statistical outlier scan on transaction amounts (Z-score + Tukey IQR fences, either method flags, both methods elevates severity)
  - Liquidity, leverage & efficiency ratio analysis (current ratio, quick ratio when inventory is supplied, debt-to-equity, asset/receivables turnover, trended YoY)
  - Payroll cycle fraud scan — ghost-employee indicators (duplicate SSN, shared bank account, stale terminations still in the active extract, missing identity fields); runs only when a payroll data source is supplied
  - Temporal anomaly scan (weekend/holiday postings measured against the natural ~28.6% calendar baseline, and end-of-period transaction-volume spikes — cutoff-manipulation signatures)
  - Relationship-network analysis — real social-network-analysis measures (degree centrality, network density, connectivity/reachability) over the counterparty graph, identifying intermediary "hub" parties and counterparty-to-counterparty activity outside the entity's own transactions
  - Capital expenditures (financing) cycle scan — the 5th accounting cycle: debt-to-EBITDA leverage, debt growth outpacing revenue, distributions funded by borrowing rather than earnings, and related-party financing transactions
- ✅ **Corroboration engine** — evidence only reaches "strong" status when ≥2 independent tools agree (same tool can never self-corroborate); confidence is boosted by corroboration count, capped at 0.97.
- ✅ **Reflexion loop** — up to 3 iterations; Planner replans around strong evidence between iterations.
- ✅ **Escalation triggers** — confidence < 60% with a critical finding, OR 3+ iterations without reaching 80% confidence, OR the Critic decides `escalate` ⇒ report is flagged "Requires Human Review".
- ✅ **Memory-augmented planning** — completed cases are persisted to Cloudflare D1 (`case_memories` table) via `/api/memory/cases`; the Planner queries prior cases in the same industry/risk area before planning (falls back to `localStorage` if D1 is unavailable, e.g. pure static preview).
- ✅ **Real-time UI** — agent status cards (Planner/Executor/Critic) with shimmer animation while active, step-by-step progress cards, live evidence feed with severity badges and corroboration indicators, color-coded system log, final report with export-to-JSON, and a case-history modal.
- ✅ **Fully responsive** — mobile/tablet/desktop layouts via Tailwind CSS grid breakpoints.

## URLs
- **Local dev (sandbox)**: http://localhost:3000
- **Production**: https://d0b6a827-6055-413a-a96b-ad285906a11c.vip.gensparksite.com
- **API**:
  - `GET  /api/health` — health check
  - `GET  /api/memory/similar?industry=&risk_area=&limit=` — query similar prior cases
  - `POST /api/memory/cases` — persist a completed case summary
  - `GET  /api/memory/cases` — list recent cases (for the Case History modal)

## Data Architecture
- **Financial statement model** (per year): `revenue, cogs, sga, netIncome, totalAssets, currentAssets, currentLiabilities, totalLiabilities, receivables, ppe, depreciation, ltDebt, cashFlowOps, retainedEarnings, ebit, marketValueEquity, inventory` (inventory is optional — supplying it enables the quick-ratio calculation)
- **Transaction ledger model**: `date, description, counterparty, amount, account, isRelatedParty`
- **Payroll master model** (optional — enables the payroll fraud scan): `employeeId, name, department, salary, hireDate, terminationDate, bankAccount, ssn, address`. Detected automatically from a sheet/CSV named like "payroll"/"employees"/"personnel", from rows containing SSN + salary/name columns, or from a `payroll` array in combined JSON input.
- **Storage**:
  - All forensic computation runs **entirely client-side** in the browser — no financial data is ever sent to the server.
  - **Cloudflare D1** (`webapp-production` database, table `case_memories`) stores only compact, anonymized case *summaries* (confidence, key findings, recommendations, evidence metadata) to power memory-augmented planning across sessions.
  - Falls back to `localStorage` automatically if D1 is not reachable.

## Testing / Example Datasets
The repo includes `test-data/` — 5 ready-to-use example files covering different formats and scenarios, so you can try the full import → investigate → report pipeline yourself:

| File | Format | Scenario | What it demonstrates |
|---|---|---|---|
| `1_clean_company_financials.csv` | CSV, standard column names | 3 years, healthy bank | No related transactions; Critic should reach **decision: stop** (no strong signals) with **no human review required** |
| `2_suspicious_financials_altnames.csv` + `2_suspicious_transactions.csv` | CSV pair, **alternate/aliased column names** (e.g. "Total Revenue", "Fiscal Year", "From Account") | 2 years + 53-txn ledger, fraud scenario | Tests the field-aliasing engine; ledger contains related-party payments, a 3-node circular payment chain, and high-risk-jurisdiction counterparties — should escalate with high confidence |
| `3_healthy_company.json` | Single all-in-one JSON (financials + transactions combined) | 2 years, 32 clean transactions | Tests the combined-JSON import path; mostly clean but a mild Benford deviation keeps confidence in the mid-range |
| `4_distressed_singleyear.csv` | CSV, single year only | Going-concern distress, no transaction ledger | Tests graceful degradation — Beneish (needs ≥2 years) and Benford (needs ≥30 txns) report "insufficient data" instead of erroring; Altman Z'-Score alone still triggers a critical distress-zone escalation |
| `5_multisheet_workbook.xlsx` | Multi-sheet Excel workbook ("Financial Statements" + "Transaction Ledger" sheets) | 2 years + 45-txn ledger, fraud scenario | Tests the multi-sheet XLSX auto-detection (financials sheet vs. ledger sheet by name/shape) |

All 5 were validated end-to-end with a Node.js harness that loads the actual production JS modules (`models.js`, `tools.js`, `agents.js`, `fileImport.js`) unmodified — confirming file parsing, field aliasing, and all 7 forensic tools produce correct, sensible results across every format.

To test in the live app: download any file above, drag it onto the drop zone (or use "Browse Files"), then click **Start Investigation**.

## User Guide
1. **Import data**: drag a CSV/XLSX/JSON file onto the drop zone, click "Browse Files", paste CSV/JSON text anywhere on the page, use "Manual Entry" for a quick 2-year form, or click **"Load Sample Case"** for an instant demo with seeded red flags.
2. **Case Setup**: confirm/enter the Entity Name and Industry; optionally list risk areas to prioritize (e.g. `revenue_recognition, related_parties`).
3. Click **Start Investigation** — watch the Planner, Executor, and Critic agents work in real time: steps execute, evidence accumulates with corroboration links, and the system log narrates every decision.
4. Review the **Investigation Report**: confidence score, key findings, recommendations, and whether the case requires human review. Export the full structured report as JSON.
5. Click **Case History** in the header to review prior investigations stored in memory.

## Deployment
- **Original platform**: Cloudflare Workers for Platform (Genspark-hosted account), Hono framework, edge runtime. That deployment is a separate system from this GitHub repo (no CI/CD ever connected the two) and reflects an older commit — see below for wiring up this repo's own deploy.
- **Tech Stack**: Hono + TypeScript (backend/API) · Vanilla JS agent/tools engine (frontend, CDN-free logic) · Tailwind CSS (CDN) · Chart.js, SheetJS, dayjs (CDN) · Cloudflare D1 (case memory)
- **Local dev**: `npm run build && pm2 start ecosystem.config.cjs` (wrangler pages dev with local D1)

### CI/CD — GitHub Actions → Cloudflare Pages
`.github/workflows/deploy.yml` deploys `main` to Cloudflare Pages on every push (or manually via the Actions tab's "Run workflow"). One-time setup on your own Cloudflare account before the first run:
1. Create the D1 database: `npx wrangler d1 create webapp-production`, then paste the returned `database_id` into `wrangler.jsonc` (replacing `PLACEHOLDER_WILL_BE_SET_AT_DEPLOY`) and apply the schema: `npx wrangler d1 migrations apply webapp-production --remote`.
2. In the repo's **Settings → Secrets and variables → Actions**, add two repository secrets:
   - `CLOUDFLARE_API_TOKEN` — a token with **Cloudflare Pages: Edit** permission (Cloudflare dashboard → My Profile → API Tokens → Create Token)
   - `CLOUDFLARE_ACCOUNT_ID` — shown on the Cloudflare dashboard's Workers & Pages overview page

Until step 1 is done, the workflow's deploy step will fail at D1 binding validation; the app itself falls back to `localStorage` for case memory if D1 is unreachable, so the core investigation flow doesn't depend on it.
- **Last Updated**: 2026-08-22

## Known Fixes Applied
- **Fixed**: `requiresHumanReview` was previously flagged `true` for a confident "stop" decision (no strong signals — likely a false positive) whenever raw confidence was below 60%, even though "stop" is meant to be a conclusive negative finding. Now human review is only triggered by an actual `escalate` decision.
- **Fixed**: the Planner's replan fallback used to re-run the same tool with an unused `extended` parameter when no genuinely new follow-up step existed, producing exact-duplicate Evidence entries (and duplicated Key Findings) across iterations. The Planner now recognizes when no new corroborating step is available and lets the Critic's existing max-iterations escalation path handle natural convergence instead.
- **Fixed** (while adding the temporal anomaly scan): an initial version flagged "elevated weekend activity" against a flat 12% threshold, which false-positives on any ledger with roughly calendar-uniform transaction dates — 2 of every 7 days are naturally a weekend (~28.6%), so ordinary, non-anomalous data regularly exceeded 12%. The threshold now compares the observed rate against that natural baseline and only flags a material deviation above it (validated against all 5 `test-data/` fixtures plus the sample dataset — no decision outcome changed except the removal of this false positive).

## Source Correction
The module's fraud-cycle framework was originally scoped from an AI-generated summary of a forensic-accounting textbook. Reading the actual source text (Pedneault, Rudewicz, Sheetz & Silverstone, *Forensic Accounting and Fraud Investigation*, CPE Edition, 2012) surfaced two corrections:
- The 5th accounting cycle is **Capital Expenditures** (the financing/capital-acquisition cycle — debt, equity, interest, dividends), not "Monthly Reconciliations." The capital expenditures cycle test above is scoped to the real 5th cycle.
- **Beneish M-Score, Altman Z-Score, and Benford's Law are not covered by this book** — they're legitimate, widely-used forensic-accounting techniques from elsewhere in the field, kept in this module on their own merits, just not attributable to this particular source. The book's actual strength is investigative methodology: link-diagram/social-network analysis (density, connectivity, closeness, degree — see the relationship-network tool above), temporal analysis, documentary evidence, and casebook/report systems. The ACFE statistics and five-accounting-cycles framework elsewhere in this module were verified accurate against the book.

## Not Yet Implemented / Next Steps
- Real LLM-backed Planner/Critic (current agents use deterministic heuristics — scaffolded for swapping in GPT-4/Claude per the original architecture notes)
- Chart.js visualizations of multi-year trend lines (library is loaded but not yet wired into the UI)
- PDF export of the investigation report (JSON export is implemented)
- Further cycle-specific fraud tests (14 tools implemented so far): inventory-cycle tests (shrinkage analysis, physical-count variance, negative-balance detection), vendor-master red flags (PO-Box/employee-address matches, near-duplicate vendor names), an inferential-analysis/casebook evidence system per the book's Ch. 13-14 methodology, and a damage-quantification module (direct loss, consequential damages, mitigation factors) for the final report
- Multi-entity portfolio view / batch investigations
