-- The gateway's decision log (src/decisions.ts, specs/console.md "Approvals"): one row per
-- call the decision point did not simply allow (denied, held for approval, or refused because
-- no decision could be had), for the console's approvals queue and decision detail. Never the
-- arguments: what Govern and Operate see (ADR 0026), the hash and the receipt. Written in one
-- batch after the response; kept 90 days, deleted a few rows at a time.

CREATE TABLE gateway_decisions (
  id TEXT PRIMARY KEY,                 -- the decision point's receipt id
  org_id TEXT NOT NULL,
  at TEXT NOT NULL,                    -- ISO time of the decision
  principal_kind TEXT NOT NULL,        -- person | agent
  principal_id TEXT NOT NULL,          -- agt_... for an agent, the subject for a person
  app TEXT NOT NULL,
  tool TEXT NOT NULL,
  action TEXT NOT NULL,                -- JSON: effect, irreversible, areas, declared, target, environment
  decision TEXT NOT NULL,              -- deny | require_approval | unavailable
  reasons TEXT NOT NULL,               -- JSON [{code, policy?, message?}]
  obligations TEXT NOT NULL,           -- JSON [{count, approvers, role?, team?}]
  arguments_hash TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  handle TEXT,                         -- apr_... when the call was held
  expires_at TEXT,
  status TEXT,                         -- held | running | ran | failed | ended, as the gateway last saw it
  end_reason TEXT,
  ended_at TEXT
);

CREATE INDEX gateway_decisions_org_at ON gateway_decisions (org_id, at);
CREATE INDEX gateway_decisions_handle ON gateway_decisions (handle);
CREATE INDEX gateway_decisions_at ON gateway_decisions (at);
