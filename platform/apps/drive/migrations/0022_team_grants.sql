-- Accounts teams can receive named grants. The roster is resolved on each
-- access. A deleted team no longer has grants on other libraries.
PRAGMA defer_foreign_keys = true;

-- ---- share ------------------------------------------------------------------------------------------------
CREATE TABLE share_copy AS SELECT * FROM share;
DROP TABLE share;
CREATE TABLE share (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('file', 'folder')),
  target_id TEXT NOT NULL,
  grantee_kind TEXT NOT NULL CHECK (grantee_kind IN ('person', 'agent', 'team', 'workspace', 'link')),
  -- The person, agent or workspace; '' for a link.
  grantee_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'commenter', 'editor', 'upload')),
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

CREATE TRIGGER notice_ended AFTER DELETE ON share BEGIN
 DELETE FROM files_notice WHERE share_id=old.id;
END;
CREATE TRIGGER files_links_policy BEFORE INSERT ON share WHEN NEW.grantee_kind='link'
 AND EXISTS(SELECT 1 FROM files_policy WHERE org_id=NEW.org_id AND allow_links=0)
 BEGIN SELECT RAISE(ABORT,'files_links_disabled'); END;

CREATE TRIGGER close_team_grants AFTER UPDATE OF deleted_at ON team
 WHEN NEW.deleted_at IS NOT NULL BEGIN
 DELETE FROM share WHERE org_id=NEW.org_id AND grantee_kind='team' AND grantee_id=NEW.team_id;
END;
CREATE TRIGGER active_team_grant BEFORE INSERT ON share
 WHEN NEW.grantee_kind='team' AND NOT EXISTS (
   SELECT 1 FROM team WHERE team_id=NEW.grantee_id AND org_id=NEW.org_id AND deleted_at IS NULL
 ) BEGIN SELECT RAISE(ABORT,'inactive_team'); END;
