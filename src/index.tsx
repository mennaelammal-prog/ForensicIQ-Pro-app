import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { serveStatic } from 'hono/cloudflare-workers'
import { renderer } from './renderer'
import type { Bindings, CaseMemoryRecord } from './lib/types'

const app = new Hono<{ Bindings: Bindings }>()

app.use('/api/*', cors())
app.use('/static/*', serveStatic({ root: './public' }))
app.use(renderer)

// ---------------------------------------------------------------------------
// Case Memory API — backs the memory-augmented Planner agent.
// The frontend investigation engine (public/static/lib/*.js) calls these
// endpoints to (a) look up similar prior cases before planning, and
// (b) persist a summary once an investigation concludes.
// ---------------------------------------------------------------------------

app.get('/api/memory/similar', async (c) => {
  const { env } = c
  const industry = c.req.query('industry') || ''
  const riskArea = c.req.query('risk_area') || ''
  const limit = Math.min(Number(c.req.query('limit') || 5), 20)

  if (!env.DB) return c.json({ cases: [] })

  try {
    const { results } = await env.DB.prepare(
      `SELECT * FROM case_memories
       WHERE industry = ?1 OR risk_areas LIKE ?2
       ORDER BY created_at DESC LIMIT ?3`
    ).bind(industry, `%${riskArea}%`, limit).all()

    const cases = (results || []).map((r: any) => ({
      ...r,
      risk_areas: JSON.parse(r.risk_areas || '[]'),
      key_findings: JSON.parse(r.key_findings || '[]'),
      recommendations: JSON.parse(r.recommendations || '[]'),
      evidence_summary: JSON.parse(r.evidence_summary || '[]'),
      requires_human_review: !!r.requires_human_review
    }))
    return c.json({ cases })
  } catch (e: any) {
    return c.json({ cases: [], error: String(e) })
  }
})

app.post('/api/memory/cases', async (c) => {
  const { env } = c
  if (!env.DB) return c.json({ success: false, error: 'DB not bound' }, 500)

  const body = await c.req.json<CaseMemoryRecord>()
  if (!body?.case_id || !body?.entity_name) {
    return c.json({ success: false, error: 'case_id and entity_name are required' }, 400)
  }

  try {
    await env.DB.prepare(
      `INSERT INTO case_memories
       (case_id, entity_name, industry, risk_areas, iterations, confidence,
        requires_human_review, key_findings, recommendations, evidence_summary)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`
    ).bind(
      body.case_id,
      body.entity_name,
      body.industry || 'unknown',
      JSON.stringify(body.risk_areas || []),
      body.iterations || 0,
      body.confidence || 0,
      body.requires_human_review ? 1 : 0,
      JSON.stringify(body.key_findings || []),
      JSON.stringify(body.recommendations || []),
      JSON.stringify(body.evidence_summary || [])
    ).run()

    return c.json({ success: true })
  } catch (e: any) {
    return c.json({ success: false, error: String(e) }, 500)
  }
})

app.get('/api/memory/cases', async (c) => {
  const { env } = c
  if (!env.DB) return c.json({ cases: [] })
  try {
    const { results } = await env.DB.prepare(
      `SELECT * FROM case_memories ORDER BY created_at DESC LIMIT 50`
    ).all()
    const cases = (results || []).map((r: any) => ({
      ...r,
      risk_areas: JSON.parse(r.risk_areas || '[]'),
      key_findings: JSON.parse(r.key_findings || '[]'),
      recommendations: JSON.parse(r.recommendations || '[]'),
      evidence_summary: JSON.parse(r.evidence_summary || '[]'),
      requires_human_review: !!r.requires_human_review
    }))
    return c.json({ cases })
  } catch (e: any) {
    return c.json({ cases: [], error: String(e) })
  }
})

app.get('/api/health', (c) => c.json({ status: 'ok', time: new Date().toISOString() }))

