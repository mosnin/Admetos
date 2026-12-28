-- External grants are separate from link tokens, workspace membership and
-- direct internal shares. The recipient opts in with a verified account.
CREATE TABLE files_policy (
 org_id TEXT PRIMARY KEY,
 allow_external INTEGER NOT NULL DEFAULT 1 CHECK(allow_external IN (0,1)),
 allow_links INTEGER NOT NULL DEFAULT 1 CHECK(allow_links IN (0,1)),
 external_edits INTEGER NOT NULL DEFAULT 0 CHECK(external_edits IN (0,1)),
 private_start INTEGER NOT NULL DEFAULT 0 CHECK(private_start IN (0,1))
);
CREATE TABLE file_invitation (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, sender_id TEXT NOT NULL, sender_email TEXT NOT NULL,
 target_id TEXT NOT NULL, recipient_email TEXT NOT NULL COLLATE NOCASE,
 role TEXT NOT NULL CHECK(role IN ('viewer','commenter','editor')),
 note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=500),
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','accepted','revoked','declined')),
 accepted_by TEXT, accepted_org TEXT, accepted_at INTEGER,
 CHECK(state<>'accepted' OR (accepted_by IS NOT NULL AND accepted_org IS NOT NULL AND accepted_at IS NOT NULL))
);
CREATE UNIQUE INDEX file_invitation_recipient ON file_invitation(org_id,target_id,recipient_email)
 WHERE state IN ('pending','accepted');
CREATE INDEX invitations_for_recipient ON file_invitation(recipient_email,state,expires_at);
CREATE INDEX invitation_access ON file_invitation(accepted_by,accepted_org,state,target_id);
CREATE INDEX invitation_creator ON file_invitation(org_id,sender_id,created_at);
CREATE TABLE file_block (
 user_id TEXT NOT NULL, sender_id TEXT NOT NULL, sender_email TEXT NOT NULL, added_at INTEGER NOT NULL, reported INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id,sender_id)
);
CREATE TABLE file_access_request (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, target_id TEXT NOT NULL, requester_id TEXT NOT NULL,
 requester_org TEXT NOT NULL, requester_email TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('viewer','commenter','editor')), note TEXT NOT NULL CHECK(length(note)<=500),
 created_at INTEGER NOT NULL, decided_at INTEGER, decision TEXT CHECK(decision IN ('approved','declined')),
 decided_by TEXT
);
CREATE UNIQUE INDEX request_pending ON file_access_request(requester_id,target_id) WHERE decision IS NULL;
CREATE INDEX files_waiting ON file_access_request(org_id,decision,created_at);
CREATE INDEX files_replies ON file_access_request(requester_id,requester_org,decided_at);
CREATE TABLE files_throttle (
 user_id TEXT NOT NULL, operation TEXT NOT NULL, window INTEGER NOT NULL, uses INTEGER NOT NULL,
 PRIMARY KEY(user_id,operation)
);
CREATE TABLE file_guest_note (
 id TEXT PRIMARY KEY, invitation TEXT NOT NULL REFERENCES file_invitation(id) ON DELETE CASCADE,
 file_id TEXT NOT NULL, version_id TEXT NOT NULL, author_id TEXT NOT NULL,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000), created_at INTEGER NOT NULL
);
CREATE INDEX guest_thread ON file_guest_note(invitation,file_id,created_at);
ALTER TABLE upload ADD COLUMN guest_invite TEXT;
CREATE TABLE files_notice (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL, user_id TEXT NOT NULL, target_id TEXT NOT NULL, share_id TEXT,
 sender_id TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, seen_at INTEGER
);
CREATE INDEX files_notice_user ON files_notice(org_id,user_id,seen_at,created_at);
CREATE TRIGGER notice_ended AFTER DELETE ON share BEGIN
 DELETE FROM files_notice WHERE share_id=old.id;
END;
CREATE TRIGGER invitations_file_removed AFTER DELETE ON file BEGIN
 DELETE FROM file_guest_note WHERE file_id=old.id OR invitation IN (SELECT id FROM file_invitation WHERE target_id=old.id);
 DELETE FROM file_invitation WHERE target_id=old.id;
 DELETE FROM file_access_request WHERE target_id=old.id;
 DELETE FROM files_notice WHERE target_id=old.id;
END;
CREATE TRIGGER invitations_folder_removed AFTER DELETE ON folder BEGIN
 DELETE FROM file_guest_note WHERE file_id=old.id OR invitation IN (SELECT id FROM file_invitation WHERE target_id=old.id);
 DELETE FROM file_invitation WHERE target_id=old.id;
 DELETE FROM file_access_request WHERE target_id=old.id;
 DELETE FROM files_notice WHERE target_id=old.id;
END;

-- Recheck in the same transaction as publishing the guest's revision.
-- This protects the gap between the final R2 read and committing in D1.
CREATE TRIGGER guest_publication_guard BEFORE UPDATE OF status ON upload
WHEN NEW.status='completed' AND NEW.guest_invite IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'upload_target_unavailable') WHERE NOT EXISTS (
   WITH RECURSIVE path(id,parent) AS (
    SELECT id,folder_id FROM file WHERE id=NEW.replace_file_id AND org_id=NEW.org_id AND trashed_at IS NULL
    UNION SELECT f.id,f.parent_id FROM folder f JOIN path ON f.id=path.parent WHERE f.trashed_at IS NULL
   )
   SELECT 1 FROM file_invitation i JOIN files_policy p ON p.org_id=i.org_id
    WHERE i.id=NEW.guest_invite AND i.accepted_by=NEW.by_id AND i.org_id=NEW.org_id
    AND p.allow_external=1 AND p.external_edits=1 AND i.role='editor' AND i.state='accepted'
    AND i.expires_at>(SELECT created_at FROM file_version WHERE id=NEW.version_id)
    AND i.target_id IN (SELECT id FROM path)
    AND NOT EXISTS(SELECT 1 FROM file_block b WHERE b.user_id=NEW.by_id AND b.sender_id=i.sender_id)
 );
END;
CREATE TRIGGER files_links_policy BEFORE INSERT ON share WHEN NEW.grantee_kind='link'
 AND EXISTS(SELECT 1 FROM files_policy WHERE org_id=NEW.org_id AND allow_links=0)
 BEGIN SELECT RAISE(ABORT,'files_links_disabled'); END;
CREATE TRIGGER files_invitation_policy BEFORE INSERT ON file_invitation WHEN
 EXISTS(SELECT 1 FROM files_policy WHERE org_id=NEW.org_id AND (allow_external=0 OR (NEW.role='editor' AND external_edits=0)))
 OR (NEW.role='editor' AND NOT EXISTS(SELECT 1 FROM files_policy WHERE org_id=NEW.org_id AND external_edits=1))
 BEGIN SELECT RAISE(ABORT,'files_invitations_disabled'); END;
