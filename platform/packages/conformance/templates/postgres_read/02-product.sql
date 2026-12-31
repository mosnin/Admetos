-- Replace this table and the three private views with the reviewed
-- product joins. Here links and assignments are the entire access policy.
-- No sample actors, memberships or records are created by this migration.
SET LOCAL search_path = pg_catalog, pg_temp;
CREATE TABLE admetos_read.records (
  object_id admetos_read.ref PRIMARY KEY CHECK (object_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  workspace_id admetos_read.ref NOT NULL REFERENCES admetos_read.workspaces,
  actor_id admetos_read.ref NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 160),
  UNIQUE(object_id,workspace_id,actor_id)
);
ALTER TABLE admetos_read.targets ADD FOREIGN KEY (object_id,workspace_id,actor_id)
  REFERENCES admetos_read.records(object_id,workspace_id,actor_id) ON DELETE CASCADE;

-- Real products should also check current application membership, status,
-- account mapping and the membership watermark in this view.
CREATE VIEW admetos_read.active_links WITH (security_barrier = true) AS
SELECT l.*, '__APP__'::text AS app, 'person'::text AS kind, 'get_record'::text AS tool
FROM admetos_read.links l
CROSS JOIN LATERAL (
  SELECT 1 FROM admetos_read.assignments a WHERE a.grant_id=l.grant_id LIMIT 1
) AS assigned
WHERE l.active AND l.valid_until > statement_timestamp();

-- No title is requested by this view. Use the exact product ownership
-- predicate at both admission and projection.
CREATE VIEW admetos_read.assigned_records WITH (security_barrier = true) AS
SELECT g.*, a.object_id, a.minimum_role
FROM admetos_read.active_links g
JOIN admetos_read.assignments a USING (grant_id,workspace_id,actor_id)
JOIN admetos_read.records r USING (object_id,workspace_id,actor_id);

CREATE VIEW admetos_read.projected_records WITH (security_barrier = true) AS
SELECT a.grant_id, a.workspace_id, a.actor_id, a.revision, a.tool, a.active, a.role,
       a.object_id, a.minimum_role, jsonb_build_object('title',r.title) AS document
FROM admetos_read.assigned_records a
JOIN admetos_read.records r USING (object_id,workspace_id,actor_id);
