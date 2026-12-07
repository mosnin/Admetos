-- The cron prunes outbox rows sent more than seven days ago; this keeps that
-- range scan off the pending rows.
CREATE INDEX outbox_sent ON outbox (sent_at) WHERE sent_at IS NOT NULL;
