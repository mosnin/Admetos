-- M4: the trust page and the reviewer portal (ADR 0078 decisions 3, 5, 6, 9, 10 and 11;
-- specs/candor.md "Routes", "Retention").

-- ---- the NDA a guest accepts --------------------------------------------------------------

-- Every revision of a workspace's NDA text, kept for as long as an acceptance may point at it.
-- org_settings.nda_revision and nda_text_hash name the current one.
CREATE TABLE nda_texts (
  org_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  text TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, revision)
);
CREATE TRIGGER nda_texts_no_update BEFORE UPDATE ON nda_texts BEGIN SELECT RAISE(ABORT, 'NDA texts are append-only'); END;
CREATE TRIGGER nda_texts_no_delete BEFORE DELETE ON nda_texts BEGIN SELECT RAISE(ABORT, 'NDA texts are append-only'); END;

-- ---- codes and requests ----------------------------------------------------------------------

-- What a guest asked for waits with its code: nothing about an address is kept beyond a keyed
-- hash until the code is proven. A refused address gets a decoy row whose code nobody holds,
-- so the answers read the same either way (decision 9).
ALTER TABLE otp_codes ADD COLUMN evidence_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE otp_codes ADD COLUMN reason TEXT;

-- grant_id is reserved when the request is made, so the NDA acceptance can name the grant it is
-- for and the grant is created at most once (grants.id is its primary key).
ALTER TABLE access_requests ADD COLUMN grant_id TEXT;
ALTER TABLE access_requests ADD COLUMN tier TEXT CHECK (tier IS NULL OR tier IN ('nda', 'approval'));
ALTER TABLE access_requests ADD COLUMN nda_revision INTEGER;
ALTER TABLE access_requests ADD COLUMN nda_accepted_at TEXT;
CREATE UNIQUE INDEX access_requests_grant ON access_requests (grant_id);
CREATE INDEX access_requests_viewer ON access_requests (org_id, viewer_id);

-- A guest session belongs to one request (and so one grant) in one org.
ALTER TABLE viewer_sessions ADD COLUMN request_id TEXT;
ALTER TABLE viewer_sessions ADD COLUMN ip_hmac TEXT;

ALTER TABLE grants ADD COLUMN suspended_reason TEXT;
ALTER TABLE grants ADD COLUMN updated_at TEXT;
CREATE INDEX grants_state ON grants (state, expires_at);

-- ---- watermarked copies and what was seen --------------------------------------------------------

-- The rendition is a file in Candor's Drive app space: which evidence version it stamps, and the
-- Drive version of the rendition itself (read back exactly that version).
ALTER TABLE renditions ADD COLUMN evidence_version TEXT;
ALTER TABLE renditions ADD COLUMN rendition_version TEXT;

-- One `disclosure` record (a `run`): one guest session reading one item from one network address.
-- The pseudonym is the viewer's; views and downloads count the reads; reported_at is when the
-- batched `evidence.disclosed` event was queued.
CREATE TABLE disclosures (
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
  UNIQUE (org_id, session_hash, evidence_id, ip_hmac)
);
CREATE INDEX disclosures_grant ON disclosures (org_id, grant_id);
CREATE INDEX disclosures_report ON disclosures (reported_at, last_at);

-- Reads per grant per minute, for the signals (decision 10). Pruned after two days.
CREATE TABLE grant_hits (
  org_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  minute TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  downloads INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, grant_id, minute)
);

-- ---- retention (C1) ---------------------------------------------------------------------------------

-- The disclosure log and NDA acceptances refuse DELETE unless the row is older than the workspace's
-- retention (365 days at least; org_settings.retention_days when longer). UPDATE stays refused always.
DROP TRIGGER disclosure_log_no_delete;
CREATE TRIGGER disclosure_log_no_delete BEFORE DELETE ON disclosure_log
WHEN julianday(old.at) > julianday('now') - coalesce((SELECT retention_days FROM org_settings WHERE org_id = old.org_id), 365)
BEGIN SELECT RAISE(ABORT, 'the disclosure log is append-only'); END;

DROP TRIGGER nda_acceptances_no_delete;
CREATE TRIGGER nda_acceptances_no_delete BEFORE DELETE ON nda_acceptances
WHEN julianday(old.at) > julianday('now') - coalesce((SELECT retention_days FROM org_settings WHERE org_id = old.org_id), 365)
BEGIN SELECT RAISE(ABORT, 'NDA acceptances are append-only'); END;
