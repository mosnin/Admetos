-- Review round 1 (ADR 0078 decisions 6, 10 and 15; specs/candor.md "Records" and "Retention").
--
-- org_settings.deny_email_hmacs_json: single addresses an owner or admin refused, stored only as the
-- workspace-scoped keyed hash Candor already uses to find a viewer (`email_hmac`), never as an address.
-- meter_outbox.next_at: when an unanswered charge is tried again; it backs off, so a billing outage of
-- hours does not use up the attempts.
-- log_prunes: one row per retention pass over the disclosure log, naming the last entry removed and its
-- hash. Verification accepts a missing prefix only when it ends exactly where a prune said it did.
-- disclosures: receipts are kept for the workspace's retention, enforced by the database as the log and
-- NDA acceptances are. Their counters still change in place while a session reads.

ALTER TABLE org_settings ADD COLUMN deny_email_hmacs_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE meter_outbox ADD COLUMN next_at TEXT;

CREATE TABLE log_prunes (
  org_id TEXT NOT NULL,
  through_seq INTEGER NOT NULL,
  through_hash TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (org_id, through_seq)
);
CREATE TRIGGER log_prunes_no_update BEFORE UPDATE ON log_prunes BEGIN SELECT RAISE(ABORT, 'log prunes are append-only'); END;
CREATE TRIGGER log_prunes_no_delete BEFORE DELETE ON log_prunes BEGIN SELECT RAISE(ABORT, 'log prunes are append-only'); END;

CREATE TRIGGER disclosures_no_delete BEFORE DELETE ON disclosures
WHEN julianday(old.last_at) > julianday('now') - coalesce((SELECT retention_days FROM org_settings WHERE org_id = old.org_id), 365)
BEGIN SELECT RAISE(ABORT, 'disclosure receipts are kept for the retention period'); END;
