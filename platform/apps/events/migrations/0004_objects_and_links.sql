-- The workspace's shared graph (specs/events.md, "Objects and links"), indexed
-- from accepted events whose subject is an object URN of the publishing app.
-- Both tables are derived: the event log stays the truth, and every write here
-- happens in the same batch as the event insert. `orgid` is the isolation key.

-- The latest card per record. A `.deleted` event leaves a tombstone
-- (deleted = 1, card NULL) so an older event that arrives later cannot bring
-- the record back.
CREATE TABLE objects (
  orgid       TEXT    NOT NULL,
  urn         TEXT    NOT NULL,                     -- urn:admetos:<app>:<kind>:<id>
  app         TEXT    NOT NULL,                     -- the owning app, always the publisher
  is_kind     TEXT,                                 -- universal kind of the card; NULL on a tombstone
  card        TEXT,                                 -- ObjectCard JSON; NULL on a tombstone
  deleted     INTEGER NOT NULL DEFAULT 0,
  event_id    TEXT    NOT NULL,                     -- the event the row reflects
  event_time  INTEGER NOT NULL,                     -- envelope time, ms; newer wins
  updated_at  INTEGER NOT NULL,                     -- when the bus wrote the row
  PRIMARY KEY (orgid, urn)
);

-- One row per (from, rel, to): what the owner of `from_urn` says about it.
-- The newest statement wins; a delete of `from_urn` removes its rows.
CREATE TABLE links (
  orgid       TEXT    NOT NULL,
  from_urn    TEXT    NOT NULL,
  rel         TEXT    NOT NULL,
  to_urn      TEXT    NOT NULL,
  to_is       TEXT,                                 -- the publisher's hint
  to_title    TEXT,                                 -- the publisher's hint
  event_id    TEXT    NOT NULL,
  event_time  INTEGER NOT NULL,
  PRIMARY KEY (orgid, from_urn, rel, to_urn)
);
CREATE INDEX links_incoming ON links (orgid, to_urn, from_urn, rel);
