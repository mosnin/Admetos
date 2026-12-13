-- Same bytes, stored once per space (ADR 0053 decision 16): an upload whose digest and size match a live
-- file in the same space points its version at that file's object instead of keeping a second copy.
CREATE INDEX file_content ON file (org_id, space_kind, space_ref, sha256, bytes) WHERE trashed_at IS NULL;
