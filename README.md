# ForensicIQ Pro v5.0 — Autonomous Agent Edition

## Project Overview
- **Name**: ForensicIQ Pro v5.0
- **Goal**: An autonomous, multi-agent forensic financial investigation platform that ingests real financial statements and transaction ledgers, runs quantitative fraud-detection tools, and self-critiques its own confidence before concluding — escalating to a human reviewer when appropriate.
- **Architecture**: Planner → Executor → Critic agent triad running a **reflexion loop** (Diagnose → Execute → Critique → Replan), exactly as scoped in the original design brief recovered from the uploaded transcript (`genpark app1.txt`). This is a full rebuild — the original session's `forensiciq_v5_agent.html` / `ARCHITECTURE.md` files were never actually saved to this project, only described in that chat transcript.
- **File import problem — solved**: The original app had no working "attach file" affordance. This build adds a real, always-visible import surface directly inside the app (drag & drop, click-to-browse, paste-to-import, manual entry, sample dataset) — no dependency on the Genspark chat attachment button at all.

## Features Implemented
- ✅ **File Import** — drag & drop or click-to-browse CSV / XLSX / XLS / JSON (parsed **client-side** via SheetJS, no upload to any server), paste-to-import CSV/JSON text, manual 2-year entry form, and a seeded "Load Sample Case" demo dataset (with an intentional circular payment chain + Benford skew for demoing red flags).
- ✅ **Structured data models** — `InvestigationPlan`, `InvestigationStep`, `Evidence`, `CritiqueResult` (typed JS classes, never free-text plans).
- ✅ **Real forensic tool modules** (actual formulas, not mocked):
  - Beneish M-Score (8-variable earnings-manipulation model, with DSRI/TATA/SGAI drill-down)
  - Altman Z-Score / Z′-Score (auto-selects public vs. private-firm model)
  - Benford's Law first-digit test (Nigrini MAD statistic, ≥30 txn threshold)
  - Receivables growth vs. revenue growth + DSO trend
  - Related-party transaction materiality + circular payment-flow graph detection (DFS cycle search)
  - High-risk / secrecy-jurisdiction transaction scan
  - Gross margin trend anomaly detection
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
- **Financial statement model** (per year): `revenue, cogs, sga, netIncome, totalAssets, currentAssets, currentLiabilities, totalLiabilities, receivables, ppe, depreciation, ltDebt, cashFlowOps, retainedEarnings, ebit, marketValueEquity`
- **Transaction ledger model**: `date, description, counterparty, amount, account, isRelatedParty`
- **Storage**:
  - All forensic computation runs **entirely client-side** in the browser — no financial data is ever sent to the server.
  - **Cloudflare D1** (`webapp-production` database, table `case_memories`) stores only compact, anonymized case *summaries* (confidence, key findings, recommendations, evidence metadata) to power memory-augmented planning across sessions.
  - Falls back to `localStorage` automatically if D1 is not reachable.

## User Guide
1. **Import data**: drag a CSV/XLSX/JSON file onto the drop zone, click "Browse Files", paste CSV/JSON text anywhere on the page, use "Manual Entry" for a quick 2-year form, or click **"Load Sample Case"** for an instant demo with seeded red flags.
2. **Case Setup**: confirm/enter the Entity Name and Industry; optionally list risk areas to prioritize (e.g. `revenue_recognition, related_parties`).
3. Click **Start Investigation** — watch the Planner, Executor, and Critic agents work in real time: steps execute, evidence accumulates with corroboration links, and the system log narrates every decision.
4. Review the **Investigation Report**: confidence score, key findings, recommendations, and whether the case requires human review. Export the full structured report as JSON.
5. Click **Case History** in the header to review prior investigations stored in memory.

## Deployment
- **Platform**: Cloudflare Workers for Platform (Genspark-hosted account), Hono framework, edge runtime
- **Status**: ✅ Live — deployed and verified (page load, `/api/health`, `/api/memory/cases`, static assets all return 200; zero JS console errors)
- **Tech Stack**: Hono + TypeScript (backend/API) · Vanilla JS agent/tools engine (frontend, CDN-free logic) · Tailwind CSS (CDN) · Chart.js, SheetJS, dayjs (CDN) · Cloudflare D1 (case memory, managed database `d0b6a827-6055-413a-a96b-ad285906a11c-db`)
- **Local dev**: `npm run build && pm2 start ecosystem.config.cjs` (wrangler pages dev with local D1)
- **Last Updated**: 2026-07-15

## Not Yet Implemented / Next Steps
- Real LLM-backed Planner/Critic (current agents use deterministic heuristics — scaffolded for swapping in GPT-4/Claude per the original architecture notes)
- Chart.js visualizations of multi-year trend lines (library is loaded but not yet wired into the UI)
- PDF export of the investigation report (JSON export is implemented)
- Multi-entity portfolio view / batch investigations
- Production Cloudflare deployment (needs `wrangler d1 create` against a real account + `database_id` in `wrangler.jsonc`)
