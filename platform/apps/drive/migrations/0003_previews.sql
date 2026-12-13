-- Previews (ADR 0053 decision 9): a thumbnail for an image and the text of a PDF, made in the background
-- once an upload is clean. One row per stored object, because a preview depends only on the bytes: the same
-- bytes stored once (decision 16) have one preview, and it goes when the object goes.
CREATE TABLE preview (
  object_key TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  media_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'none')),
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_at INTEGER,
  thumbnail INTEGER NOT NULL DEFAULT 0,
  text_bytes INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX preview_pending ON preview (created_at) WHERE state = 'pending';

-- Whether the file's current version has a thumbnail, copied here so a listing is still one read.
ALTER TABLE file ADD COLUMN thumbnail INTEGER NOT NULL DEFAULT 0;
