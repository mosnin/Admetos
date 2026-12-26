-- These tables live in admetos-poggle-operations. Never apply here to Accounts.
CREATE TABLE IF NOT EXISTS oauth_registration(
  slot TEXT PRIMARY KEY CHECK(slot='poggle'),
  client_id TEXT NOT NULL,
  created INTEGER NOT NULL
) STRICT;

-- A grant belongs to an exact human membership and project. Only the digest
-- of the randomly generated secret is retained. Federated grants have no secret.
CREATE TABLE IF NOT EXISTS project_grants (
  id TEXT PRIMARY KEY,
  org TEXT NOT NULL,
  project TEXT NOT NULL,
  name TEXT NOT NULL,
  issuer TEXT NOT NULL,
  member TEXT NOT NULL,
  membership_version INTEGER NOT NULL,
  token_hash TEXT UNIQUE,
  subject TEXT,
  permissions TEXT NOT NULL CHECK(json_valid(permissions)),
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  revoked INTEGER,
  revoked_by TEXT,
  operation TEXT NOT NULL,
  CHECK((token_hash IS NULL) <> (subject IS NULL)),
  UNIQUE(org,issuer,operation)
) STRICT;
CREATE INDEX IF NOT EXISTS grants_by_workspace ON project_grants(org,created DESC);
CREATE UNIQUE INDEX IF NOT EXISTS grants_federated ON project_grants(org,subject) WHERE revoked IS NULL AND subject IS NOT NULL;

CREATE TABLE IF NOT EXISTS access_events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  org TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  ref TEXT NOT NULL,
  occurred INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS access_audit ON access_events(org,seq DESC);
CREATE TRIGGER IF NOT EXISTS access_minted AFTER INSERT ON project_grants
 BEGIN INSERT INTO access_events(org,actor,action,ref,occurred) VALUES(NEW.org,NEW.issuer,'grant.created',NEW.id,NEW.created); END;
CREATE TRIGGER IF NOT EXISTS access_revoked AFTER UPDATE OF revoked ON project_grants WHEN NEW.revoked IS NOT NULL AND OLD.revoked IS NULL
 BEGIN INSERT INTO access_events(org,actor,action,ref,occurred) VALUES(NEW.org,NEW.revoked_by,'grant.revoked',NEW.id,NEW.revoked); END;
