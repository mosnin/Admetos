-- A controller reads an immutable log and a small pending window, then
-- applies its decision conditionally. Every writer of a consumer's pending
-- work changes this value in the same D1 batch. The floor is checked too.
-- Drain old workers before enabling concurrent pulls on the new release.
ALTER TABLE consumers ADD COLUMN position_token TEXT NOT NULL DEFAULT '';

-- Once a decision has reused expired capacity, an older in-progress
-- extension or delayed nack cannot reactivate it, even across clock skew.
ALTER TABLE consumers ADD COLUMN claim_time INTEGER NOT NULL DEFAULT 0;

-- Avoid loading all dead letters ever put back just to find busy subjects.
CREATE INDEX pull_active ON consumer_pending (consumer_id, leased_until)
  WHERE acked_at IS NULL AND leased_until > 0;
