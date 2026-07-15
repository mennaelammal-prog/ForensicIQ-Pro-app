-- Case memory store for the memory-augmented Planner agent.
-- Each row is a compact summary of a completed investigation that future
-- investigations can query against (same industry / overlapping risk areas).
CREATE TABLE IF NOT EXISTS case_memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  entity_name TEXT NOT NULL,
  industry TEXT NOT NULL,
  risk_areas TEXT NOT NULL,           -- JSON array of strings
  iterations INTEGER NOT NULL,
  confidence REAL NOT NULL,
  requires_human_review INTEGER NOT NULL DEFAULT 0,
  key_findings TEXT NOT NULL,         -- JSON array of strings
  recommendations TEXT NOT NULL,      -- JSON array of strings
  evidence_summary TEXT NOT NULL,     -- JSON array of {tool, finding, severity, confidence}
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_case_memories_industry ON case_memories(industry);
CREATE INDEX IF NOT EXISTS idx_case_memories_created_at ON case_memories(created_at);
