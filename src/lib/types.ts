// Shared server-side types for the case-memory API (D1-backed).
// The heavy forensic computation (Beneish/Altman/Benford/etc.) runs entirely
// client-side in public/static/lib/*.js — the server only persists and
// retrieves compact case summaries so the Planner agent can learn from
// prior investigations ("memory-augmented planning").

export interface EvidenceSummary {
  tool: string
  finding: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  confidence: number
}

export interface CaseMemoryRecord {
  id?: number
  case_id: string
  entity_name: string
  industry: string
  risk_areas: string[]
  iterations: number
  confidence: number
  requires_human_review: boolean
  key_findings: string[]
  recommendations: string[]
  evidence_summary: EvidenceSummary[]
  created_at?: string
}

export type Bindings = {
  DB: D1Database
}
