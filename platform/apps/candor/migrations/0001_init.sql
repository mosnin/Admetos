-- Candor (ADR 0078, specs/candor.md). Every table has org_id and every query filters on it.
-- Times are ISO 8601 UTC text (`2026-12-19T12:00:00.000Z`), which sorts as it reads.
-- No column holds document bytes, a raw email address, a raw network address or key material,
-- except viewers.sealed_identity (AES-256-GCM ciphertext) and viewers.dek_wrapped.

-- ---- members and their sessions (a cache of Accounts; ADR 0002) -------------------------

-- One row per person Candor has seen in a workspace. Removal and erasure keep the row, so the
-- newest membership_version applied survives them (membershipChangeApplies). display_name comes
-- from the ID token at sign-in and is the only name Candor holds; erasure clears it.
CREATE TABLE members (
  org_id TEXT NOT NULL,
  account_sub TEXT NOT NULL,
  role TEXT CHECK (role IS NULL OR role IN ('owner', 'admin', 'member')),
  membership_version INTEGER,
  teams_json TEXT NOT NULL DEFAULT '[]',
  display_name TEXT,
  removed_at TEXT,
  erased_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, account_sub)
);

-- A member's browser session; id_hash is SHA-256 of the cookie value. Keyed by sid for back-channel logout.
CREATE TABLE member_sessions (
  org_id TEXT NOT NULL,
  id_hash TEXT NOT NULL PRIMARY KEY,
  account_sub TEXT NOT NULL,
  sid TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX member_sessions_member ON member_sessions (org_id, account_sub);
CREATE INDEX member_sessions_sid ON member_sessions (sid);

-- ---- workspace settings ------------------------------------------------------------------

CREATE TABLE org_settings (
  org_id TEXT NOT NULL PRIMARY KEY,
  slug TEXT UNIQUE,
  retention_days INTEGER NOT NULL DEFAULT 365 CHECK (retention_days >= 365),
  llm_opt_in INTEGER NOT NULL DEFAULT 0 CHECK (llm_opt_in IN (0, 1)),
  domain_allow_json TEXT NOT NULL DEFAULT '[]',
  domain_deny_json TEXT NOT NULL DEFAULT '[]',
  nda_text_hash TEXT,
  nda_revision INTEGER NOT NULL DEFAULT 0,
  theme_json TEXT NOT NULL DEFAULT '{}',
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- ---- the trust page and changesets ---------------------------------------------------------

CREATE TABLE trust_pages (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  current_version INTEGER NOT NULL DEFAULT 0,
  published_version INTEGER,
  state TEXT NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'published', 'withdrawn')),
  created_at TEXT NOT NULL
);
CREATE INDEX trust_pages_org ON trust_pages (org_id);

CREATE TABLE trust_page_versions (
  org_id TEXT NOT NULL,
  page_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  published_at TEXT,
  PRIMARY KEY (org_id, page_id, version)
);
CREATE TRIGGER trust_page_versions_no_update BEFORE UPDATE ON trust_page_versions BEGIN SELECT RAISE(ABORT, 'trust page versions are append-only'); END;
CREATE TRIGGER trust_page_versions_no_delete BEFORE DELETE ON trust_page_versions BEGIN SELECT RAISE(ABORT, 'trust page versions are append-only'); END;

CREATE TABLE changesets (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('trust_page', 'answer', 'evidence_meta')),
  target_id TEXT NOT NULL,
  base_version INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'proposed' CHECK (state IN ('proposed', 'applied', 'rejected', 'superseded')),
  proposed_by TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX changesets_target ON changesets (org_id, target_kind, target_id);

-- ---- evidence (bytes stay in Drive, ADR 0078 decision 4) -----------------------------------

