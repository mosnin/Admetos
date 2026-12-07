-- Operator resolutions of x402 settlements, and the budgets a charge counted
-- against (ADR 0022, update of 2026-12-07). New tables only: nothing existing
-- is rebuilt, updated or deleted.

-- ---- settlement resolutions ------------------------------------------------
-- One row per operator decision on a settlement in `needs_operator`, keyed by
-- the caller's idempotency key in the settlement's workspace. A settlement is
-- resolved at most once (`nonce` is unique). Append-only.

CREATE TABLE settlement_resolutions (
  org_id       TEXT NOT NULL,
  idem_key     TEXT NOT NULL,
  fingerprint  TEXT NOT NULL,
  nonce        TEXT NOT NULL UNIQUE,
  outcome      TEXT NOT NULL CHECK (outcome IN ('settled', 'failed')),
  tx_reference TEXT,              -- the on-chain transaction the operator verified (settled only)
  ledger_id    TEXT,              -- the credit (settled only)
  actor        TEXT NOT NULL,     -- the operator's user id
  reason       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (org_id, idem_key),
  CHECK ((outcome = 'settled') = (tx_reference IS NOT NULL AND ledger_id IS NOT NULL))
);
CREATE TRIGGER settlement_resolutions_no_update BEFORE UPDATE ON settlement_resolutions BEGIN SELECT RAISE(ABORT, 'settlement_resolutions are append-only'); END;
CREATE TRIGGER settlement_resolutions_no_delete BEFORE DELETE ON settlement_resolutions BEGIN SELECT RAISE(ABORT, 'settlement_resolutions are append-only'); END;

-- ---- the budgets a charge counted against ----------------------------------
-- Written with each `usage` line that counted against a budget, as a hold
-- records its own (`holds.counters`): JSON [[budget_id, window_start], ...].
-- A reversal of the charge gives the amount back to those counters whose
-- window is still open. A charge made before this table has no row, and its
-- reversal restores nothing: which budgets it counted against is not known.

CREATE TABLE charge_counters (
  ledger_id TEXT PRIMARY KEY,
  org_id    TEXT NOT NULL,
  counters  TEXT NOT NULL
);
CREATE TRIGGER charge_counters_no_update BEFORE UPDATE ON charge_counters BEGIN SELECT RAISE(ABORT, 'charge_counters are append-only'); END;
CREATE TRIGGER charge_counters_no_delete BEFORE DELETE ON charge_counters BEGIN SELECT RAISE(ABORT, 'charge_counters are append-only'); END;
