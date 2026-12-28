-- Assignment is an annotation, one per Files thread. Completion is the
-- thread's resolved flag and the text stays on its original comment.
CREATE TABLE collab_file_work (
  org TEXT NOT NULL,
  thread TEXT NOT NULL,
  file_id TEXT NOT NULL,
  assignee TEXT NOT NULL,
  assigned_by TEXT NOT NULL,
  due_day TEXT NOT NULL,
  revision TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (org,thread),
  FOREIGN KEY (org,thread) REFERENCES collab_threads(org,id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX collab_work_revision ON collab_file_work(org,revision);
CREATE INDEX collab_work_file ON collab_file_work(org,file_id);
CREATE INDEX collab_work_assignee ON collab_file_work(org,assignee,due_day,revision);
CREATE INDEX collab_work_sender ON collab_file_work(org,assigned_by,due_day,revision);
CREATE VIEW collab_work_items AS
  SELECT a.*,t.room,json_extract(t.body,'$.resolved') AS resolved
  FROM collab_file_work a JOIN collab_threads t ON t.org=a.org AND t.id=a.thread
  WHERE EXISTS (SELECT 1 FROM collab_comments c WHERE c.org=t.org AND c.thread=t.id
    AND json_extract(c.body,'$.deletedAt') IS NULL);
