-- What the bus forgets when Accounts says to (ADR 0020; src/forget.ts).
-- Both rows are written in the batch that accepts Accounts' event and worked
-- off by the cron in bounded steps.

-- A deleted workspace: everything kept for it is deleted once `purge_after`
-- passes. The row stays after `done_at`, so events into it are refused.
CREATE TABLE org_purges (
  orgid         TEXT    PRIMARY KEY,
  requested_at  INTEGER NOT NULL,
  purge_after   INTEGER NOT NULL,
  done_at       INTEGER
);

-- A person who deleted their account: their id is taken out of the
-- workspace's events up to `upto_seq`, `cursor_seq` being how far that got.
CREATE TABLE erasures (
  orgid         TEXT    NOT NULL,
  user_id       TEXT    NOT NULL,
  requested_at  INTEGER NOT NULL,
  upto_seq      INTEGER NOT NULL,
  cursor_seq    INTEGER NOT NULL,
  done_at       INTEGER,
  PRIMARY KEY (orgid, user_id)
);
CREATE INDEX erasures_pending ON erasures (requested_at) WHERE done_at IS NULL;
