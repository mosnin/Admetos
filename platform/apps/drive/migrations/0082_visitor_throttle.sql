-- Keep a keyed recipient match on new blocks, even if the workspace or
-- operator hasn't opted into visitor emails. Unblock removes the key too.
ALTER TABLE file_block ADD COLUMN recipient_key TEXT;
CREATE INDEX block_by_match ON file_block(sender_id,recipient_key);
CREATE INDEX throttle_window ON files_throttle(window);
