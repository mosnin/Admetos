-- D1 does not guarantee the SQLite connection's recursive trigger
-- setting. Reject conflicting insertions before replacement can remove
-- an existing grant. A grant's owner and remote identity never change.
CREATE TRIGGER local_links_no_replace BEFORE INSERT ON local_links
WHEN new.kind != 'person'
  OR EXISTS (SELECT 1 FROM local_links WHERE grant_id = new.grant_id)
  OR EXISTS (SELECT 1 FROM local_links WHERE issuer = new.issuer AND app_id = new.app_id
       AND org_id = new.org_id AND kind = new.kind AND subject = new.subject AND client_id = new.client_id)
BEGIN
  SELECT RAISE(ABORT,'expected a new person grant');
END;
