-- The private processor binding is a capability, not the workspace's
-- choice of automatic processing. Opt in independently in every account.
CREATE TABLE files_recognition (
  org_id TEXT PRIMARY KEY,
  automatic INTEGER NOT NULL CHECK(automatic IN(0,1)),
  revision INTEGER NOT NULL,
  changed_at INTEGER NOT NULL,
  changed_by TEXT NOT NULL
);

-- Existing recognized text is still searchable. Requests and outcomes
-- belong to the preview and disappear when the final reference is gone.
ALTER TABLE preview ADD COLUMN recognition TEXT CHECK(recognition IN ('manual','automatic','done','empty'));
ALTER TABLE preview ADD COLUMN needs_recognition INTEGER;
ALTER TABLE preview ADD COLUMN recognized_pages INTEGER NOT NULL DEFAULT 0;
