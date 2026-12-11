-- Several providers behind one port (Photon, Slack, Bird), delivery receipts,
-- and lines that belong to one workspace (ADR 0063).

-- Which provider sent an outbound message, so its receipts find it.
ALTER TABLE messages ADD COLUMN provider TEXT;
-- What the provider reported after sending: delivered, read or failed.
ALTER TABLE messages ADD COLUMN delivery TEXT;
ALTER TABLE messages ADD COLUMN delivery_at INTEGER;
CREATE INDEX messages_provider_id ON messages (provider, provider_message_id) WHERE provider IS NOT NULL;

-- A line installed for one workspace: a Slack workspace the app was added to.
-- A message that arrives on it goes to that workspace's route or nowhere.
-- `secret` is the credential to speak on the line, sealed (AES-256-GCM,
-- additional data `<provider>/<line>`); it is never returned by any route.
CREATE TABLE installs (
  provider TEXT NOT NULL,
  line TEXT NOT NULL,
  org_id TEXT NOT NULL,
  name TEXT NOT NULL,
  secret TEXT NOT NULL,
  -- Provider facts that are not secret (the bot's own member id), JSON.
  meta TEXT NOT NULL DEFAULT '{}',
  installed_by TEXT NOT NULL,
  installed_at INTEGER NOT NULL,
  PRIMARY KEY (provider, line)
);
CREATE INDEX installs_org ON installs (org_id);

-- One install in flight: the OAuth state, hashed, bound to a person and a workspace, used once.
CREATE TABLE install_states (
  state_hash TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  org_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
