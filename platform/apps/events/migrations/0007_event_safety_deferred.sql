-- Event safety, the deferred slice (ADR 0024, "Amendment: the deferred slice"):
-- redelivering a pull consumer's dead letters, a cap on webhook deliveries in
-- flight per subscription, and flagging agent events that follow a receipt on
-- the same record without naming a cause.

-- In-flight cap. held_deliveries becomes the subscription's delivery queue:
-- a row is admitted for every delivery, waits (inflight_at NULL) while the
-- subscription is paused or at its cap, and holds a slot (inflight_at set)
-- from the moment it is sent until the delivery ends (delivered, dead-lettered
-- or dropped). A slot held past the stale limit goes back to waiting and is
-- sent again, so a lost queue message delays a delivery and never loses it.
ALTER TABLE held_deliveries ADD COLUMN inflight_at INTEGER;
CREATE INDEX held_deliveries_inflight ON held_deliveries (inflight_at) WHERE inflight_at IS NOT NULL;

-- Pull consumer redelivery. A dead letter put back is a pending row again,
-- with fresh attempts; below the floor it is kept until it is acknowledged.
ALTER TABLE consumer_pending ADD COLUMN redelivered_at INTEGER;

-- Who asked for which dead letters to be redelivered: append-only, written in
-- the same batch as the redelivery. Changed only when Accounts says to forget
-- (ADR 0020, src/forget.ts).
CREATE TABLE redelivery_audit (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  orgid         TEXT    NOT NULL,
  app           TEXT    NOT NULL,
  target_kind   TEXT    NOT NULL,   -- 'subscription' or 'consumer'
  target_id     TEXT    NOT NULL,   -- sub_... or con_...
  principal     TEXT    NOT NULL,   -- the token's sub: a person, or an installation's client
  actor         TEXT,               -- act.sub when an agent acted for the principal
  dead_letters  TEXT    NOT NULL,   -- JSON array of the dl_... ids redelivered
  trace_id      TEXT,
  at            INTEGER NOT NULL
);
CREATE INDEX redelivery_audit_org ON redelivery_audit (orgid, seq);

-- Unlinked follow-ups. When an app is handed an event about a record (a pull
-- lease or a delivered webhook), the bus notes it, newest per actor. An agent
-- event the app publishes about that record soon after, naming no cause, is
-- flagged with the event it most likely followed and counted against the
-- agent's budget; its lineage is never changed.
CREATE TABLE receipts (
  orgid        TEXT    NOT NULL,
  app          TEXT    NOT NULL,   -- the app that was handed the event
  subject      TEXT    NOT NULL,
  actortype    TEXT    NOT NULL,   -- the handed event's actor
  actorid      TEXT    NOT NULL,
  event_id     TEXT    NOT NULL,
  received_at  INTEGER NOT NULL,
  PRIMARY KEY (orgid, app, subject, actortype, actorid)
);
CREATE INDEX receipts_age ON receipts (received_at);
ALTER TABLE events ADD COLUMN suspected_cause TEXT;
