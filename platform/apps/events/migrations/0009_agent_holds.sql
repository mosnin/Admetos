-- Holds on agents (ADR 0055): what Admetos says about an agent recorded in the
-- shared graph, whichever app published it. One row per (org, record); `seq`
-- moves forward on every change, and the bus announces each change once
-- (com.admetos.events.agent.held / .released, id derived from org, urn, seq).
-- A `stop` is never released.
CREATE TABLE agent_holds (
  orgid        TEXT    NOT NULL,
  urn          TEXT    NOT NULL,                     -- urn:admetos:<app>:<kind>:<id> of an agent record
  kind         TEXT    NOT NULL CHECK (kind IN ('pause', 'stop')),
  reason       TEXT    NOT NULL,
  by_sub       TEXT    NOT NULL,                     -- the person who put it on
  at           INTEGER NOT NULL,
  seq          INTEGER NOT NULL CHECK (seq > 0),
  released_at  INTEGER,                              -- NULL while held
  released_by  TEXT,
  PRIMARY KEY (orgid, urn),
  CHECK (released_at IS NULL OR kind = 'pause')
);
