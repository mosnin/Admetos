-- Example primary. Apply once as the database owner to an empty file.
-- Enable foreign keys on EVERY writer. Only a trusted policy publisher
-- maintains note_links and note_acl, never an MCP tool or a caller.
PRAGMA foreign_keys = ON;

CREATE TABLE note_links (
    issuer TEXT NOT NULL, app TEXT NOT NULL CHECK (app = 'notes'),
    workspace TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind = 'person'),
    subject TEXT NOT NULL, client_id TEXT NOT NULL,
    workspace_id TEXT NOT NULL, actor_id TEXT NOT NULL, grant_id TEXT PRIMARY KEY,
    role TEXT NOT NULL CHECK (role IN ('member','admin','owner')),
    membership_version INTEGER NOT NULL CHECK (membership_version BETWEEN 1 AND 9007199254740991),
    active INTEGER NOT NULL CHECK (active IN (0,1)),
    tool TEXT NOT NULL CHECK (tool = 'get_note'),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    UNIQUE (issuer, app, workspace, kind, subject, client_id),
    UNIQUE (workspace_id, actor_id, grant_id)
) STRICT;

-- Retire a link by marking it inactive. A changed link must advance
-- revision. Never replace, delete or recycle a grant or a tenant id.
CREATE TRIGGER link_changed BEFORE UPDATE ON note_links
WHEN NEW.revision <> OLD.revision + 1 OR NEW.grant_id <> OLD.grant_id
  OR NEW.issuer <> OLD.issuer OR NEW.app <> OLD.app OR NEW.workspace <> OLD.workspace
  OR NEW.kind <> OLD.kind OR NEW.subject <> OLD.subject OR NEW.client_id <> OLD.client_id
  OR NEW.workspace_id <> OLD.workspace_id OR NEW.actor_id <> OLD.actor_id
BEGIN
    SELECT RAISE(ABORT, 'Advance the grant revision');
END;
CREATE TRIGGER keep_link BEFORE DELETE ON note_links
BEGIN
    SELECT RAISE(ABORT, 'Deactivate the grant');
END;

CREATE TABLE notes (
    workspace_id TEXT NOT NULL, note_id TEXT NOT NULL, title TEXT NOT NULL,
    PRIMARY KEY (workspace_id, note_id)
) STRICT;

CREATE TABLE note_acl (
    workspace_id TEXT NOT NULL, actor_id TEXT NOT NULL, grant_id TEXT NOT NULL,
    note_id TEXT NOT NULL,
    PRIMARY KEY (workspace_id, actor_id, grant_id, note_id),
    FOREIGN KEY (workspace_id, actor_id, grant_id) REFERENCES note_links(workspace_id, actor_id, grant_id),
    FOREIGN KEY (workspace_id, note_id) REFERENCES notes(workspace_id, note_id) ON DELETE CASCADE
) STRICT;

CREATE INDEX note_acl_note ON note_acl (workspace_id, note_id);

-- Use insert and delete inside a transaction to change an assignment.
CREATE TRIGGER bump_assignment AFTER INSERT ON note_acl BEGIN
    UPDATE note_links SET revision = revision + 1 WHERE grant_id = NEW.grant_id;
END;
CREATE TRIGGER bump_withdrawal AFTER DELETE ON note_acl BEGIN
    UPDATE note_links SET revision = revision + 1 WHERE grant_id = OLD.grant_id;
END;
CREATE TRIGGER immutable_assignment BEFORE UPDATE ON note_acl BEGIN
    SELECT RAISE(ABORT, 'Use delete and insert');
END;
