-- One wallet per workspace (ADR 0017). Amounts are integer micro-dollars.
--
-- The ledger is the record; `wallets` caches its running totals and is written
-- in the same batch as every ledger row. Two named CHECK constraints are the
-- spending guard, so no interleaving of requests can overspend: a batch that
-- would take the available balance below zero, or a budget over its ceiling,
-- fails as a whole and changes nothing.

CREATE TABLE wallets (
  org_id         TEXT PRIMARY KEY,
  currency       TEXT NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  balance_micros INTEGER NOT NULL DEFAULT 0,
  held_micros    INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  CONSTRAINT wallet_held CHECK (held_micros >= 0),
  CONSTRAINT wallet_funds CHECK (balance_micros - held_micros >= 0)
);

-- Append-only: triggers refuse UPDATE and DELETE. Corrections are new lines.
CREATE TABLE ledger (
  seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
  id                  TEXT NOT NULL UNIQUE,
  org_id              TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('topup', 'import', 'usage', 'hold', 'capture', 'release')),
  amount_micros       INTEGER NOT NULL,  -- signed change to the balance
  held_delta_micros   INTEGER NOT NULL,  -- signed change to what is held
  balance_after       INTEGER NOT NULL,
  held_after          INTEGER NOT NULL,
  app                 TEXT,
  agent_id            TEXT,
  hold_id             TEXT,
  meter               TEXT,
  quantity            TEXT,
  description         TEXT,
  ref                 TEXT,              -- top-up intent, legacy wallet id
  created_at          INTEGER NOT NULL
);
CREATE INDEX ledger_org ON ledger (org_id, seq);
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;

-- Idempotency: one row per (org, app, key) for every write that took effect.
-- A retry with the same key and body answers the first result; a different
-- body is a conflict. Refused writes leave no row, so a retry after a top-up works.
CREATE TABLE requests (
  org_id      TEXT NOT NULL,
  app         TEXT NOT NULL,
  idem_key    TEXT NOT NULL,
  route       TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result_id   TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (org_id, app, idem_key)
);

-- Reservations. `version` is the optimistic lock every capture and release checks.
CREATE TABLE holds (
  id              TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  app             TEXT NOT NULL,
  agent_id        TEXT,
  meter           TEXT,
  description     TEXT,
  amount_micros   INTEGER NOT NULL CHECK (amount_micros > 0),
  captured_micros INTEGER NOT NULL DEFAULT 0,
  state           TEXT NOT NULL CHECK (state IN ('open', 'captured', 'released', 'expired')),
  counters        TEXT NOT NULL,  -- JSON [[budget_id, window_start], ...] the hold reserved against
  version         INTEGER NOT NULL DEFAULT 0,
  expires_at      INTEGER NOT NULL,
  created_at      INTEGER NOT NULL,
  settled_at      INTEGER,
  CHECK (captured_micros >= 0 AND captured_micros <= amount_micros)
);
CREATE INDEX holds_open_expiry ON holds (state, expires_at);
CREATE INDEX holds_org ON holds (org_id, created_at);

-- Caps set by Govern policy (or an owner/admin). subject_id is '' for the org.
CREATE TABLE budgets (
  id                 TEXT PRIMARY KEY,
  org_id             TEXT NOT NULL,
  subject_kind       TEXT NOT NULL CHECK (subject_kind IN ('org', 'app', 'agent')),
  subject_id         TEXT NOT NULL,
  period             TEXT NOT NULL CHECK (period IN ('day', 'month', 'total')),
  limit_micros       INTEGER,
  per_action_micros  INTEGER,
  set_by             TEXT NOT NULL,
  updated_at         INTEGER NOT NULL,
  UNIQUE (org_id, subject_kind, subject_id, period)
);

-- What each budget has spent and holds in one window. `ceiling_micros` is the
-- limit the last increasing write was checked against (NULL on writes that
-- only move held to spent or release), so lowering a budget never blocks a
-- capture or release of money already reserved.
CREATE TABLE budget_counters (
  org_id         TEXT NOT NULL,
  budget_id      TEXT NOT NULL,
  window_start   TEXT NOT NULL,  -- '2026-12-07', '2026-12' or 'total' (UTC)
  used_micros    INTEGER NOT NULL DEFAULT 0,
  held_micros    INTEGER NOT NULL DEFAULT 0,
  ceiling_micros INTEGER,
  PRIMARY KEY (budget_id, window_start),
  CONSTRAINT budget_ceiling CHECK (ceiling_micros IS NULL OR used_micros + held_micros <= ceiling_micros)
);

-- A top-up waiting to be paid: the resource an x402 challenge or a card checkout names.
CREATE TABLE topup_intents (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  method        TEXT NOT NULL CHECK (method IN ('x402', 'card')),
  credits       INTEGER NOT NULL CHECK (credits > 0),
  micros        INTEGER NOT NULL CHECK (micros > 0),
  amount_atomic TEXT,             -- x402: what the payer authorizes, in atomic asset units
  network       TEXT,
  asset         TEXT,
  pay_to        TEXT,
  state         TEXT NOT NULL CHECK (state IN ('open', 'settling', 'settled')),
  claim         TEXT,             -- who is settling it now
  created_by    TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  settled_at    INTEGER
);
CREATE INDEX topup_intents_org ON topup_intents (org_id, created_at);

-- x402 settlements. The payment nonce is unique across every workspace: one
-- signed authorization credits one wallet once.
CREATE TABLE x402_payments (
  nonce        TEXT PRIMARY KEY,
  intent_id    TEXT NOT NULL,
  org_id       TEXT NOT NULL,
  state        TEXT NOT NULL CHECK (state IN ('pending', 'settled', 'failed')),
  claim        TEXT NOT NULL,
  payer        TEXT,
  tx_reference TEXT,
  facilitator  TEXT NOT NULL,
  reason       TEXT,
  ledger_id    TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX x402_payments_tx ON x402_payments (tx_reference) WHERE tx_reference IS NOT NULL;

-- Card settlements, unique on the provider's payment reference.
CREATE TABLE card_payments (
  provider_ref TEXT PRIMARY KEY,
  provider     TEXT NOT NULL,
  intent_id    TEXT NOT NULL UNIQUE,
  org_id       TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  ledger_id    TEXT NOT NULL,
  created_at   INTEGER NOT NULL
);

-- A legacy product wallet imports once.
CREATE TABLE imports (
  org_id           TEXT NOT NULL,
  app              TEXT NOT NULL,
  legacy_wallet_id TEXT NOT NULL,
  ledger_id        TEXT NOT NULL,
  created_at       INTEGER NOT NULL,
  PRIMARY KEY (app, legacy_wallet_id)
);

-- Transactional outbox: one row per ledger line, written in the same batch,
-- published to the bus by the cron. The envelope is built from the ledger row.
CREATE TABLE outbox (
  ledger_id  TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at    INTEGER,
  attempts   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX outbox_unsent ON outbox (sent_at, created_at);
