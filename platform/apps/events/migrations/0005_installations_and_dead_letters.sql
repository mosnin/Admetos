-- Installations, failure tracking and dead letters (specs/events.md, "Installations"
-- and "Failed deliveries").

-- Why a subscription stopped. NULL while active, and on rows disabled before
-- this migration (those were all unsubscribed by their app).
--   unsubscribed  the app deleted it
--   failing       the bus turned it off: 10 exhausted deliveries in a row, or 24 hours of failure
--   uninstalled   the app has no installation in the org any more
--   not_granted   its filter is no longer inside what the installation grants
-- Only the last three can be enabled again, and only by an explicit call.
ALTER TABLE subscriptions ADD COLUMN disabled_reason TEXT;
-- Exhausted deliveries since the last success.
ALTER TABLE subscriptions ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
-- The first failed attempt since the last success; NULL while healthy.
ALTER TABLE subscriptions ADD COLUMN failing_since INTEGER;

-- One row per (subscription, event) whose delivery failed for good: retries
-- exhausted, or a failure retrying cannot fix. Unlike `deliveries` (the
-- append-only attempt log) these rows are a work list: a redelivery request
-- sets redelivered_at, a later success deletes the row, and another failure
-- updates it in place.
CREATE TABLE dead_letters (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT, -- order of first failure; the list cursor walks it
  orgid            TEXT    NOT NULL,
  subscription_id  TEXT    NOT NULL,
  event_id         TEXT    NOT NULL,
  attempts         INTEGER NOT NULL,                  -- attempts the last failed run made
  status           INTEGER,                           -- last HTTP status, NULL on network error or refusal
  error            TEXT,
  failed_at        INTEGER NOT NULL,                  -- when it last failed for good
  redelivered_at   INTEGER,                           -- when a redelivery was last requested
  UNIQUE (orgid, subscription_id, event_id)
);
CREATE INDEX dead_letters_subscription ON dead_letters (orgid, subscription_id, seq);
