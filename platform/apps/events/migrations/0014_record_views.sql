-- Optional, owner-ordered views. Existing events and subjects stay on their
-- original timestamp rules. The receiver sets view_time only on a validated
-- statement. The stored event, its card and its own outgoing links become
-- visible together. A duplicate ignored by insertEvent never fires this trigger.
ALTER TABLE events ADD COLUMN view_time INTEGER;
ALTER TABLE objects ADD COLUMN view_revision INTEGER CHECK (view_revision > 0);

-- Only marked rows have an entry. A delayed event for an old position
-- must still agree with the original, even when the head has advanced.
CREATE UNIQUE INDEX events_view_position
  ON events (orgid, subject, json_extract(envelope, '$.data.revision'))
  WHERE view_time IS NOT NULL;

-- Keep the ordinary event insert idempotent. Reject conflicting view
-- statements before its ON CONFLICT DO NOTHING can hide the disagreement.
-- Delivery metadata (including the trace) may change on a retry.
CREATE TRIGGER check_record_view BEFORE INSERT ON events
WHEN NEW.view_time IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'admetos_view_conflict') WHERE EXISTS (
    SELECT 1 FROM events WHERE orgid = NEW.orgid AND subject = NEW.subject
      AND view_time IS NOT NULL
      AND json_extract(envelope, '$.data.revision') = json_extract(NEW.envelope, '$.data.revision')
      AND id <> NEW.id
  );
  SELECT RAISE(ABORT, 'admetos_view_conflict') WHERE EXISTS (
    SELECT 1 FROM events WHERE orgid = NEW.orgid AND id = NEW.id
      AND (view_time IS NOT NEW.view_time OR subject IS NOT NEW.subject OR type <> NEW.type
           OR idempotency_key IS NOT NEW.idempotency_key
           OR json_extract(envelope, '$.data') <> json_extract(NEW.envelope, '$.data'))
  );
  SELECT RAISE(ABORT, 'admetos_view_conflict') WHERE EXISTS (
    SELECT 1 FROM events WHERE orgid = NEW.orgid AND publisher_app = NEW.publisher_app
      AND idempotency_key = NEW.idempotency_key AND id <> NEW.id
  );
END;

CREATE TRIGGER apply_record_view AFTER INSERT ON events
WHEN NEW.view_time IS NOT NULL
BEGIN
  INSERT INTO objects (orgid, urn, app, is_kind, card, audience, deleted, event_id,
                       event_time, updated_at, view_revision)
    VALUES (NEW.orgid, NEW.subject, NEW.publisher_app,
            json_extract(NEW.envelope, '$.data.object.is'),
            json_extract(NEW.envelope, '$.data.object'),
            json_extract(NEW.envelope, '$.data.audience'),
            json_extract(NEW.envelope, '$.data.visibility') = 'deleted',
            NEW.id, NEW.view_time, NEW.received_at,
            json_extract(NEW.envelope, '$.data.revision'))
    ON CONFLICT (orgid, urn) DO UPDATE SET
      is_kind = excluded.is_kind, card = excluded.card, audience = excluded.audience,
      deleted = excluded.deleted, event_id = excluded.event_id,
      event_time = excluded.event_time, updated_at = excluded.updated_at,
      view_revision = excluded.view_revision
    WHERE objects.view_revision IS NULL OR excluded.view_revision > objects.view_revision;

  -- Only the winning event may replace this owner's links. A link pointing
  -- in from a different record is a statement by that record's publisher.
  DELETE FROM links
    WHERE orgid = NEW.orgid AND from_urn = NEW.subject
      AND EXISTS (SELECT 1 FROM objects WHERE orgid = NEW.orgid AND urn = NEW.subject AND event_id = NEW.id);
  INSERT INTO links (orgid, from_urn, rel, to_urn, to_is, to_title, event_id, event_time)
    SELECT NEW.orgid, NEW.subject, json_extract(value, '$.rel'), json_extract(value, '$.urn'),
           json_extract(value, '$.is'), json_extract(value, '$.title'), NEW.id, NEW.view_time
    FROM json_each(NEW.envelope, '$.data.links')
    WHERE EXISTS (SELECT 1 FROM objects WHERE orgid = NEW.orgid AND urn = NEW.subject AND event_id = NEW.id);
END;