// ---------------------------------------------------------------------------
// Main app page
// ---------------------------------------------------------------------------
app.get('/', (c) => {
  return c.render(
    <div id="app" class="min-h-screen flex flex-col">
      {/* ================= Header ================= */}
      <header id="app-header" class="border-b border-slate-800 bg-slate-900/80 backdrop-blur sticky top-0 z-40">
        <div class="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex items-center justify-between gap-3">
          <div class="flex items-center gap-3 min-w-0">
            <div class="w-10 h-10 rounded-xl bg-gradient-to-br from-cyan-500 to-indigo-600 flex items-center justify-center shrink-0">
              <i class="fas fa-magnifying-glass-dollar text-lg"></i>
            </div>
            <div class="min-w-0">
              <h1 class="text-base sm:text-lg font-bold leading-tight truncate">ForensicIQ Pro <span class="text-cyan-400">v5.0</span></h1>
              <p class="text-[11px] sm:text-xs text-slate-400 truncate">Autonomous Multi-Agent Forensic Investigation Platform</p>
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <span id="db-status-badge" class="hidden sm:inline-flex items-center gap-1 text-xs px-2 py-1 rounded-full bg-slate-800 text-slate-400">
              <i class="fas fa-database"></i> Memory: checking…
            </span>
            <button id="btn-view-history" class="text-xs sm:text-sm px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
              <i class="fas fa-clock-rotate-left mr-1"></i><span class="hidden sm:inline">Case</span> History
            </button>
          </div>
        </div>
      </header>

      <main class="flex-1 max-w-7xl mx-auto w-full px-4 sm:px-6 py-6 space-y-6">

        {/* ================= Step 1: Data Import ================= */}
        <section id="import-section" class="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-6">
          <div class="flex items-center justify-between mb-4 flex-wrap gap-2">
            <h2 class="text-sm sm:base font-semibold flex items-center gap-2">
              <span class="w-6 h-6 rounded-full bg-cyan-500/20 text-cyan-400 text-xs flex items-center justify-center font-bold">1</span>
              Import Financial Data
            </h2>
            <div class="flex items-center gap-2 flex-wrap">
              <button id="btn-load-sample" class="text-xs sm:text-sm px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 transition-colors">
                <i class="fas fa-flask mr-1"></i> Load Sample Case
              </button>
              <button id="btn-manual-entry" class="text-xs sm:text-sm px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
                <i class="fas fa-keyboard mr-1"></i> Manual Entry
              </button>
              <button id="btn-reset-data" class="text-xs sm:text-sm px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
                <i class="fas fa-rotate-left mr-1"></i> Reset
              </button>
            </div>
          </div>

          <div
            id="drop-zone"
            class="relative border-2 border-dashed border-slate-700 rounded-xl p-8 sm:p-12 text-center cursor-pointer transition-all hover:border-cyan-500 hover:bg-cyan-500/5"
          >
            <input type="file" id="file-input" class="hidden" accept=".csv,.xlsx,.xls,.json" multiple />
            <i class="fas fa-cloud-arrow-up text-4xl text-slate-500 mb-3"></i>
            <p class="text-sm sm:text-base font-medium text-slate-200">Drag & drop files here, or click to browse</p>
            <p class="text-xs text-slate-500 mt-1">Accepts CSV, XLSX, XLS, or JSON — financial statements and/or transaction ledger</p>
            <button id="btn-browse" type="button" class="mt-4 text-xs sm:text-sm px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 transition-colors">
              <i class="fas fa-folder-open mr-1"></i> Browse Files
            </button>
            <p class="text-[11px] text-slate-600 mt-3">Tip: you can also paste (Ctrl/Cmd+V) CSV or JSON text anywhere on this page.</p>
          </div>

          <div id="import-status" class="mt-3 text-xs sm:text-sm text-slate-400"></div>

          <div id="dataset-preview" class="hidden mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div class="bg-slate-800/60 rounded-xl p-3">
              <p class="text-[11px] text-slate-500 uppercase tracking-wide">Entity</p>
              <p id="preview-entity" class="text-sm font-semibold truncate">—</p>
            </div>
            <div class="bg-slate-800/60 rounded-xl p-3">
              <p class="text-[11px] text-slate-500 uppercase tracking-wide">Financial Years</p>
              <p id="preview-years" class="text-sm font-semibold">—</p>
            </div>
            <div class="bg-slate-800/60 rounded-xl p-3">
              <p class="text-[11px] text-slate-500 uppercase tracking-wide">Transactions</p>
              <p id="preview-txns" class="text-sm font-semibold">—</p>
            </div>
          </div>
        </section>

        {/* ================= Step 2: Case Setup ================= */}
        <section id="setup-section" class="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-6">
          <h2 class="text-sm sm:base font-semibold flex items-center gap-2 mb-4">
            <span class="w-6 h-6 rounded-full bg-cyan-500/20 text-cyan-400 text-xs flex items-center justify-center font-bold">2</span>
            Case Setup
          </h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div class="lg:col-span-2">
              <label for="input-entity-name" class="block text-xs text-slate-400 mb-1">Entity Name</label>
              <input id="input-entity-name" type="text" placeholder="e.g. Meridian Global Holdings Inc." class="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-cyan-500" />
            </div>
            <div>
              <label for="input-industry" class="block text-xs text-slate-400 mb-1">Industry</label>
              <input id="input-industry" type="text" placeholder="e.g. Logistics" class="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-cyan-500" />
            </div>
            <div>
              <label for="input-risk-areas" class="block text-xs text-slate-400 mb-1">Risk Areas (comma-separated)</label>
              <input id="input-risk-areas" type="text" placeholder="revenue_recognition, related_parties" class="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-cyan-500" />
            </div>
          </div>
          <button id="btn-start-investigation" disabled class="mt-4 w-full sm:w-auto px-6 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-600 disabled:from-slate-700 disabled:to-slate-700 disabled:cursor-not-allowed disabled:text-slate-500 font-semibold text-sm transition-all">
            <i class="fas fa-play mr-2"></i>Start Investigation
          </button>
        </section>

        {/* ================= Agent Status Cards ================= */}
        <section id="agents-section" class="hidden grid grid-cols-1 sm:grid-cols-3 gap-3">
          {['planner', 'executor', 'critic'].map((agent) => (
            <div id={`agent-card-${agent}`} class="agent-card bg-slate-900/60 border border-slate-800 rounded-2xl p-4" data-agent={agent}>
              <div class="flex items-center justify-between">
                <span class="text-sm font-semibold capitalize">{agent} Agent</span>
                <span class="agent-status-pill text-[11px] px-2 py-1 rounded-full bg-slate-800 text-slate-400">IDLE</span>
              </div>
              <p class="agent-metric text-xs text-slate-500 mt-2">—</p>
            </div>
          ))}
        </section>

        {/* ================= Investigation Progress ================= */}
        <section id="progress-section" class="hidden bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-6">
          <h2 class="text-sm sm:base font-semibold mb-4 flex items-center gap-2">
            <i class="fas fa-diagram-project text-cyan-400"></i> Investigation Progress
            <span id="iteration-badge" class="ml-auto text-[11px] px-2 py-1 rounded-full bg-indigo-500/20 text-indigo-300">Iteration 0</span>
          </h2>
          <div id="steps-list" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"></div>
        </section>

        {/* ================= Evidence + Log (two columns) ================= */}
        <section id="evidence-log-section" class="hidden grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div class="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-6">
            <h2 class="text-sm sm:base font-semibold mb-4 flex items-center gap-2">
              <i class="fas fa-magnifying-glass text-amber-400"></i> Evidence Collected
              <span id="evidence-count-badge" class="ml-auto text-[11px] px-2 py-1 rounded-full bg-slate-800 text-slate-400">0</span>
            </h2>
            <div id="evidence-list" class="space-y-2 max-h-[480px] overflow-y-auto pr-1"></div>
          </div>
          <div class="bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-6">
            <h2 class="text-sm sm:base font-semibold mb-4 flex items-center gap-2">
              <i class="fas fa-terminal text-emerald-400"></i> System Log
            </h2>
            <div id="system-log" class="space-y-1 max-h-[480px] overflow-y-auto pr-1 font-mono text-xs"></div>
          </div>
        </section>

        {/* ================= Final Report ================= */}
        <section id="report-section" class="hidden bg-slate-900/60 border border-slate-800 rounded-2xl p-4 sm:p-6">
          <div class="flex items-center justify-between mb-4 flex-wrap gap-2">
            <h2 class="text-sm sm:base font-semibold flex items-center gap-2">
              <i class="fas fa-file-shield text-cyan-400"></i> Investigation Report
            </h2>
            <button id="btn-export-report" class="text-xs sm:text-sm px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors">
              <i class="fas fa-download mr-1"></i> Export JSON
            </button>
          </div>
          <div id="report-content"></div>
        </section>
      </main>

      {/* ================= Case History Modal ================= */}
      <div id="history-modal" class="hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
        <div class="bg-slate-900 border border-slate-800 rounded-2xl max-w-2xl w-full max-h-[80vh] overflow-hidden flex flex-col">
          <div class="flex items-center justify-between p-4 border-b border-slate-800">
            <h3 class="font-semibold text-sm"><i class="fas fa-clock-rotate-left mr-2"></i>Case Memory History</h3>
            <button id="btn-close-history" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
          </div>
          <div id="history-list" class="p-4 overflow-y-auto space-y-2"></div>
        </div>
      </div>

      {/* ================= Manual Entry Modal ================= */}
      <div id="manual-modal" class="hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
        <div class="bg-slate-900 border border-slate-800 rounded-2xl max-w-lg w-full max-h-[85vh] overflow-y-auto">
          <div class="flex items-center justify-between p-4 border-b border-slate-800 sticky top-0 bg-slate-900">
            <h3 class="font-semibold text-sm"><i class="fas fa-keyboard mr-2"></i>Manual Financial Entry (2 years)</h3>
            <button id="btn-close-manual" class="text-slate-400 hover:text-white"><i class="fas fa-times"></i></button>
          </div>
          <div id="manual-form-body" class="p-4 space-y-3"></div>
          <div class="p-4 border-t border-slate-800 sticky bottom-0 bg-slate-900">
            <button id="btn-manual-submit" class="w-full px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-sm font-semibold">Use This Data</button>
          </div>
        </div>
      </div>

      <footer class="text-center text-[11px] text-slate-600 py-6">
        ForensicIQ Pro v5.0 — Planner–Executor–Critic reflexion loop · Corroboration-gated confidence · Client-side analysis, no data leaves your browser except anonymized case-memory summaries.
      </footer>
    </div>
  )
})

export default app
