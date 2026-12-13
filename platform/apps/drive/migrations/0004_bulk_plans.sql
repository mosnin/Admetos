-- Bulk changes answer a plan first and change only what the plan named (ADR 0053 decision 17).
-- A plan holds ids and the state each file was in when it was planned, never a name or content.
CREATE TABLE bulk_plan (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  -- Who made it, `user:<id>` or `agent:<id>`: only they may apply it.
  actor TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('move', 'trash', 'restore')),
  -- JSON: [{file, to, state}], at most DRIVE_BULK_MAX_ITEMS.
  items TEXT NOT NULL,
  count INTEGER NOT NULL CHECK (count >= 0),
  digest TEXT NOT NULL,
  -- The plan this one takes back, when it was made by applying another.
  undoes TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  -- Set once, by the one apply that claims it; a second apply answers `result`.
  applied_at INTEGER,
  result TEXT
);
CREATE INDEX bulk_plan_expiry ON bulk_plan (expires_at);

-- Whether anyone else in a workspace still holds the same bytes, asked when a file is purged.
CREATE INDEX file_digest ON file (org_id, sha256) WHERE trashed_at IS NULL;
