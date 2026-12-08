-- The card vault (ADR 0033). Forward-only; the tests apply every file from empty.
--
-- No table has a column for a card number, a security code or a full expiry,
-- and no table ever will: cards are added on the provider's hosted page and
-- the vault keeps the provider's reference with display data only.

-- The provider's account for one owner (a person, or a workspace). One per owner and provider.
CREATE TABLE vault_user (
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('person', 'org')),
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  -- Our handle for the owner at the provider (its external user id): random, never a person's id or address.
  handle TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_kind, owner_id, provider)
);

-- A hosted "add a card" session at the provider, from the moment a person starts it until it links.
CREATE TABLE enrollment (
  id TEXT PRIMARY KEY,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('person', 'org')),
  owner_id TEXT NOT NULL,
  -- The workspace the person was in when they started it: where card.added is published.
  org_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_session_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'linked', 'expired')),
  -- Once linked: the provider's account the person used, and the card the page handed over.
  provider_user_id TEXT,
  provider_card_id TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX enrollment_owner ON enrollment (owner_kind, owner_id, created_at);

CREATE TABLE card (
  id TEXT PRIMARY KEY,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('person', 'org')),
  owner_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  -- The provider's account whose card this is: the person who added it holds it there.
  provider_user_id TEXT NOT NULL,
  provider_card_id TEXT NOT NULL,
  brand TEXT NOT NULL CHECK (length(brand) BETWEEN 1 AND 40),
  last4 TEXT NOT NULL CHECK (length(last4) = 4 AND last4 NOT GLOB '*[^0-9]*'),
  exp_month INTEGER CHECK (exp_month IS NULL OR exp_month BETWEEN 1 AND 12),
  exp_year INTEGER CHECK (exp_year IS NULL OR exp_year BETWEEN 2000 AND 2200),
  nickname TEXT CHECK (nickname IS NULL OR length(nickname) <= 60),
  status TEXT NOT NULL CHECK (status IN ('active', 'removed')),
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  removed_at INTEGER,
  -- Set by every change, so the event and audit rows written with it can be guarded on it.
  change_id TEXT,
  UNIQUE (owner_kind, owner_id, provider, provider_card_id)
);
CREATE INDEX card_owner ON card (owner_kind, owner_id, status);
CREATE INDEX card_provider_user ON card (provider, provider_user_id, status);

-- One agent may pay with one card in one workspace, within these limits.
CREATE TABLE card_grant (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  currency TEXT NOT NULL CHECK (length(currency) = 3 AND currency NOT GLOB '*[^A-Z]*'),
  per_payment INTEGER NOT NULL CONSTRAINT grant_per_payment CHECK (typeof(per_payment) = 'integer' AND per_payment > 0),
  period_limit INTEGER NOT NULL CONSTRAINT grant_period_limit CHECK (typeof(period_limit) = 'integer' AND period_limit >= per_payment),
  period TEXT NOT NULL CHECK (period IN ('day', 'week', 'month')),
  merchants TEXT NOT NULL DEFAULT '[]',
  categories TEXT NOT NULL DEFAULT '[]',
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked', 'expired')),
  ended_reason TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER,
  ended_by TEXT,
  change_id TEXT
);
CREATE INDEX grant_agent ON card_grant (org_id, agent_id, status);
CREATE INDEX grant_card ON card_grant (card_id, status);
CREATE INDEX grant_expiry ON card_grant (status, expires_at);

-- One payment an agent asked for. Amounts are integer minor units of `currency`.
CREATE TABLE payment (
  id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  merchant TEXT NOT NULL,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL CONSTRAINT payment_amount CHECK (typeof(amount) = 'integer' AND amount > 0),
  currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('authorized', 'awaiting_approval', 'approved', 'settled', 'declined', 'expired', 'canceled', 'unconfirmed')),
  decline_reason TEXT,
  idempotency_key TEXT NOT NULL,
  -- SHA-256 of the canonical arguments: the same key with other arguments is a conflict, never a second payment.
  args_hash TEXT NOT NULL,
  provider_ref TEXT,
  approval_url TEXT,
  -- SHA-256 of the checkout credential the agent was given; it sends the checkout once and reads its answer.
  checkout_hash TEXT,
  -- Until when the checkout may be sent. Cleared the moment it is sent, so it is sent once.
  checkout_by INTEGER,
  trace_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  change_id TEXT,
  UNIQUE (org_id, agent_id, idempotency_key)
);
CREATE INDEX payment_grant ON payment (grant_id, status, created_at);
CREATE INDEX payment_card ON payment (card_id, created_at);
CREATE INDEX payment_provider ON payment (provider_ref);
CREATE INDEX payment_checkout ON payment (status, checkout_by);

-- Events received once: the provider's webhooks and Accounts' lifecycle events, by id.
CREATE TABLE received_event (
  source TEXT NOT NULL CHECK (source IN ('provider', 'accounts')),
  id TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (source, id)
);

-- What the vault publishes on the bus, written with the change and sent by the cron.
CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  data TEXT NOT NULL,
  -- The W3C traceparent of the change, carried on the published event.
  trace_id TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX outbox_unsent ON outbox (sent_at, created_at);

-- Every change to the vault, append-only. Ids and amounts, never card data.
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  org_id TEXT NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('person', 'agent', 'system')),
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  trace_id TEXT
);
CREATE INDEX audit_org ON audit_log (org_id, at);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
