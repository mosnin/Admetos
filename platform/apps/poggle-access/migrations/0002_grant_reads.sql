-- Poggle Control only. Preserve all grants and access history.
-- The implicit rowid suffix supplies reverse cursor order for activity pages.
CREATE INDEX IF NOT EXISTS grants_history_cursor ON project_grants(org);
CREATE INDEX IF NOT EXISTS grants_project_expiry ON project_grants(org,project,expires) WHERE revoked IS NULL;
CREATE INDEX IF NOT EXISTS grants_workspace_expiry ON project_grants(org,expires) WHERE revoked IS NULL;
