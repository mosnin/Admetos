-- A removed language may start again at revision one. Keep every edit
-- distinguishable, even on the same recording at the same time. Existing
-- tracks can use the reserved stamp until their first edit.
ALTER TABLE files_track ADD COLUMN stamp TEXT NOT NULL DEFAULT 'legacy';
