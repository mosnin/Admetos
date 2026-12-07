-- Reconciliation of stuck x402 settlements, and reversals (ADR 0022).
--
-- SQLite cannot change a CHECK constraint in place, so the three tables whose
-- states or kinds grow are rebuilt: create the new shape, copy every row
-- (ids, sequence numbers and timestamps unchanged), drop the old table,
-- rename. Forward-only; nothing is updated or deleted on the way.

-- ---- ledger: a `reversal` kind -------------------------------------------

DROP TRIGGER ledger_no_update;
DROP TRIGGER ledger_no_delete;

CREATE TABLE ledger_v2 (
  seq                 INTEGER PRIMARY KEY AUTOINCREMENT,
  id                  TEXT NOT NULL UNIQUE,
  org_id              TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('topup', 'import', 'usage', 'hold', 'capture', 'release', 'reversal')),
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
  ref                 TEXT,              -- top-up intent, legacy wallet id, or the line a reversal reverses
  created_at          INTEGER NOT NULL
);
INSERT INTO ledger_v2 (seq, id, org_id, kind, amount_micros, held_delta_micros, balance_after, held_after, app, agent_id, hold_id, meter, quantity, description, ref, created_at)
  SELECT seq, id, org_id, kind, amount_micros, held_delta_micros, balance_after, held_after, app, agent_id, hold_id, meter, quantity, description, ref, created_at FROM ledger;
DROP TABLE ledger;
ALTER TABLE ledger_v2 RENAME TO ledger;
CREATE INDEX ledger_org ON ledger (org_id, seq);
CREATE TRIGGER ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT, 'ledger is append-only'); END;

-- ---- top-up intents: `void` ----------------------------------------------
-- An intent whose settlement the reconciler closed as failed. It takes no
-- further payment, so nothing it named can settle a second time.

CREATE TABLE topup_intents_v2 (
  id            TEXT PRIMARY KEY,
  org_id        TEXT NOT NULL,
  method        TEXT NOT NULL CHECK (method IN ('x402', 'card')),
  credits       INTEGER NOT NULL CHECK (credits > 0),
  micros        INTEGER NOT NULL CHECK (micros > 0),
  amount_atomic TEXT,
  network       TEXT,
  asset         TEXT,
  pay_to        TEXT,
  state         TEXT NOT NULL CHECK (state IN ('open', 'settling', 'settled', 'void')),
  claim         TEXT,
  created_by    TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  settled_at    INTEGER
);
INSERT INTO topup_intents_v2 (id, org_id, method, credits, micros, amount_atomic, network, asset, pay_to, state, claim, created_by, created_at, expires_at, settled_at)
  SELECT id, org_id, method, credits, micros, amount_atomic, network, asset, pay_to, state, claim, created_by, created_at, expires_at, settled_at FROM topup_intents;
DROP TABLE topup_intents;
ALTER TABLE topup_intents_v2 RENAME TO topup_intents;
CREATE INDEX topup_intents_org ON topup_intents (org_id, created_at);

-- ---- x402 payments: `needs_operator`, and what the facilitator answered ----
-- `facilitator_tx` is written the moment the facilitator reports a settlement,
-- before the credit, so a credit that fails afterwards can be completed from
-- evidence instead of guessed at. It is not unique: `tx_reference` is, and is
-- set only by the credit itself.

CREATE TABLE x402_payments_v2 (
  nonce              TEXT PRIMARY KEY,
  intent_id          TEXT NOT NULL,
  org_id             TEXT NOT NULL,
  state              TEXT NOT NULL CHECK (state IN ('pending', 'settled', 'failed', 'needs_operator')),
  claim              TEXT NOT NULL,
  payer              TEXT,
  tx_reference       TEXT,
  facilitator        TEXT NOT NULL,
  facilitator_tx     TEXT,
  reason             TEXT,
  ledger_id          TEXT,
  reconcile_attempts INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
INSERT INTO x402_payments_v2 (nonce, intent_id, org_id, state, claim, payer, tx_reference, facilitator, reason, ledger_id, created_at, updated_at)
  SELECT nonce, intent_id, org_id, state, claim, payer, tx_reference, facilitator, reason, ledger_id, created_at, updated_at FROM x402_payments;
DROP TABLE x402_payments;
ALTER TABLE x402_payments_v2 RENAME TO x402_payments;
CREATE UNIQUE INDEX x402_payments_tx ON x402_payments (tx_reference) WHERE tx_reference IS NOT NULL;
CREATE INDEX x402_payments_state ON x402_payments (state, updated_at);

-- ---- reversals -------------------------------------------------------------
-- How much of one ledger line has been given back. The named CHECK is the
-- guard: racing reversals of one line can never together exceed it.

CREATE TABLE reversal_limits (
  entry_id        TEXT PRIMARY KEY,
  org_id          TEXT NOT NULL,
  limit_micros    INTEGER NOT NULL CHECK (limit_micros > 0),
  reversed_micros INTEGER NOT NULL,
  CONSTRAINT reversal_limit CHECK (reversed_micros > 0 AND reversed_micros <= limit_micros)
);

-- One row per reversal that took effect, keyed by the caller's idempotency
-- key in the line's workspace. Append-only.
CREATE TABLE reversals (
  org_id        TEXT NOT NULL,
  idem_key      TEXT NOT NULL,
  fingerprint   TEXT NOT NULL,
  entry_id      TEXT NOT NULL,
  ledger_id     TEXT NOT NULL UNIQUE,
  amount_micros INTEGER NOT NULL CHECK (amount_micros > 0),
  actor         TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  PRIMARY KEY (org_id, idem_key)
);
CREATE INDEX reversals_entry ON reversals (entry_id);
CREATE TRIGGER reversals_no_update BEFORE UPDATE ON reversals BEGIN SELECT RAISE(ABORT, 'reversals are append-only'); END;
CREATE TRIGGER reversals_no_delete BEFORE DELETE ON reversals BEGIN SELECT RAISE(ABORT, 'reversals are append-only'); END;

-- ---- audit -----------------------------------------------------------------
-- What an operator or the reconciler decided about money. Append-only.
-- `detail` is JSON of ids and amounts; never a secret, a token or a payload.

CREATE TABLE audit_log (
  seq      INTEGER PRIMARY KEY AUTOINCREMENT,
  id       TEXT NOT NULL UNIQUE,
  at       INTEGER NOT NULL,
  actor    TEXT NOT NULL,     -- a person's user id, or 'system:reconciler'
  action   TEXT NOT NULL,
  org_id   TEXT,
  target   TEXT NOT NULL,
  detail   TEXT NOT NULL
);
CREATE INDEX audit_log_org ON audit_log (org_id, seq);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
