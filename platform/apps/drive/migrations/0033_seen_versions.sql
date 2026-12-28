-- Personal reading position for "Since you last opened". Historical reads
-- do not acknowledge later changes. Folder visits are unaffected.
ALTER TABLE file_preference ADD COLUMN opened_version TEXT;
ALTER TABLE file_preference ADD COLUMN opened_number INTEGER;
CREATE INDEX files_seen_versions ON file_preference(org_id,user_id,opened_number) WHERE opened_version IS NOT NULL;
