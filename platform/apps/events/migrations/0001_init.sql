-- Admetos Events. `events` and `deliveries` are append-only: the only UPDATE or
-- DELETE paths for either are forgetting on Accounts' word (ADR 0020,
-- src/forget.ts). `orgid` on every row is the isolation key.

CREATE TABLE events (
  seq            INTEGER PRIMARY KEY AUTOINCREMENT, -- arrival order; the read cursor walks it
  orgid          TEXT    NOT NULL,                  -- the org the event belongs to (envelope orgid)
  id             TEXT    NOT NULL,                  -- envelope id, unique per org
  type           TEXT    NOT NULL,
  source         TEXT    NOT NULL,
  publisher_org  TEXT    NOT NULL,                  -- token org of the publisher (differs only under consent)
  publisher_app  TEXT    NOT NULL,                  -- token client_id of the publisher
  envelope       TEXT    NOT NULL,                  -- the validated CloudEvents JSON
  received_at    INTEGER NOT NULL,
  UNIQUE (orgid, id)
);
CREATE INDEX events_org_seq ON events (orgid, seq);

CREATE TABLE subscriptions (
  id           TEXT    PRIMARY KEY,
  orgid        TEXT    NOT NULL,
  app          TEXT    NOT NULL,                    -- subscribing app (token client_id)
  filter       TEXT    NOT NULL,                    -- TypeFilter
  endpoint     TEXT    NOT NULL,                    -- https only, SSRF-checked
  secret       TEXT    NOT NULL,                    -- HMAC key; returned once at creation
  created_at   INTEGER NOT NULL,
  disabled_at  INTEGER
);
CREATE INDEX subscriptions_org_active ON subscriptions (orgid, disabled_at);
CREATE INDEX subscriptions_org_app ON subscriptions (orgid, app);

CREATE TABLE deliveries (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  orgid            TEXT    NOT NULL,
  event_id         TEXT    NOT NULL,
  subscription_id  TEXT    NOT NULL,
  attempt          INTEGER NOT NULL,
  status           INTEGER,                         -- HTTP status, NULL on network error/timeout
  ok               INTEGER NOT NULL,
  error            TEXT,
  created_at       INTEGER NOT NULL
);
CREATE INDEX deliveries_org_event ON deliveries (orgid, event_id);
CREATE INDEX deliveries_subscription ON deliveries (subscription_id, created_at);

-- An org admin of `orgid` lets `grantee_app` acting in `grantee_org` publish
-- events matching `filter` into `orgid`. Revocation sets revoked_at.
CREATE TABLE consent_grants (
  id           TEXT    PRIMARY KEY,
  orgid        TEXT    NOT NULL,
  grantee_org  TEXT    NOT NULL,
  grantee_app  TEXT    NOT NULL,
  filter       TEXT    NOT NULL,
  created_by   TEXT    NOT NULL,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER,
  revoked_at   INTEGER
);
CREATE INDEX consent_grants_org ON consent_grants (orgid);
