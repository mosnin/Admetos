-- File requests (ADR 0053 decision 18): a link on a folder that lets anyone holding it upload into that
-- folder and see nothing else. The request is a share (`grantee_kind = 'link'`, `role = 'upload'`), and what
-- it brings in is attributed to it: a new actor kind, `link`, whose id is the share's.
--
-- SQLite cannot change a CHECK in place, so the tables whose CHECKs name the actor kinds, and the share
-- table, are rebuilt. D1 applies a migration in one transaction; the parent tables are copied aside, dropped
-- and filled again, so a child row (a version, an upload's part) is orphaned only inside the transaction and
-- found again before it commits.
PRAGMA defer_foreign_keys = true;

-- ---- share: the upload role, a request's note and its caps ---------------------------------------------
CREATE TABLE share_copy AS SELECT * FROM share;
DROP TABLE share;
CREATE TABLE share (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('file', 'folder')),
  target_id TEXT NOT NULL,
  grantee_kind TEXT NOT NULL CHECK (grantee_kind IN ('person', 'agent', 'workspace', 'link')),
  -- The person, agent or workspace; '' for a link.
  grantee_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor', 'upload')),
  link_hash TEXT UNIQUE,
  expires_at INTEGER,
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('user', 'agent', 'app')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- A file request only: the line its maker wrote for whoever uploads, and its maker's role when they made it
  -- (who may still keep it open is asked again on every call, ADR 0053 decision 18).
  note TEXT CHECK (note IS NULL OR length(note) <= 200),
  maker_role TEXT CHECK (maker_role IS NULL OR maker_role IN ('owner', 'admin', 'member')),
  -- The caps, and what uploads through it hold of them: in flight and finished. The CHECKs are the caps, so a
  -- reservation that would pass one fails its statement.
  max_files INTEGER,
  max_bytes INTEGER,
  used_files INTEGER NOT NULL DEFAULT 0 CHECK (used_files >= 0),
  used_bytes INTEGER NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  CHECK ((grantee_kind = 'link') = (link_hash IS NOT NULL)),
  CHECK (grantee_kind <> 'link' OR (role IN ('viewer', 'upload') AND expires_at IS NOT NULL)),
  CHECK (grantee_kind <> 'workspace' OR grantee_id = org_id OR role = 'viewer'),
  CHECK (role <> 'upload' OR (grantee_kind = 'link' AND target_kind = 'folder' AND created_by_type = 'user' AND maker_role IS NOT NULL AND max_files IS NOT NULL AND max_bytes IS NOT NULL)),
  CHECK (max_files IS NULL OR used_files <= max_files),
  CHECK (max_bytes IS NULL OR used_bytes <= max_bytes)
);
INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at)
  SELECT id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at FROM share_copy;
DROP TABLE share_copy;
CREATE INDEX share_target ON share (target_kind, target_id);
CREATE INDEX share_grantee ON share (grantee_kind, grantee_id);

-- ---- file: made by a link ---------------------------------------------------------------------------------
CREATE TABLE file_copy AS SELECT * FROM file;
DROP TABLE file;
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
  -- 'link': uploaded through a file request; created_by is the request's share id.
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('user', 'agent', 'app', 'link')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  thumbnail INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, trashed_at, trashed_via, created_by_type, created_by, created_at, updated_at, thumbnail, revision)
  SELECT id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, trashed_at, trashed_via, created_by_type, created_by, created_at, updated_at, thumbnail, revision FROM file_copy;
DROP TABLE file_copy;
CREATE INDEX file_folder ON file (org_id, space_kind, space_ref, folder_id);
CREATE INDEX file_trash ON file (trashed_at) WHERE trashed_at IS NOT NULL;
CREATE INDEX file_content ON file (org_id, space_kind, space_ref, sha256, bytes) WHERE trashed_at IS NULL;
CREATE INDEX file_digest ON file (org_id, sha256) WHERE trashed_at IS NULL;

-- ---- file_version: made by a link ---------------------------------------------------------------------------
CREATE TABLE file_version_copy AS SELECT * FROM file_version;
DROP TABLE file_version;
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
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('user', 'agent', 'app', 'link')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (file_id, version)
);
INSERT INTO file_version (id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at)
  SELECT id, file_id, org_id, version, object_key, bytes, counted, sha256, media_type, scan, created_by_type, created_by, created_at FROM file_version_copy;
DROP TABLE file_version_copy;
CREATE INDEX file_version_key ON file_version (object_key);

-- ---- upload: begun through a link ------------------------------------------------------------------------
CREATE TABLE upload_copy AS SELECT * FROM upload;
DROP TABLE upload;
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
  -- 'link': begun through a file request, whose share id is by_id. It never replaces a file.
  by_type TEXT NOT NULL CHECK (by_type IN ('user', 'agent', 'app', 'link')),
  by_id TEXT NOT NULL,
  trace_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK (by_type <> 'link' OR replace_file_id IS NULL)
);
INSERT INTO upload (id, org_id, token_hash, space_kind, space_ref, folder_id, name, declared_type, bytes, parts, replace_file_id, file_id, version_id, object_key, store_upload_id, head_hex, status, completing_at, by_type, by_id, trace_id, created_at, expires_at)
  SELECT id, org_id, token_hash, space_kind, space_ref, folder_id, name, declared_type, bytes, parts, replace_file_id, file_id, version_id, object_key, store_upload_id, head_hex, status, completing_at, by_type, by_id, trace_id, created_at, expires_at FROM upload_copy;
DROP TABLE upload_copy;
CREATE INDEX upload_open ON upload (status, expires_at);

-- ---- audit_log: a link acted ------------------------------------------------------------------------------
-- Dropping a table fires no trigger, so the append-only log is copied, not rewritten: every row comes back.
CREATE TABLE audit_log_copy AS SELECT * FROM audit_log;
DROP TABLE audit_log;
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  org_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'agent', 'app', 'link', 'system')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  trace_id TEXT
);
INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
  SELECT id, at, org_id, actor_type, actor_id, action, target, detail, trace_id FROM audit_log_copy;
DROP TABLE audit_log_copy;
CREATE INDEX audit_org ON audit_log (org_id, at);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- ---- member_mark: the newest membership version applied per person ------------------------------------
-- Accounts' role changes arrive in any order. A change applies only when it is not older than the newest one
-- applied (`membershipChangeApplies`), so a demotion delivered before an earlier promotion still wins. The
-- mark outlives the membership: a removal never resets it.
CREATE TABLE member_mark (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version >= 1),
  PRIMARY KEY (org_id, user_id)
);
