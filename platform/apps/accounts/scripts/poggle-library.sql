-- Apply only to POGGLE_CONTEXT. A release stays invisible until checked and selected.
CREATE TABLE IF NOT EXISTS poggle_library (
  organization TEXT NOT NULL, subject TEXT NOT NULL, revision TEXT NOT NULL,
  PRIMARY KEY(organization,subject)
);
CREATE TABLE IF NOT EXISTS poggle_pages (
  organization TEXT NOT NULL, subject TEXT NOT NULL, revision TEXT NOT NULL,
  id TEXT NOT NULL, space TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  version INTEGER NOT NULL, updated TEXT NOT NULL, parent TEXT, url TEXT NOT NULL,
  PRIMARY KEY(organization,subject,revision,id)
);
CREATE TABLE IF NOT EXISTS poggle_archives (
  organization TEXT NOT NULL, subject TEXT NOT NULL, revision TEXT NOT NULL,
  part INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(organization,subject,revision,part)
);
CREATE TABLE IF NOT EXISTS poggle_checkpoints (
  organization TEXT NOT NULL, subject TEXT NOT NULL, id TEXT NOT NULL,
  page TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, updated TEXT NOT NULL,
  PRIMARY KEY(organization,subject,id)
);
