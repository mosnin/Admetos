-- A reviewed copy is a new, ordinary app attachment. This short-lived
-- receipt routes the receiving account to the exact copy without exposing
-- either file in browser history. Keep the approval digest until it expires
-- even when a copy is deleted so a delayed retry will never recreate it.
CREATE TABLE files_app_receipt (
  id TEXT PRIMARY KEY,
  approval TEXT NOT NULL UNIQUE,
  org_id TEXT NOT NULL,
  person TEXT NOT NULL,
  app_id TEXT NOT NULL,
  origin TEXT NOT NULL,
  installation TEXT NOT NULL,
  action TEXT NOT NULL,
  stamp TEXT NOT NULL,
  file_id TEXT NOT NULL UNIQUE,
  version_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX files_app_receipt_expiry ON files_app_receipt(expires_at);
CREATE INDEX files_app_receipt_person ON files_app_receipt(org_id,person);
CREATE INDEX files_app_receipt_app ON files_app_receipt(org_id,app_id);
