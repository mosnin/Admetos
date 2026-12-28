-- Paging and permission reads identify a parent without knowing its
-- library. The space-first folder and target_kind-first share indexes do
-- not support these seeks.
CREATE INDEX files_parent_list ON file(folder_id,org_id,lower(name),id)
 WHERE trashed_at IS NULL AND scan='clean';
CREATE INDEX files_folder_parent ON folder(parent_id,org_id);
CREATE INDEX files_grant_lookup ON share(target_id,org_id,grantee_kind,grantee_id,expires_at);
