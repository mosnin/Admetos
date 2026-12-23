-- M3: evidence on Drive (ADR 0078 decision 4, specs/candor.md "Records").
--
-- expiring_noticed_at: when the cron queued `evidence.expiring` for the current
-- valid_until; cleared whenever valid_until changes, so each validity date is
-- noticed exactly once.
-- withdrawn_reason: why an item left service. `member` (a person withdrew it),
-- `file_blocked` and `file_deleted` (Drive said so, decision 4). A withdrawn
-- item is never served again and never comes back; a new item is added instead.

ALTER TABLE evidence ADD COLUMN expiring_noticed_at TEXT;
ALTER TABLE evidence ADD COLUMN withdrawn_reason TEXT CHECK (withdrawn_reason IS NULL OR withdrawn_reason IN ('member', 'file_blocked', 'file_deleted'));
ALTER TABLE evidence ADD COLUMN created_by TEXT;
CREATE INDEX evidence_validity ON evidence (status, valid_until);
