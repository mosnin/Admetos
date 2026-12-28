-- Membership and effective library role share a lifetime. A removed member
-- cannot reclaim an old delegation by joining again. General editors retain
-- the existing team member permission set on upgrade.
ALTER TABLE team_member ADD COLUMN library_role TEXT NOT NULL DEFAULT 'editor'
 CHECK(library_role IN ('viewer','commenter','contributor','organizer','curator','editor','librarian'));
ALTER TABLE team_member ADD COLUMN role_revision INTEGER NOT NULL DEFAULT 0 CHECK(role_revision>=0);
