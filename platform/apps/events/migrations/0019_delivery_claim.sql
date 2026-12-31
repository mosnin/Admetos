-- Private ownership of a send. Existing sends have a NULL claim.
ALTER TABLE held_deliveries ADD COLUMN delivery_claim TEXT;
-- The current rearm owns the probe. NULL admits legacy probes until the
-- first transition. An empty string retires a probe during a later pause.
ALTER TABLE subscriptions ADD COLUMN probe_claim TEXT;

-- For a fixed workspace and subscription, waiting rows (NULL) are already
-- in seq order because seq is the SQLite rowid. An active count sees just
-- the non-NULL suffix. The existing global stale-time index still applies.
CREATE INDEX held_delivery_order ON held_deliveries (orgid, subscription_id, inflight_at);

-- NULL means unmeasured, never zero. Legacy subscriptions are measured
-- lazily on first use. The first waiting transition counts AFTER the change
-- and subsequent ones maintain the count in the same SQLite statement.
-- No counter write is needed to send and complete an uncontended delivery.
ALTER TABLE subscriptions ADD COLUMN delivery_waiting INTEGER;

CREATE TRIGGER delivery_waiting_enter AFTER INSERT ON held_deliveries
WHEN NEW.inflight_at IS NULL
BEGIN
  UPDATE subscriptions SET delivery_waiting = coalesce(delivery_waiting + 1,
    (SELECT count(*) FROM held_deliveries WHERE orgid = NEW.orgid
      AND subscription_id = NEW.subscription_id AND inflight_at IS NULL))
  WHERE orgid = NEW.orgid AND id = NEW.subscription_id;
END;

CREATE TRIGGER delivery_waiting_leave AFTER DELETE ON held_deliveries
WHEN OLD.inflight_at IS NULL
BEGIN
  UPDATE subscriptions SET delivery_waiting = coalesce(delivery_waiting - 1,
    (SELECT count(*) FROM held_deliveries WHERE orgid = OLD.orgid
      AND subscription_id = OLD.subscription_id AND inflight_at IS NULL))
  WHERE orgid = OLD.orgid AND id = OLD.subscription_id;
END;

CREATE TRIGGER delivery_waiting_move AFTER UPDATE OF inflight_at, orgid, subscription_id ON held_deliveries
WHEN (NEW.inflight_at IS NULL) <> (OLD.inflight_at IS NULL)
  OR (OLD.orgid, OLD.subscription_id) <> (NEW.orgid, NEW.subscription_id)
BEGIN
  UPDATE subscriptions SET delivery_waiting = coalesce(delivery_waiting - 1,
    (SELECT count(*) FROM held_deliveries WHERE orgid = OLD.orgid
      AND subscription_id = OLD.subscription_id AND inflight_at IS NULL))
  WHERE OLD.inflight_at IS NULL AND orgid = OLD.orgid AND id = OLD.subscription_id;
  UPDATE subscriptions SET delivery_waiting = coalesce(delivery_waiting + 1,
    (SELECT count(*) FROM held_deliveries WHERE orgid = NEW.orgid
      AND subscription_id = NEW.subscription_id AND inflight_at IS NULL))
  WHERE NEW.inflight_at IS NULL AND orgid = NEW.orgid AND id = NEW.subscription_id;
END;
