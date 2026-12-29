-- Seek the next eligible page of a confirmed deletion without sorting or
-- scanning the large queue on every pass. Separate leaf checks from files.
CREATE INDEX files_delete_batch_order ON file_deletion(batch_id,requested_at,target_id);
CREATE INDEX files_delete_global_order ON file_deletion(requested_at,target_id);
CREATE INDEX files_delete_folder_batch ON file_deletion(batch_id,requested_at,target_id)
 WHERE target_id GLOB 'fld_*';
CREATE INDEX files_delete_folder_global ON file_deletion(requested_at,target_id)
 WHERE target_id GLOB 'fld_*';
-- Account for *all* children on leaf checks and foreign key enforcement,
-- including trashed, pending and blocked uploads outside the listing index.
CREATE INDEX files_all_children ON file(folder_id);
-- Both shorter indexes are covered by the ordered ones above.
DROP INDEX file_deletion_batch;
DROP INDEX file_deletion_age;