CREATE TABLE evidence (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  drive_urn TEXT NOT NULL,
  drive_version_id TEXT,
  title TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('public', 'nda', 'approval')),
  valid_from TEXT,
  valid_until TEXT,
  watermark INTEGER NOT NULL DEFAULT 1 CHECK (watermark IN (0, 1)),
  allow_download INTEGER NOT NULL DEFAULT 0 CHECK (allow_download IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_confirmation', 'expired', 'withdrawn')),
  citation_urns_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX evidence_org ON evidence (org_id, status);
CREATE INDEX evidence_drive ON evidence (org_id, drive_urn);

-- ---- answers (cite or reject, decision 12) --------------------------------------------------

CREATE TABLE answers (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  current_version INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK (state IN ('draft', 'needs_human', 'approved', 'stale', 'retired')),
  created_at TEXT NOT NULL
);
CREATE INDEX answers_org ON answers (org_id, state);

CREATE TABLE answer_versions (
  org_id TEXT NOT NULL,
  answer_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  text TEXT NOT NULL,
  citations_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(citations_json) AND json_type(citations_json) = 'array'),
  state TEXT NOT NULL CHECK (state IN ('draft', 'needs_human', 'approved', 'stale', 'retired')),
  created_by TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, answer_id, version),
  CHECK (state <> 'approved' OR json_array_length(citations_json) > 0)
);
CREATE TRIGGER answer_versions_no_update BEFORE UPDATE ON answer_versions BEGIN SELECT RAISE(ABORT, 'answer versions are append-only'); END;
CREATE TRIGGER answer_versions_no_delete BEFORE DELETE ON answer_versions BEGIN SELECT RAISE(ABORT, 'answer versions are append-only'); END;

-- ---- reviews ---------------------------------------------------------------------------------

CREATE TABLE reviews (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  scalar_org_urn TEXT,
  deal_urn TEXT,
  source_drive_urn TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'received' CHECK (state IN ('received', 'drafting', 'in_review', 'approved', 'submitted', 'archived')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  submitted_at TEXT
);
CREATE INDEX reviews_org ON reviews (org_id, state);

CREATE TABLE review_items (
  org_id TEXT NOT NULL,
  review_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  question_json TEXT NOT NULL,
  draft TEXT,
  answer_id TEXT,
  answer_version INTEGER,
  citations_json TEXT NOT NULL DEFAULT '[]',
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'drafted', 'needs_human', 'approved')),
  PRIMARY KEY (org_id, review_id, item_id)
);

-- ---- guests (ADR 0078 decisions 3, 5, 9, 10) ---------------------------------------------------

-- A guest bound to one org. email_hmac is a keyed HMAC of the normalised address; the address
-- itself is only in sealed_identity, under a per-viewer data key wrapped by the KEK (kek_id).
CREATE TABLE viewers (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  email_hmac TEXT NOT NULL,
  sealed_identity TEXT,
  dek_wrapped TEXT,
  kek_id TEXT,
  pseudonym TEXT NOT NULL,
  created_at TEXT NOT NULL,
  erased_at TEXT,
  UNIQUE (org_id, email_hmac)
);

CREATE TABLE otp_codes (
  org_id TEXT NOT NULL,
  email_hmac TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  ip_hmac TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, email_hmac)
);
CREATE INDEX otp_codes_expiry ON otp_codes (expires_at);

CREATE TABLE viewer_sessions (
  org_id TEXT NOT NULL,
  id_hash TEXT NOT NULL PRIMARY KEY,
  viewer_id TEXT NOT NULL,
  grant_id TEXT,
  expires_at TEXT NOT NULL,
  ended_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX viewer_sessions_viewer ON viewer_sessions (org_id, viewer_id);

CREATE TABLE access_requests (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  viewer_id TEXT NOT NULL,
  evidence_ids_json TEXT NOT NULL,
  reason TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'granted', 'denied', 'expired')),
  decided_by TEXT,
  decided_at TEXT,
  work_urn TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX access_requests_org ON access_requests (org_id, state);

CREATE TABLE grants (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  viewer_id TEXT NOT NULL,
  request_id TEXT UNIQUE,
  evidence_ids_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  max_views INTEGER,
  views INTEGER NOT NULL DEFAULT 0,
  allow_download INTEGER NOT NULL DEFAULT 0 CHECK (allow_download IN (0, 1)),
  watermark INTEGER NOT NULL DEFAULT 1 CHECK (watermark IN (0, 1)),
  nda_revision INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'suspended', 'revoked', 'expired')),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX grants_viewer ON grants (org_id, viewer_id);

CREATE TABLE nda_acceptances (
  org_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  viewer_id TEXT NOT NULL,
  nda_hash TEXT NOT NULL,
  nda_revision INTEGER NOT NULL,
  at TEXT NOT NULL,
  ip_hmac TEXT,
  country TEXT,
  PRIMARY KEY (org_id, grant_id, nda_revision)
);
CREATE TRIGGER nda_acceptances_no_update BEFORE UPDATE ON nda_acceptances BEGIN SELECT RAISE(ABORT, 'NDA acceptances are append-only'); END;
CREATE TRIGGER nda_acceptances_no_delete BEFORE DELETE ON nda_acceptances BEGIN SELECT RAISE(ABORT, 'NDA acceptances are append-only'); END;

