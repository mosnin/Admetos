-- Preserve the request shape of older days during replay. A wallet charge
-- is idempotent only for a matching key AND body.
ALTER TABLE storage_day ADD COLUMN statement_version INTEGER NOT NULL DEFAULT 0 CHECK(statement_version IN (0,1));
ALTER TABLE storage_day ADD COLUMN ledger_id TEXT;
ALTER TABLE storage_day ADD COLUMN refusal TEXT CHECK(refusal IN ('budget_exceeded','insufficient_funds','over_per_action_cap'));
ALTER TABLE storage_day ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE storage_day ADD COLUMN attempted_at INTEGER;
ALTER TABLE storage_day ADD COLUMN lease_until INTEGER;
CREATE INDEX files_storage_attempt ON storage_day(coalesce(attempted_at,unixepoch(day)*1000+86400000),day,org_id) WHERE billed IS NULL;
CREATE INDEX files_storage_waiting ON storage_day(org_id,day) WHERE billed IS NULL;
CREATE UNIQUE INDEX files_storage_receipt ON storage_day(ledger_id) WHERE ledger_id IS NOT NULL;

-- Retry a failing publisher without permanently delaying other accounts.
ALTER TABLE outbox ADD COLUMN attempted_at INTEGER;
CREATE INDEX files_outbox_attempt ON outbox(coalesce(attempted_at,created_at),created_at) WHERE sent_at IS NULL;
CREATE INDEX files_outbox_waiting ON outbox(org_id,attempted_at,created_at) WHERE sent_at IS NULL AND attempted_at IS NOT NULL;
