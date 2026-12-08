-- Event safety (ADR 0024): hop limits, idempotency keys, per-subject order,
-- pull consumers with ack and lease, and backpressure instead of switching a
-- slow subscription off.

-- Columns the publish path fills from the envelope, so the bus can answer
-- "which event has this key", "what came before on this subject" and "how far
-- is this from its origin" without parsing JSON. NULL on events stored before
-- this migration: they have no key, no position and hop 0.
ALTER TABLE events ADD COLUMN subject TEXT;
ALTER TABLE events ADD COLUMN subject_seq INTEGER;          -- 1, 2, 3 ... per (orgid, subject), assigned at publish
ALTER TABLE events ADD COLUMN hop_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE events ADD COLUMN idempotency_key TEXT;
CREATE UNIQUE INDEX events_idempotency ON events (orgid, publisher_app, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX events_subject_seq ON events (orgid, subject, subject_seq) WHERE subject IS NOT NULL;

-- Backpressure for webhook subscriptions. A subscription that keeps failing is
-- paused, not turned off: new deliveries wait in held_deliveries, one probe is
-- sent when the pause lapses, and a success resumes it and releases the backlog.
ALTER TABLE subscriptions ADD COLUMN paused_until INTEGER;           -- NULL while flowing
ALTER TABLE subscriptions ADD COLUMN pause_count INTEGER NOT NULL DEFAULT 0;  -- pauses since the last success, for the backoff

-- Deliveries waiting for a paused subscription. A work list like dead_letters:
-- a release deletes the row and enqueues the delivery.
CREATE TABLE held_deliveries (
  seq              INTEGER PRIMARY KEY AUTOINCREMENT,
  orgid            TEXT    NOT NULL,
  subscription_id  TEXT    NOT NULL,
  event_id         TEXT    NOT NULL,
  held_at          INTEGER NOT NULL,
  UNIQUE (orgid, subscription_id, event_id)
);
CREATE INDEX held_deliveries_subscription ON held_deliveries (orgid, subscription_id, seq);

-- Pull consumers: a named, durable position in the org's log for one app,
-- read with leases and acknowledged per event. ack_floor is the events.seq up
-- to which every matching event is acknowledged (or dead-lettered).
CREATE TABLE consumers (
  id            TEXT    PRIMARY KEY,
  orgid         TEXT    NOT NULL,
  app           TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  filter        TEXT    NOT NULL,
  ack_floor     INTEGER NOT NULL,
  max_attempts  INTEGER NOT NULL,
  lease_ms      INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  UNIQUE (orgid, app, name)
);

-- Events above a consumer's floor that it has been handed: leased, nacked
-- (leased_until in the future, no lease holder), acknowledged or dead-lettered.
-- Rows at or below the floor are deleted as the floor moves.
CREATE TABLE consumer_pending (
  consumer_id       TEXT    NOT NULL,
  seq               INTEGER NOT NULL,   -- events.seq
  event_id          TEXT    NOT NULL,
  subject           TEXT,
  attempts          INTEGER NOT NULL,
  leased_until      INTEGER NOT NULL,
  lease_id          TEXT,
  acked_at          INTEGER,
  dead_lettered_at  INTEGER,
  PRIMARY KEY (consumer_id, seq)
);
