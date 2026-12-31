-- A preparation cannot be selected, enabled or delivered by any subscription query.
-- Only public routing facts and an already sealed key are saved.
CREATE TABLE pending_webhooks (
  id                   TEXT PRIMARY KEY NOT NULL,
  orgid                TEXT NOT NULL,
  app                  TEXT NOT NULL,
  webhook_installation TEXT NOT NULL,
  filter               TEXT NOT NULL,
  endpoint             TEXT NOT NULL,
  quiet                TEXT,
  secret               TEXT NOT NULL,
  created_at           INTEGER NOT NULL,
  expires_at           INTEGER NOT NULL
);
CREATE INDEX pending_webhook_app ON pending_webhooks (orgid, app, expires_at);
CREATE INDEX pending_webhook_expiry ON pending_webhooks (expires_at);

-- NULL identifies a legacy registration. A staged registration retains its
-- exact Accounts reference even if the installation row later gets reused.
ALTER TABLE subscriptions ADD COLUMN webhook_installation TEXT;
CREATE INDEX live_app_subscriptions ON subscriptions (orgid, app) WHERE disabled_at IS NULL;
