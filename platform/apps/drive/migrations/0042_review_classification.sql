-- One appeal or dismissal per reviewer and version. Matched text and
-- inferred categories never appear in this table or the audit trail.
CREATE TABLE files_classification_review(
 org_id TEXT NOT NULL, file_id TEXT NOT NULL REFERENCES file(id) ON DELETE CASCADE,
 version_id TEXT NOT NULL REFERENCES file_version(id) ON DELETE CASCADE,
 label_id TEXT NOT NULL REFERENCES files_label(id) ON DELETE CASCADE,
 reviewer TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('dismiss','appeal','closed')),
 updated_at INTEGER NOT NULL,
 PRIMARY KEY(org_id,file_id,version_id,label_id,reviewer)
);
CREATE INDEX files_classification_queue ON files_classification_review(org_id,state,updated_at);
