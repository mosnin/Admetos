-- Research (ADR 0033). Receipts are append-only and hold no content.
CREATE TABLE receipts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  app TEXT,
  agent_id TEXT,
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_ref TEXT,
  cost_micros INTEGER NOT NULL DEFAULT 0,
  result_hash TEXT NOT NULL,
  trace_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX receipts_org ON receipts (org_id, created_at);
CREATE TRIGGER receipts_no_update BEFORE UPDATE ON receipts BEGIN SELECT RAISE(ABORT, 'receipts are append-only'); END;
CREATE TRIGGER receipts_no_delete BEFORE DELETE ON receipts BEGIN SELECT RAISE(ABORT, 'receipts are append-only'); END;

-- Asynchronous task runs. Output is kept 7 days after the run ends, then cleared.
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  app TEXT,
  agent_id TEXT,
  processor TEXT NOT NULL,
  provider_ref TEXT NOT NULL UNIQUE,
  hold_id TEXT,
  ceiling_micros INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'completed', 'failed')),
  output TEXT,
  basis TEXT,
  error TEXT,
  receipt_id TEXT NOT NULL,
  final_receipt_id TEXT,
  traceparent TEXT,
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  polled_at INTEGER
);
CREATE INDEX tasks_org ON tasks (org_id, created_at);
CREATE INDEX tasks_running ON tasks (state, created_at);

-- Completion events wait here until the cron publishes them.
CREATE TABLE outbox (
  event_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  envelope TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX outbox_unsent ON outbox (sent_at, created_at);
