-- One application per product database. Run 01, 02 and 03 together in
-- one transaction as the restricted non-login owner. Keep the schema
-- off public data APIs. Only the separate ticket writer gets ledger access.
CREATE SCHEMA admetos_read;
REVOKE ALL ON SCHEMA admetos_read FROM PUBLIC;
SET LOCAL search_path = pg_catalog, pg_temp;

CREATE DOMAIN admetos_read.ref AS text COLLATE "C"
  CHECK (length(VALUE) BETWEEN 1 AND 256 AND VALUE = btrim(VALUE)
         AND VALUE !~ '[[:cntrl:]]');

-- An administrator links an Accounts workspace to a specific product
-- workspace. No actor, client or caller input can implicitly create it.
CREATE TABLE admetos_read.workspaces (
  workspace_id admetos_read.ref PRIMARY KEY,
  issuer admetos_read.ref NOT NULL,
  workspace admetos_read.ref NOT NULL,
  UNIQUE (workspace_id, issuer, workspace)
);

CREATE TABLE admetos_read.links (
  grant_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer admetos_read.ref NOT NULL,
  workspace admetos_read.ref NOT NULL,
  subject admetos_read.ref NOT NULL,
  client_id admetos_read.ref NOT NULL,
  workspace_id admetos_read.ref NOT NULL,
  actor_id admetos_read.ref NOT NULL,
  membership_version bigint NOT NULL CHECK (membership_version BETWEEN 1 AND 9007199254740991),
  role text COLLATE "C" NOT NULL CHECK (role IN ('member','admin','owner')),
  active boolean NOT NULL DEFAULT false,
  valid_until timestamptz NOT NULL CHECK (isfinite(valid_until)),
  revision bigint NOT NULL DEFAULT 1 CHECK (revision >= 1),
  UNIQUE (issuer, workspace, subject, client_id),
  UNIQUE (grant_id, workspace_id, actor_id),
  FOREIGN KEY (workspace_id, issuer, workspace) REFERENCES admetos_read.workspaces
    (workspace_id, issuer, workspace)
);

-- A globally unique record has exactly one owning workspace and actor. Different
-- clients still require separate assignments to the same object.
CREATE TABLE admetos_read.targets (
  object_id admetos_read.ref PRIMARY KEY,
  workspace_id admetos_read.ref NOT NULL REFERENCES admetos_read.workspaces,
  actor_id admetos_read.ref NOT NULL,
  UNIQUE (object_id, workspace_id, actor_id)
);
CREATE INDEX target_owner ON admetos_read.targets(workspace_id,actor_id);

CREATE TABLE admetos_read.assignments (
  grant_id uuid NOT NULL,
  object_id admetos_read.ref NOT NULL,
  workspace_id admetos_read.ref NOT NULL,
  actor_id admetos_read.ref NOT NULL,
  minimum_role text COLLATE "C" NOT NULL
    CHECK (minimum_role IN ('member','admin','owner')),
  PRIMARY KEY (grant_id, object_id),
  FOREIGN KEY (grant_id, workspace_id, actor_id)
    REFERENCES admetos_read.links(grant_id, workspace_id, actor_id),
  FOREIGN KEY (object_id, workspace_id, actor_id)
    REFERENCES admetos_read.targets(object_id, workspace_id, actor_id) ON DELETE CASCADE
);
CREATE INDEX assignment_target ON admetos_read.assignments(object_id,workspace_id,actor_id);

-- Grant identities are never recycled. Deactivate revoked links, never
-- reset an earlier revision. Administrative erasure must retire authority.
CREATE FUNCTION admetos_read.link_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'Deactivate the existing link'; END IF;
  IF ROW(NEW.grant_id, NEW.issuer, NEW.workspace, NEW.subject, NEW.client_id, NEW.workspace_id, NEW.actor_id)
     IS DISTINCT FROM
     ROW(OLD.grant_id, OLD.issuer, OLD.workspace, OLD.subject, OLD.client_id, OLD.workspace_id, OLD.actor_id)
     OR NEW.membership_version < OLD.membership_version THEN
    RAISE EXCEPTION 'Create a new identity under fresh authority';
  END IF;
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION admetos_read.link_revision() FROM PUBLIC;
CREATE TRIGGER advance_link BEFORE UPDATE ON admetos_read.links FOR EACH ROW
  EXECUTE FUNCTION admetos_read.link_revision();

CREATE TRIGGER retire_link BEFORE DELETE OR TRUNCATE ON admetos_read.links
  FOR EACH STATEMENT EXECUTE FUNCTION admetos_read.link_revision();

CREATE FUNCTION admetos_read.revise_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP NOT IN ('INSERT','DELETE') THEN RAISE EXCEPTION 'Replace assignments with delete and insert'; END IF;
  -- Each affected link advances once per statement. Foreign keys are
  -- immediate. Concurrent updates serialize on the same link.
  UPDATE admetos_read.links l SET revision=l.revision+1
    FROM (SELECT DISTINCT grant_id FROM changed) delta
    WHERE l.grant_id=delta.grant_id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION admetos_read.revise_assignment() FROM PUBLIC;
CREATE TRIGGER reject_retarget BEFORE UPDATE OR TRUNCATE ON admetos_read.assignments
  FOR EACH STATEMENT EXECUTE FUNCTION admetos_read.revise_assignment();
CREATE TRIGGER revise_added AFTER INSERT ON admetos_read.assignments
  REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION admetos_read.revise_assignment();
CREATE TRIGGER revise_removed AFTER DELETE ON admetos_read.assignments
  REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION admetos_read.revise_assignment();

REVOKE ALL ON ALL TABLES IN SCHEMA admetos_read FROM PUBLIC;
