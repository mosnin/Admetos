-- Stable keyset order even with equal timestamps. Retain the existing
-- indexes for compatibility with older REST Workers during rollout.
CREATE INDEX IF NOT EXISTS collab_mcp_threads
  ON collab_threads (org, room, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS collab_mcp_comments
  ON collab_comments (org, thread, room, created_at DESC, id DESC)
  WHERE json_extract(body, '$.deletedAt') IS NULL;
CREATE INDEX IF NOT EXISTS collab_mcp_activity
  ON collab_notifications (org, recipient, updated_at DESC, id DESC)
  WHERE room IS NOT NULL AND json_extract(body, '$.kind') = 'thread';
