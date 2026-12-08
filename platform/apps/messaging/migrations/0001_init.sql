-- Account-level messaging (ADR 0037). Handles belong to a person across every
-- workspace; routes, grants and prompts belong to a person in one workspace.
-- Times are epoch milliseconds. Codes and nonces are stored as SHA-256 hex.

-- A handle a person linked: one address on one channel. Verified addresses
-- have one owner; a pending one is the person's own claim until proven.
CREATE TABLE handles (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  -- Normalized (contracts normalizeAddress). NULL while a Telegram handle waits for its first message.
  address TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'verified')),
  is_primary INTEGER NOT NULL DEFAULT 0,
  -- Approval prompts may go here.
  approvals INTEGER NOT NULL DEFAULT 1,
  stopped_at INTEGER,
  provider TEXT NOT NULL,
  -- What the provider assigned for it (an iMessage line assignment), to release.
  assignment TEXT,
  -- The conversation and line the person last wrote in, to answer there.
  conversation TEXT,
  line TEXT,
  last_inbound_at INTEGER,
  verified_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX handles_person ON handles (person_id);
CREATE UNIQUE INDEX handles_verified_address ON handles (channel, address) WHERE status = 'verified';
CREATE UNIQUE INDEX handles_person_address ON handles (person_id, channel, address);

-- The two-way proof for a pending handle. `stage` send: waiting for the
-- person to send code1 from the handle; confirm: code2 went to the handle and
-- waits to be typed on the page.
CREATE TABLE verifications (
  handle_id TEXT PRIMARY KEY REFERENCES handles (id) ON DELETE CASCADE,
  stage TEXT NOT NULL CHECK (stage IN ('send', 'confirm')),
  code1_hash TEXT NOT NULL,
  -- Shown again on the page while it waits; only the hash matches inbound.
  code1 TEXT NOT NULL,
  code2_hash TEXT,
  sent_to TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
CREATE INDEX verifications_code1 ON verifications (code1_hash);

-- Per person: quiet hours, and the workspace a message goes to when the person is in several.
CREATE TABLE settings (
  person_id TEXT PRIMARY KEY,
  quiet_start TEXT,
  quiet_end TEXT,
  time_zone TEXT,
  default_org TEXT,
  updated_at INTEGER NOT NULL
);

-- Where a person's messages go in a workspace, and whether approval prompts reach them there.
CREATE TABLE routes (
  person_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  destination TEXT NOT NULL,
  approvals INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, org_id)
);
CREATE INDEX routes_org ON routes (org_id);

-- Who else may text the person in a workspace. The route's destination may always answer.
CREATE TABLE grants (
  person_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  sender TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (person_id, org_id, sender)
);
CREATE INDEX grants_org ON grants (org_id, sender);

-- The consent record: every verification, removal, STOP, START, route and grant change.
-- Kept until the person's account is erased; never holds an address or text.
CREATE TABLE consents (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  handle_id TEXT,
  org_id TEXT,
  kind TEXT NOT NULL,
  detail TEXT,
  at INTEGER NOT NULL
);
CREATE INDEX consents_person ON consents (person_id, at);

-- Messages in both directions. Text is kept only as long as it is needed:
-- inbound until MESSAGE_RETENTION_MS, outbound until it is sent.
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  person_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  handle_id TEXT,
  channel TEXT,
  -- in: the destination key; out: the sender key.
  party TEXT NOT NULL,
  text TEXT,
  status TEXT NOT NULL,
  reason TEXT,
  idempotency_key TEXT,
  reply_to TEXT,
  provider_message_id TEXT,
  send_after INTEGER,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX messages_idempotency ON messages (org_id, party, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX messages_inbox ON messages (org_id, party, direction, read_at, created_at);
CREATE INDEX messages_person ON messages (person_id, direction, created_at);
CREATE INDEX messages_deferred ON messages (status, send_after);

-- Provider deliveries already handled: the webhook id is stable across retries.
CREATE TABLE deliveries (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

-- A prompt for a held call, sent to one verified handle of one person.
CREATE TABLE prompts (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  handle_id TEXT NOT NULL,
  approval TEXT NOT NULL,
  nonce_hash TEXT NOT NULL,
  may_approve INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  answered_at INTEGER,
  decision TEXT,
  closed_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (approval, person_id)
);
CREATE INDEX prompts_handle ON prompts (handle_id, nonce_hash);
CREATE INDEX prompts_org ON prompts (org_id, approval);

-- Workspaces whose Govern approval events the service reads (a pull consumer each).
CREATE TABLE consumers (
  org_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);

-- Accounts lifecycle events already applied.
CREATE TABLE lifecycle_events (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);

-- com.admetos.messaging.* events, written in the change's own batch and published by the cron.
CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  data TEXT NOT NULL,
  traceparent TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX outbox_unsent ON outbox (sent_at, created_at);
