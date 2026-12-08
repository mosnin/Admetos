-- Transactional outbox: one row per accepted event, written in the same batch
-- as the event insert, so a failed queue send never loses fan-out. Unlike
-- `events` and `deliveries`, outbox rows are mutable: `claimed_until` leases a
-- row to one sender and `sent_at` marks it enqueued.
CREATE TABLE outbox (
  orgid          TEXT    NOT NULL,
  event_id       TEXT    NOT NULL,
  created_at     INTEGER NOT NULL,
  claimed_until  INTEGER NOT NULL,                  -- lease: no other sender takes the row before this
  sent_at        INTEGER,                           -- NULL until the fan-out message is on the queue
  PRIMARY KEY (orgid, event_id)
);
CREATE INDEX outbox_pending ON outbox (claimed_until) WHERE sent_at IS NULL;

-- Events accepted before this migration have no outbox row; they were already
-- enqueued (or lost) by the old publish path, so none is back-filled.

-- subscriptions.secret now holds `v1:<base64(iv || AES-256-GCM ciphertext)>`,
-- sealed with the WEBHOOK_SECRET_KEY Worker secret and bound to the row by
-- additional data "<orgid>/<id>". Rows without the `v1:` prefix are legacy
-- plaintext and keep working. No schema change is needed for the column itself.
