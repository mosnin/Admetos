-- Activity, edit links and folders remembered by Stored (ADR 0053 decisions 23, 24 and 26).
--
-- An edit link is a link share with role `editor` on a file, and an upload through one replaces that file, so
-- the CHECKs of `share` and `upload` that ruled both out change. SQLite cannot change a CHECK in place, so both
-- tables are rebuilt as 0005, 0006 and 0007 rebuilt theirs, keeping every row, with foreign keys checked when
-- the migration's transaction commits.
PRAGMA defer_foreign_keys = true;

-- ---- share ------------------------------------------------------------------------------------------------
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
  CHECK (grantee_kind <> 'link' OR (role IN ('viewer', 'upload', 'editor') AND expires_at IS NOT NULL)),
  -- An edit link (ADR 0053 decision 24): on a file, made by a person, under the role they held, capped in uploads.
  CHECK (grantee_kind <> 'link' OR role <> 'editor' OR (target_kind = 'file' AND created_by_type = 'user' AND maker_role IS NOT NULL AND max_files IS NOT NULL)),
  CHECK (grantee_kind <> 'workspace' OR grantee_id = org_id OR role = 'viewer'),
  CHECK (role <> 'upload' OR (grantee_kind = 'link' AND target_kind = 'folder' AND created_by_type = 'user' AND maker_role IS NOT NULL AND max_files IS NOT NULL AND max_bytes IS NOT NULL)),
  CHECK (max_files IS NULL OR used_files <= max_files),
  CHECK (max_bytes IS NULL OR used_bytes <= max_bytes)
);
INSERT INTO share (id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at, note, maker_role, max_files, max_bytes, used_files, used_bytes) SELECT id, org_id, target_kind, target_id, grantee_kind, grantee_id, role, link_hash, expires_at, created_by_type, created_by, created_at, note, maker_role, max_files, max_bytes, used_files, used_bytes FROM share_copy;
DROP TABLE share_copy;
CREATE INDEX share_target ON share (target_kind, target_id);
CREATE INDEX share_grantee ON share (grantee_kind, grantee_id);

-- ---- upload -----------------------------------------------------------------------------------------------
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
  -- 'link': begun through a file request (a new file) or an edit link (a new version), whose share id is by_id.
  by_type TEXT NOT NULL CHECK (by_type IN ('user', 'agent', 'app', 'link')),
  by_id TEXT NOT NULL,
  -- A person's role as Drive last heard it, kept to the role changes Accounts hands over, so completing the
  -- upload asks their access as it is then (ADR 0053 decision 19). Unset for anyone else.
  by_role TEXT CHECK (by_role IS NULL OR by_role IN ('owner', 'admin', 'member')),
  trace_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
INSERT INTO upload (id, org_id, token_hash, space_kind, space_ref, folder_id, name, declared_type, bytes, parts, replace_file_id, file_id, version_id, object_key, store_upload_id, head_hex, status, completing_at, by_type, by_id, by_role, trace_id, created_at, expires_at) SELECT id, org_id, token_hash, space_kind, space_ref, folder_id, name, declared_type, bytes, parts, replace_file_id, file_id, version_id, object_key, store_upload_id, head_hex, status, completing_at, by_type, by_id, by_role, trace_id, created_at, expires_at FROM upload_copy;
DROP TABLE upload_copy;
CREATE INDEX upload_open ON upload (status, expires_at);
CREATE INDEX upload_space ON upload (org_id, space_kind, space_ref, status);

-- Edit links are off in a workspace until an owner or admin turns them on (decision 24).
ALTER TABLE org_usage ADD COLUMN edit_links INTEGER NOT NULL DEFAULT 0 CHECK (edit_links IN (0, 1));
-- When the sweep last brought what Stored is told up to date (decision 26): the least recent goes first.
ALTER TABLE org_usage ADD COLUMN memory_synced_at INTEGER;
-- The last remembered folder the memory sync read this round, by id; NULL once it has read them all.
ALTER TABLE org_usage ADD COLUMN memory_cursor TEXT;

-- A file's or a folder's activity is read from the append-only log by its target (decision 23).
CREATE INDEX audit_target ON audit_log (target, at);

-- A folder its owner asked Stored to remember (decision 26): who asked, when, and the role they hold as Drive last
-- heard it (moved by each role change, as a link's maker's is). Null: not remembered.
ALTER TABLE folder ADD COLUMN remember_by TEXT;
ALTER TABLE folder ADD COLUMN remember_at INTEGER;
ALTER TABLE folder ADD COLUMN remember_role TEXT CHECK (remember_role IS NULL OR remember_role IN ('owner', 'admin', 'member'));
-- How far the memory sync has read a remembered folder's tree: the pass it is in and the last file it read, in
-- (folder, id) order, so a tree bigger than one run is read whole across runs. Null: the next run starts a pass.
ALTER TABLE folder ADD COLUMN memory_pass TEXT;
ALTER TABLE folder ADD COLUMN memory_walk_folder TEXT;
ALTER TABLE folder ADD COLUMN memory_walk_file TEXT;
-- A folder's children, for the walk down a remembered tree.
CREATE INDEX folder_child ON folder (parent_id);
-- The files Stored was told it may read, at the version it was told of, so each change is told once.
CREATE TABLE memory_file (
  file_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  -- The pass of its folder's walk that last saw it; a whole pass that did not is what tells Stored it is gone.
  pass TEXT
);
CREATE INDEX memory_folder ON memory_file (folder_id);
