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
  -- When the apply that holds it stops holding it. Null: never started. Past: whoever made it may resume it.
  claimed_until INTEGER,
  -- Set once every item has an outcome: the answer, and when it was finished.
  applied_at INTEGER,
  result TEXT
);
CREATE INDEX bulk_plan_expiry ON bulk_plan (expires_at);

-- One row per item of a plan that has been applied, written in the same transaction as the item's change, so
-- an apply that stops halfway leaves no changed file without its record, and a resume does only the rest.
CREATE TABLE bulk_plan_item (
  plan_id TEXT NOT NULL,
  n INTEGER NOT NULL CHECK (n >= 0),
  file_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('applied', 'skipped')),
  reason TEXT,
  -- For an applied item: the item that puts it back, JSON {file, to, state}.
  undo TEXT,
  PRIMARY KEY (plan_id, n)
);

-- Every change to a file moves its revision on, so a plan can tell that a file changed since it was planned
-- even when the change was undone (trashed and restored again). Background previews do not count.
ALTER TABLE file ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;

-- Whether anyone else in a workspace still holds the same bytes, asked when a file is purged.
CREATE INDEX file_digest ON file (org_id, sha256) WHERE trashed_at IS NULL;
