-- Quiet watches (ADR 0039): a subscription may declare {after_seconds, match}
-- as JSON. NULL: no watch. The timer itself lives in a Durable Object per
-- subscription (QuietTimer); this column is what it reads back when it fires.
ALTER TABLE subscriptions ADD COLUMN quiet TEXT;
