-- FTS5 deliberately leaves file_id UNINDEXED. Keep an indexed locator
-- for editing, removing and excerpting a page of known IDs. A locator is
-- never sufficient evidence of identity or authorization.
CREATE TABLE files_search_locator (
 doc INTEGER PRIMARY KEY, file_id TEXT NOT NULL UNIQUE
);
INSERT INTO files_search_locator(doc,file_id)
 SELECT max(rowid),file_id FROM file_text GROUP BY file_id;
