-- Admetos Drive (ADR 0053). Forward-only; the tests apply every file from empty.
--
-- Metadata only: the bytes live in R2 under o/<org>/<file>/<version>, a key
-- built from ids alone, so nothing a person typed ever names an object.

-- One row per workspace: its quota, what it uses, what uploads in flight have reserved.
-- The CHECK is the quota: a reservation that would pass it fails the statement.
CREATE TABLE org_usage (
  org_id TEXT PRIMARY KEY,
  personal INTEGER NOT NULL DEFAULT 0 CHECK (personal IN (0, 1)),
  quota_bytes INTEGER NOT NULL CHECK (quota_bytes >= 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  -- Set when the wallet refused the last storage charge: new bytes wait until a charge succeeds.
  writes_held INTEGER NOT NULL DEFAULT 0 CHECK (writes_held IN (0, 1)),
  -- Set by organization.deleted: the cron purges everything, nothing new is accepted.
  deleting INTEGER NOT NULL DEFAULT 0 CHECK (deleting IN (0, 1)),
  CHECK (used_bytes + reserved_bytes <= quota_bytes OR reserved_bytes = 0)
);

CREATE TABLE folder (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  space_kind TEXT NOT NULL CHECK (space_kind IN ('workspace', 'private', 'app')),
  -- The member (private) or app (app) the space belongs to; '' for the workspace space.
  space_ref TEXT NOT NULL,
  parent_id TEXT REFERENCES folder (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  trashed_at INTEGER,
  -- The folder whose trashing trashed this one; restoring that folder restores it.
  trashed_via TEXT,
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('user', 'agent', 'app')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX folder_parent ON folder (org_id, space_kind, space_ref, parent_id);

CREATE TABLE file (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  space_kind TEXT NOT NULL CHECK (space_kind IN ('workspace', 'private', 'app')),
  space_ref TEXT NOT NULL,
  folder_id TEXT REFERENCES folder (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  -- The current version, copied from file_version so a listing is one read.
  version INTEGER NOT NULL CHECK (version >= 1),
  version_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  sha256 TEXT NOT NULL,
  scan TEXT NOT NULL CHECK (scan IN ('pending', 'clean', 'blocked')),
  excerpt TEXT,
  trashed_at INTEGER,
  trashed_via TEXT,
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('user', 'agent', 'app')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX file_folder ON file (org_id, space_kind, space_ref, folder_id);
CREATE INDEX file_trash ON file (trashed_at) WHERE trashed_at IS NOT NULL;

CREATE TABLE file_version (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES file (id),
  org_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  object_key TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  -- 1 when this row brought the bytes (and counts against the quota); 0 when it reuses another version's object.
  counted INTEGER NOT NULL CHECK (counted IN (0, 1)),
  sha256 TEXT NOT NULL,
  media_type TEXT NOT NULL,
  scan TEXT NOT NULL CHECK (scan IN ('pending', 'clean', 'blocked')),
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('user', 'agent', 'app')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (file_id, version)
);
CREATE INDEX file_version_key ON file_version (object_key);

-- An upload in flight. The credential it is sent with is stored hashed.
CREATE TABLE upload (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  space_kind TEXT NOT NULL CHECK (space_kind IN ('workspace', 'private', 'app')),
  space_ref TEXT NOT NULL,
  folder_id TEXT,
  name TEXT NOT NULL,
  declared_type TEXT,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  parts INTEGER NOT NULL CHECK (parts BETWEEN 1 AND 10000),
  replace_file_id TEXT,
  -- Ids fixed at the start, so a repeated complete finds the same file.
  file_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  store_upload_id TEXT,
  -- The first bytes of part 1, hex, for sniffing at completion.
  head_hex TEXT,
  -- 'completing': one caller won the right to finish it; the cron finishes one left there.
  status TEXT NOT NULL CHECK (status IN ('open', 'completing', 'completed', 'aborted')),
  completing_at INTEGER,
  by_type TEXT NOT NULL CHECK (by_type IN ('user', 'agent', 'app')),
  by_id TEXT NOT NULL,
  trace_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX upload_open ON upload (status, expires_at);

CREATE TABLE upload_part (
  upload_id TEXT NOT NULL REFERENCES upload (id),
  n INTEGER NOT NULL CHECK (n >= 1),
  etag TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  sha256 TEXT NOT NULL,
  PRIMARY KEY (upload_id, n)
);

CREATE TABLE share (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('file', 'folder')),
  target_id TEXT NOT NULL,
  grantee_kind TEXT NOT NULL CHECK (grantee_kind IN ('person', 'agent', 'workspace', 'link')),
  -- The person, agent or workspace; '' for a link.
  grantee_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
  link_hash TEXT UNIQUE,
  expires_at INTEGER,
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('user', 'agent', 'app')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK ((grantee_kind = 'link') = (link_hash IS NOT NULL)),
  CHECK (grantee_kind <> 'link' OR (role = 'viewer' AND expires_at IS NOT NULL)),
  CHECK (grantee_kind <> 'workspace' OR grantee_id = org_id OR role = 'viewer')
);
CREATE INDEX share_target ON share (target_kind, target_id);
CREATE INDEX share_grantee ON share (grantee_kind, grantee_id);

-- Members who left: their private space is managed by the workspace's owners and admins.
CREATE TABLE departed (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (org_id, user_id)
);

-- A repeated write with the same key answers the first result.
CREATE TABLE idempotency (
  org_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, actor, key)
);

-- The most a workspace stored each UTC day: what storage is billed on.
CREATE TABLE storage_day (
  org_id TEXT NOT NULL,
  day TEXT NOT NULL,
  peak_bytes INTEGER NOT NULL CHECK (peak_bytes >= 0),
  billed TEXT CHECK (billed IN ('charged', 'free', 'refused')),
  PRIMARY KEY (org_id, day)
);
CREATE INDEX storage_day_unbilled ON storage_day (billed, day);

-- Full text: names and the first 32 KiB of text files. Rebuilt from file rows if lost.
CREATE VIRTUAL TABLE file_text USING fts5 (name, body, file_id UNINDEXED, org_id UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');

CREATE TABLE received_event (
  source TEXT NOT NULL CHECK (source IN ('accounts')),
  id TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (source, id)
);

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  data TEXT NOT NULL,
  trace_id TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX outbox_unsent ON outbox (sent_at, created_at);

-- Every change, append-only. Ids, never names or content.
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  org_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'app', 'system')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  trace_id TEXT
);
CREATE INDEX audit_org ON audit_log (org_id, at);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