-- A watermarked copy in Candor's Drive app space, deleted from Drive when its grant ends.
CREATE TABLE renditions (
  org_id TEXT NOT NULL,
  id TEXT NOT NULL PRIMARY KEY,
  grant_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  drive_urn TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX renditions_grant ON renditions (org_id, grant_id);

-- ---- the disclosure log (decision 6) -------------------------------------------------------------

CREATE TABLE disclosure_log (
  org_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  entry_json TEXT NOT NULL,
  receipt_id TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (org_id, seq)
);
CREATE TRIGGER disclosure_log_no_update BEFORE UPDATE ON disclosure_log BEGIN SELECT RAISE(ABORT, 'the disclosure log is append-only'); END;
CREATE TRIGGER disclosure_log_no_delete BEFORE DELETE ON disclosure_log BEGIN SELECT RAISE(ABORT, 'the disclosure log is append-only'); END;

CREATE TABLE log_anchors (
  org_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  head_hash TEXT NOT NULL,
  sig TEXT NOT NULL,
  kid TEXT NOT NULL,
  published_event_id TEXT,
  at TEXT NOT NULL,
  PRIMARY KEY (org_id, seq)
);
CREATE TRIGGER log_anchors_no_update BEFORE UPDATE ON log_anchors BEGIN SELECT RAISE(ABORT, 'log anchors are append-only'); END;
CREATE TRIGGER log_anchors_no_delete BEFORE DELETE ON log_anchors BEGIN SELECT RAISE(ABORT, 'log anchors are append-only'); END;

-- ---- the platform's plumbing ------------------------------------------------------------------

-- Events wait here until the cron publishes them (ADR 0060: one envelope id and idempotency key for
-- life, backoff, dead letters a person can redrive). status/attempts/next_at/claim_id follow
-- DeliveryState from @admetos/contracts.
CREATE TABLE outbox (
  org_id TEXT NOT NULL,
  event_id TEXT NOT NULL PRIMARY KEY,
  type TEXT NOT NULL,
  subject TEXT,
  envelope TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'dead')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at TEXT NOT NULL,
  claim_id TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  dead_at TEXT,
  redriven_at TEXT
);
CREATE INDEX outbox_due ON outbox (status, next_at);

-- Deliveries from the bus already applied, by (org, event id). Bookkeeping, pruned after 7 days.
CREATE TABLE received_events (
  org_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL,
  received_at TEXT NOT NULL,
  PRIMARY KEY (org_id, event_id)
);
CREATE INDEX received_events_at ON received_events (received_at);

-- One bus subscription per manifest filter per workspace while ADR 0013 is proposed. The signing
-- secret is sealed with SUBSCRIPTION_SECRET_KEY, additional data `<org>/<subscription id>`.
CREATE TABLE subscriptions (
  org_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  filter TEXT NOT NULL,
  sealed_secret TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (org_id, subscription_id),
  UNIQUE (org_id, filter)
);

CREATE TABLE meter_outbox (
  org_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  meter TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  created_at TEXT NOT NULL,
  sent_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, idempotency_key)
);

-- ---- what ends access (Accounts lifecycle) ------------------------------------------------------

-- A workspace deleted, or Candor removed from it: every token for it is refused (src/lifecycle.ts).
CREATE TABLE ended_orgs (
  org_id TEXT NOT NULL PRIMARY KEY,
  reason TEXT NOT NULL CHECK (reason IN ('organization_deleted', 'installation_removed')),
  ended_at TEXT NOT NULL
);

-- Agents Accounts revoked. Never lifted here: a new agent gets a new id.
CREATE TABLE revoked_agents (
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  revoked_at TEXT NOT NULL,
  PRIMARY KEY (org_id, agent_id)
);

-- Signing keys an operator retired (ADR 0028), refused by every isolate, not only the one that
-- heard the event. Platform-wide, so org_id is the org the event arrived in.
CREATE TABLE retired_kids (
  org_id TEXT NOT NULL,
  kid TEXT NOT NULL PRIMARY KEY,
  retired_at TEXT NOT NULL
);
