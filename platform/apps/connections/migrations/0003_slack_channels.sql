-- Which Slack channels a person chose to make knowledge (ADR 0069). Forward-only.

-- choice_revision counts every change to a link's choice or to what its owner
-- can read; a write names the revision it saw and is refused when it moved.
-- choice_writer marks the one batch that won that revision, so the rows the
-- batch writes after it land only if its guard did. choice_checked_at is when
-- Slack last answered, with the owner's own token, which chosen channels they
-- can read.
ALTER TABLE connections ADD COLUMN choice_revision INTEGER NOT NULL DEFAULT 0;
ALTER TABLE connections ADD COLUMN choice_writer TEXT;
ALTER TABLE connections ADD COLUMN choice_checked_at INTEGER;

-- One row per chosen channel of a person's active Slack link. Nothing is chosen
-- by default; at most 200 per link (SLACK_CHANNEL_CAP). Ids only, never names.
CREATE TABLE slack_channels (
  connection_id TEXT NOT NULL REFERENCES connections (id) ON DELETE CASCADE,
  org_id        TEXT NOT NULL,
  channel_id    TEXT NOT NULL,
  readable      INTEGER NOT NULL DEFAULT 1 CHECK (readable IN (0, 1)),
  chosen_at     INTEGER NOT NULL,
  PRIMARY KEY (connection_id, channel_id)
);
CREATE INDEX slack_channels_org ON slack_channels (org_id, connection_id);
CREATE INDEX connections_choice_check ON connections (toolkit, status, choice_checked_at);
