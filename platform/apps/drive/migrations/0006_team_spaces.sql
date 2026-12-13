-- Team spaces (ADR 0053 decision 19): a fourth kind of space, one Accounts team's shared drive, whose
-- space_ref is the team's id. Drive never makes a team; it keeps only what Accounts hands it: which teams
-- exist in a workspace (and which were deleted), and who is in each, as each person's whole footing.
--
-- SQLite cannot change a CHECK in place, so the tables whose CHECKs name the space kinds are rebuilt, as 0005
-- rebuilt its tables: copied aside, dropped and filled again in the one transaction D1 applies a migration in,
-- with foreign keys checked when it commits.
PRAGMA defer_foreign_keys = true;

-- ---- folder ---------------------------------------------------------------------------------------------
CREATE TABLE folder_copy AS SELECT * FROM folder;
DROP TABLE folder;
CREATE TABLE folder (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  space_kind TEXT NOT NULL CHECK (space_kind IN ('workspace', 'private', 'app', 'team')),
  -- The member (private), app (app) or team (team) the space belongs to; '' for the workspace space.
  space_ref TEXT NOT NULL,
  parent_id TEXT REFERENCES folder (id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  trashed_at INTEGER,
  -- The folder whose trashing trashed this one; restoring that folder restores it.
  trashed_via TEXT,
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('user', 'agent', 'app')),
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (space_kind <> 'team' OR space_ref LIKE 'tem\_%' ESCAPE '\')
);
INSERT INTO folder (id, org_id, space_kind, space_ref, parent_id, name, trashed_at, trashed_via, created_by_type, created_by, created_at)
  SELECT id, org_id, space_kind, space_ref, parent_id, name, trashed_at, trashed_via, created_by_type, created_by, created_at FROM folder_copy;
DROP TABLE folder_copy;
CREATE INDEX folder_parent ON folder (org_id, space_kind, space_ref, parent_id);

-- ---- file -----------------------------------------------------------------------------------------------
CREATE TABLE file_copy AS SELECT * FROM file;
DROP TABLE file;
CREATE TABLE file (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  space_kind TEXT NOT NULL CHECK (space_kind IN ('workspace', 'private', 'app', 'team')),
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
  revision INTEGER NOT NULL DEFAULT 0,
  CHECK (space_kind <> 'team' OR space_ref LIKE 'tem\_%' ESCAPE '\')
);
INSERT INTO file (id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, trashed_at, trashed_via, created_by_type, created_by, created_at, updated_at, thumbnail, revision)
  SELECT id, org_id, space_kind, space_ref, folder_id, name, version, version_id, media_type, bytes, sha256, scan, excerpt, trashed_at, trashed_via, created_by_type, created_by, created_at, updated_at, thumbnail, revision FROM file_copy;
DROP TABLE file_copy;
CREATE INDEX file_folder ON file (org_id, space_kind, space_ref, folder_id);
CREATE INDEX file_trash ON file (trashed_at) WHERE trashed_at IS NOT NULL;
CREATE INDEX file_content ON file (org_id, space_kind, space_ref, sha256, bytes) WHERE trashed_at IS NULL;
CREATE INDEX file_digest ON file (org_id, sha256) WHERE trashed_at IS NULL;

-- ---- upload ---------------------------------------------------------------------------------------------
CREATE TABLE upload_copy AS SELECT * FROM upload;
DROP TABLE upload;
CREATE TABLE upload (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  space_kind TEXT NOT NULL CHECK (space_kind IN ('workspace', 'private', 'app', 'team')),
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
  -- A person's role as Drive last heard it, kept to the role changes Accounts hands over, so completing the
  -- upload asks their access as it is then (ADR 0053 decision 19). Unset for anyone else.
  by_role TEXT CHECK (by_role IS NULL OR by_role IN ('owner', 'admin', 'member')),
  trace_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK (by_type <> 'link' OR replace_file_id IS NULL)
);
INSERT INTO upload (id, org_id, token_hash, space_kind, space_ref, folder_id, name, declared_type, bytes, parts, replace_file_id, file_id, version_id, object_key, store_upload_id, head_hex, status, completing_at, by_type, by_id, trace_id, created_at, expires_at)
  SELECT id, org_id, token_hash, space_kind, space_ref, folder_id, name, declared_type, bytes, parts, replace_file_id, file_id, version_id, object_key, store_upload_id, head_hex, status, completing_at, by_type, by_id, trace_id, created_at, expires_at FROM upload_copy;
DROP TABLE upload_copy;
CREATE INDEX upload_open ON upload (status, expires_at);
CREATE INDEX upload_space ON upload (org_id, space_kind, space_ref, status);

-- ---- team: the teams Accounts says exist in a workspace ----------------------------------------------------
-- Made by `team.updated` (or a footing that names the team), never by Drive. A deleted team keeps its row,
-- stamped: its space's files stay, reached by the workspace's owners and admins only, and a late event cannot
-- bring the team back.
CREATE TABLE team (
  org_id TEXT NOT NULL,
  team_id TEXT NOT NULL CHECK (team_id LIKE 'tem\_%' ESCAPE '\'),
  deleted_at INTEGER,
  PRIMARY KEY (org_id, team_id)
);

-- ---- team_member: each person's teams, as their newest footing says -----------------------------------------
-- Replaced whole whenever a footing applies (`membershipChangeApplies` against member_mark), never merged, so
-- a team left is gone on the next call, whatever order the changes arrived in.
CREATE TABLE team_member (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id, team_id)
);
CREATE INDEX team_member_team ON team_member (org_id, team_id);
