-- Developer platforms as first-party connectors (ADR 0045) and their webhooks (ADR 0046).
-- Forward-only. Existing rows keep provider = 'composio' and run as before.

-- What a direct connection is at its platform. provider_account_id holds
-- '<toolkit>:<external id>' once linked ('pending:<connection id>' before), so
-- its UNIQUE constraint already keeps one installation to one connection.
-- external_scope is where webhooks come from (the Vercel team or user, the
-- Cloudflare account). sealed_credential is AES-GCM under CONNECTIONS_SEAL_KEY
-- with the connection id as additional data; GitHub keeps none, since every
-- call mints a one-hour installation token. label is what the person sees.
ALTER TABLE connections ADD COLUMN external_scope TEXT;
ALTER TABLE connections ADD COLUMN sealed_credential TEXT;
ALTER TABLE connections ADD COLUMN label TEXT;
CREATE INDEX connections_external_scope ON connections (provider, external_scope, status);

-- One row per link in progress: the state's hash and the PKCE verifier. Read
-- once by the person who started it, then deleted; the cron deletes the rest.
-- candidate holds what an earlier step must be proven against (a GitHub
-- installation id until the person's own token shows it is theirs).
CREATE TABLE link_states (
  connection_id TEXT PRIMARY KEY REFERENCES connections (id) ON DELETE CASCADE,
  org_id        TEXT NOT NULL,
  state_hash    TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  candidate     TEXT,
  created_by    TEXT NOT NULL,
  expires_at    INTEGER NOT NULL
);
CREATE INDEX link_states_expiry ON link_states (expires_at);

-- Provider deliveries already handled, so a redelivery publishes nothing new.
CREATE TABLE provider_deliveries (
  provider     TEXT NOT NULL,
  delivery_id  TEXT NOT NULL,
  received_at  INTEGER NOT NULL,
  PRIMARY KEY (provider, delivery_id)
);
CREATE INDEX provider_deliveries_age ON provider_deliveries (received_at);
