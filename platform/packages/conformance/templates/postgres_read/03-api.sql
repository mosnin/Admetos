-- Three fixed statements in the same private schema. Use exactly one
-- non-login, non-superuser owner with no BYPASSRLS or role inheritance.
-- Grant the runtime EXECUTE on these functions only after commit.
SET LOCAL search_path = pg_catalog, pg_temp;

CREATE FUNCTION admetos_read.identify(text,text,text,text,text,text)
RETURNS TABLE (issuer text, app text, workspace text, kind text, subject text, client_id text,
               workspace_id text, actor_id text, grant_id text, revision text,
               membership_version text, role text, active boolean, tool text)
LANGUAGE sql STABLE STRICT SECURITY DEFINER ROWS 2 SET search_path = pg_catalog, pg_temp AS $$
  SELECT g.issuer, g.app, g.workspace, g.kind, g.subject, g.client_id,
         g.workspace_id, g.actor_id, g.grant_id::text, g.revision::text,
         g.membership_version::text, g.role, g.active, g.tool
  FROM admetos_read.active_links g
  WHERE g.issuer=$1 COLLATE "C" AND g.app=$2 COLLATE "C" AND g.workspace=$3 COLLATE "C"
    AND g.kind=$4 COLLATE "C" AND g.subject=$5 COLLATE "C" AND g.client_id=$6 COLLATE "C"
    AND g.active AND g.valid_until > statement_timestamp()
  LIMIT 2
$$;

CREATE FUNCTION admetos_read.admit(text,text,text,text,text,text,text,text)
RETURNS TABLE (issuer text, app text, workspace text, kind text, subject text, client_id text,
               workspace_id text, actor_id text, grant_id text, revision text,
               membership_version text, role text, active boolean, tool text,
               object_id text, minimum_role text, granted boolean)
LANGUAGE sql STABLE STRICT SECURITY DEFINER ROWS 2 SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.issuer, a.app, a.workspace, a.kind, a.subject, a.client_id,
         a.workspace_id, a.actor_id, a.grant_id::text, a.revision::text,
         a.membership_version::text, a.role, a.active, a.tool,
         a.object_id, a.minimum_role, a.active
  FROM admetos_read.assigned_records a
  WHERE a.issuer=$1 COLLATE "C" AND a.app=$2 COLLATE "C" AND a.workspace=$3 COLLATE "C"
    AND a.kind=$4 COLLATE "C" AND a.subject=$5 COLLATE "C" AND a.client_id=$6 COLLATE "C"
    AND a.tool=$7 COLLATE "C" AND a.object_id=$8 COLLATE "C"
    AND a.active AND a.valid_until > statement_timestamp()
  LIMIT 2
$$;

CREATE FUNCTION admetos_read.project(uuid,text,text,text,bigint,text)
RETURNS TABLE (grant_id text, workspace_id text, actor_id text, revision text,
               tool text, object_id text, minimum_role text, granted boolean, document jsonb)
LANGUAGE sql STABLE STRICT SECURITY DEFINER ROWS 2 SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.grant_id::text, r.workspace_id, r.actor_id, r.revision::text,
         r.tool, r.object_id, r.minimum_role, r.active, r.document
  FROM admetos_read.projected_records r
  WHERE r.grant_id=$1 AND r.workspace_id=$2 COLLATE "C" AND r.actor_id=$3 COLLATE "C"
    AND r.tool=$4 COLLATE "C" AND r.revision=$5 AND r.object_id=$6 COLLATE "C"
    AND r.active AND CASE r.minimum_role
      WHEN 'owner' THEN r.role='owner'
      WHEN 'admin' THEN r.role IN ('admin','owner')
      WHEN 'member' THEN r.role IN ('member','admin','owner')
      ELSE false END
    AND jsonb_typeof(r.document)='object'
    AND octet_length(r.document::text) <= 65536
  LIMIT 2
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA admetos_read FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA admetos_read FROM PUBLIC;
