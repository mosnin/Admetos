-- @admetos/collab on D1. Records are JSON in `body`; the columns beside it are what they are looked up by.
CREATE TABLE IF NOT EXISTS collab_rooms (
  org TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (org, id)
);

CREATE TABLE IF NOT EXISTS collab_updates (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  org TEXT NOT NULL,
  room TEXT NOT NULL,
  data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS collab_updates_room ON collab_updates (org, room, n);

CREATE TABLE IF NOT EXISTS collab_threads (
  org TEXT NOT NULL,
  id TEXT NOT NULL,
  room TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (org, id)
);
CREATE INDEX IF NOT EXISTS collab_threads_room ON collab_threads (org, room, created_at);

CREATE TABLE IF NOT EXISTS collab_comments (
  org TEXT NOT NULL,
  id TEXT NOT NULL,
  room TEXT NOT NULL,
  thread TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (org, id)
);
CREATE INDEX IF NOT EXISTS collab_comments_thread ON collab_comments (org, thread, created_at);

CREATE TABLE IF NOT EXISTS collab_notifications (
  org TEXT NOT NULL,
  id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  room TEXT,
  updated_at INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (org, id)
);
CREATE INDEX IF NOT EXISTS collab_notifications_inbox ON collab_notifications (org, recipient, updated_at DESC);

CREATE TABLE IF NOT EXISTS collab_versions (
  org TEXT NOT NULL,
  room TEXT NOT NULL,
  id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  body TEXT NOT NULL,
  state BLOB NOT NULL,
  PRIMARY KEY (org, room, id)
);
