-- Review round 2 (ADR 0078 decisions 10 and 15; specs/candor.md "Records" and "Money").
--
-- reviews.idempotency_key: the caller's key for an import. Unique per workspace, so a retry or two imports
-- racing under one key make one review under the one charge billing replays.
--
-- disclosures: rebuilt so the receipt's key includes the evidence version. A session that reads a version, then
-- the next version a person confirmed, gets one receipt per version, each naming what was actually read.
-- A receipt is kept for the retention period (as before) and now changes only in its counters: views and
-- downloads only grow, last_at only moves forward, and reported_at is the batch report's mark. Every other
-- column is fixed once written, so the retention trigger cannot be sidestepped by moving last_at back.

ALTER TABLE reviews ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX reviews_idempotency ON reviews (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE disclosures_v2 (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  grant_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  evidence_version TEXT NOT NULL,
  viewer_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  ip_hmac TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  downloads INTEGER NOT NULL DEFAULT 0,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  reported_at TEXT,
  UNIQUE (org_id, session_hash, evidence_id, evidence_version, ip_hmac)
);
INSERT INTO disclosures_v2 (org_id, id, grant_id, evidence_id, evidence_version, viewer_id, session_hash, ip_hmac, views, downloads, first_at, last_at, reported_at)
  SELECT org_id, id, grant_id, evidence_id, evidence_version, viewer_id, session_hash, ip_hmac, views, downloads, first_at, last_at, reported_at FROM disclosures;
DROP TABLE disclosures;
ALTER TABLE disclosures_v2 RENAME TO disclosures;
CREATE INDEX disclosures_grant ON disclosures (org_id, grant_id);
CREATE INDEX disclosures_report ON disclosures (reported_at, last_at);

CREATE TRIGGER disclosures_no_delete BEFORE DELETE ON disclosures
WHEN julianday(old.last_at) > julianday('now') - coalesce((SELECT retention_days FROM org_settings WHERE org_id = old.org_id), 365)
BEGIN SELECT RAISE(ABORT, 'disclosure receipts are kept for the retention period'); END;

CREATE TRIGGER disclosures_counters_only BEFORE UPDATE ON disclosures
WHEN new.org_id IS NOT old.org_id OR new.id IS NOT old.id OR new.grant_id IS NOT old.grant_id OR new.evidence_id IS NOT old.evidence_id
  OR new.evidence_version IS NOT old.evidence_version OR new.viewer_id IS NOT old.viewer_id OR new.session_hash IS NOT old.session_hash
  OR new.ip_hmac IS NOT old.ip_hmac OR new.first_at IS NOT old.first_at
  OR new.views < old.views OR new.downloads < old.downloads OR new.last_at < old.last_at
BEGIN SELECT RAISE(ABORT, 'a disclosure receipt changes only its counters'); END;
