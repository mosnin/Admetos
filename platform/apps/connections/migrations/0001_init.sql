-- Account-level connections (ADR 0035). Forward-only: a later change is a new file.

-- One row per connected account at the provider. Tokens stay at the provider;
-- the account id is not a secret. A person's connection has owner_id; an org's
-- has none. created_by is cleared when its person is erased.
CREATE TABLE connections (
  id                  TEXT PRIMARY KEY,
  org_id              TEXT NOT NULL,
  owner_kind          TEXT NOT NULL CHECK (owner_kind IN ('person', 'org')),
  owner_id            TEXT,
  toolkit             TEXT NOT NULL,
  provider            TEXT NOT NULL,
  provider_account_id TEXT NOT NULL UNIQUE,
  provider_user_id    TEXT NOT NULL,
  status              TEXT NOT NULL CHECK (status IN ('pending', 'active', 'failed', 'revoked')),
  created_by          TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  -- Set once the provider confirmed a revoked connection is gone; the cron retries until then.
  removed_at          INTEGER,
  CHECK ((owner_kind = 'person') = (owner_id IS NOT NULL))
);
CREATE INDEX connections_org_toolkit ON connections (org_id, toolkit, status);
CREATE INDEX connections_owner ON connections (org_id, owner_kind, owner_id);
CREATE INDEX connections_unremoved ON connections (status, removed_at);

-- Who else may use a connection: `members`, `person:<id>`, `agent:<id>` or `app:<id>`.
CREATE TABLE grants (
  connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
  org_id        TEXT NOT NULL,
  grantee       TEXT NOT NULL,
  created_by    TEXT,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (connection_id, grantee)
);
CREATE INDEX grants_grantee ON grants (org_id, grantee);

-- Per-org switches. Instant is off until an admin turns it on.
CREATE TABLE org_settings (
  org_id          TEXT PRIMARY KEY,
  instant_enabled INTEGER NOT NULL DEFAULT 0 CHECK (instant_enabled IN (0, 1)),
  updated_by      TEXT,
  updated_at      INTEGER NOT NULL
);

-- Receipts: one row per call, append-only. Never arguments or results, only their hash.
CREATE TABLE calls (
  id             TEXT PRIMARY KEY,
  org_id         TEXT NOT NULL,
  app            TEXT NOT NULL,
  principal_kind TEXT NOT NULL CHECK (principal_kind IN ('person', 'agent', 'app')),
  principal_id   TEXT NOT NULL,
  actor          TEXT,
  tool           TEXT NOT NULL,
  toolkit        TEXT NOT NULL,
  source         TEXT CHECK (source IN ('connection', 'instant')),
  connection_id  TEXT,
  arguments_hash TEXT NOT NULL,
  outcome        TEXT NOT NULL,
  trace_id       TEXT,
  hold_id        TEXT,
  credits_micros INTEGER,
  created_at     INTEGER NOT NULL
);
CREATE INDEX calls_org ON calls (org_id, created_at);

-- Accounts lifecycle events already applied, so a redelivery is a no-op.
CREATE TABLE lifecycle_events (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  type        TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

-- Transactional outbox of com.admetos.connections.* events, written in the change's batch.
CREATE TABLE outbox (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL,
  type        TEXT NOT NULL,
  subject     TEXT NOT NULL,
  data        TEXT NOT NULL,
  actor_type  TEXT NOT NULL,
  actor_id    TEXT NOT NULL,
  traceparent TEXT,
  created_at  INTEGER NOT NULL,
  sent_at     INTEGER,
  attempts    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX outbox_unsent ON outbox (sent_at, created_at);
