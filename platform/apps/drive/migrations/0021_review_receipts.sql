-- The participant other than the author is the sole reader on a guest thread.
ALTER TABLE file_guest_note ADD COLUMN seen_at INTEGER;
CREATE INDEX guest_note_pending ON file_guest_note(invitation,seen_at,file_id);
