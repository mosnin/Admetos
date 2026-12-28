-- Workspace activity and direct-grant inventory use stable descending
-- cursors. The browser never receives link credentials or invitation text.
CREATE INDEX files_activity_actor ON audit_log(org_id,actor_type,actor_id,at DESC,id DESC);
CREATE INDEX files_activity_action ON audit_log(org_id,action,at DESC,id DESC);
CREATE INDEX files_exposure_by_org ON share(org_id,created_at DESC,id DESC)
 WHERE grantee_kind IN ('link','workspace');
CREATE INDEX files_external_by_target ON file_invitation(org_id,target_id,state,expires_at);
CREATE INDEX files_external_by_org ON file_invitation(org_id,created_at DESC,id DESC)
 WHERE state IN ('pending','accepted');
CREATE INDEX files_connected_by_org ON files_app_grant(org_id,created_at DESC,id DESC)
 WHERE revoked_at IS NULL;
