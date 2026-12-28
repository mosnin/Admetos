-- The digest stores random references and an acknowledgement cursor. Names,
-- addresses, comments and file contents stay in their original, live records.
CREATE TABLE files_digest (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  settings TEXT NOT NULL CHECK (json_valid(settings)),
  revision TEXT NOT NULL,
  window TEXT,
  entries TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(entries)),
  acknowledged TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(acknowledged)),
  delivery TEXT,
  delivered_at INTEGER,
  PRIMARY KEY(org_id,user_id)
);
