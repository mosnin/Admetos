-- Disposable example schema for an existing product. No default grants.
-- Apply only to a fresh test database. SQLite 3.37+ with foreign keys on.
PRAGMA foreign_keys = ON;
PRAGMA recursive_triggers = ON;

-- Bind one remote tenant to exactly one local workspace. A verified
-- account in that workspace maps to one local actor, even across clients.
CREATE TABLE workspace_links (
  issuer TEXT NOT NULL,
  app_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL UNIQUE,
  PRIMARY KEY (issuer,app_id,org_id),
  UNIQUE (issuer,app_id,org_id,workspace_id)
) STRICT, WITHOUT ROWID;
CREATE TABLE actor_links (
  workspace_id TEXT NOT NULL REFERENCES workspace_links(workspace_id),
  kind TEXT NOT NULL CHECK (kind IN ('person','agent')),
  subject TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id,kind,subject),
  UNIQUE (workspace_id,actor_id),
  UNIQUE (workspace_id,kind,subject,actor_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE local_links (
  grant_id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  app_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('person','agent')),
  subject TEXT NOT NULL,
  client_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('member','admin','owner','agent')),
  membership_version INTEGER CHECK (membership_version BETWEEN 1 AND 9007199254740991),
  active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0,1)),
  get_record INTEGER NOT NULL DEFAULT 0 CHECK (get_record IN (0,1)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  CHECK ((role = 'agent') = (kind = 'agent')),
  CHECK (kind = 'person' OR membership_version IS NULL),
  UNIQUE (issuer,app_id,org_id,kind,subject,client_id),
  UNIQUE (grant_id,workspace_id),
  FOREIGN KEY (issuer,app_id,org_id,workspace_id) REFERENCES workspace_links(issuer,app_id,org_id,workspace_id),
  FOREIGN KEY (workspace_id,kind,subject,actor_id) REFERENCES actor_links(workspace_id,kind,subject,actor_id)
) STRICT, WITHOUT ROWID;

CREATE TABLE records (
  workspace_id TEXT NOT NULL REFERENCES workspace_links(workspace_id),
  record_id TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  PRIMARY KEY (workspace_id,record_id)
) STRICT, WITHOUT ROWID;

-- Presence grants this link a specific object. Role ceilings still apply.
CREATE TABLE record_access (
  grant_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  admin_only INTEGER NOT NULL DEFAULT 0 CHECK (admin_only IN (0,1)),
  PRIMARY KEY (grant_id,workspace_id,record_id),
  FOREIGN KEY (grant_id,workspace_id) REFERENCES local_links(grant_id,workspace_id),
  FOREIGN KEY (workspace_id,record_id) REFERENCES records(workspace_id,record_id)
) STRICT, WITHOUT ROWID;

CREATE INDEX record_access_record ON record_access(workspace_id,record_id);

-- Never recycle a grant or silently rebind its owner. Keep tombstones
-- and advance both membership and local revisions in the trusted writer.
CREATE TRIGGER local_links_keep BEFORE DELETE ON local_links
BEGIN
  SELECT RAISE(ABORT,'deactivate the grant');
END;
CREATE TRIGGER local_links_version BEFORE UPDATE ON local_links
WHEN (new.grant_id,new.issuer,new.app_id,new.org_id,new.kind,new.subject,new.client_id,new.workspace_id,new.actor_id)
  IS NOT (old.grant_id,old.issuer,old.app_id,old.org_id,old.kind,old.subject,old.client_id,old.workspace_id,old.actor_id)
  OR new.revision != old.revision + 1
  OR coalesce(new.membership_version,0) < coalesce(old.membership_version,0)
BEGIN
  SELECT RAISE(ABORT,'invalid grant transition');
END;

-- An edit to an object ACL invalidates all outstanding reads on that
-- link. Only the product writer can change these rows.
CREATE TRIGGER record_access_add AFTER INSERT ON record_access
BEGIN
  UPDATE local_links SET revision = revision + 1 WHERE grant_id = new.grant_id;
END;
CREATE TRIGGER record_access_remove AFTER DELETE ON record_access
BEGIN
  UPDATE local_links SET revision = revision + 1 WHERE grant_id = old.grant_id;
END;
CREATE TRIGGER record_access_immutable BEFORE UPDATE ON record_access
BEGIN
  SELECT RAISE(ABORT,'replace the ACL in a transaction');
END;
