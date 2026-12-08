-- The gateway's autonomy meters (specs/mcp-gateway.md, "Autonomy meters"): what agents
-- asked of the gateway, rolled up per org per UTC day. Observation only: nothing here
-- is read on the path of a call, and nothing here ever refuses or holds one.
-- Written in batches (src/autonomy.ts), one upsert per org and day and one per agent
-- and day per flush, never one write per call.

CREATE TABLE autonomy_daily (
  org_id TEXT NOT NULL,
  day TEXT NOT NULL,                        -- YYYY-MM-DD, UTC
  calls INTEGER NOT NULL DEFAULT 0,         -- agent tool calls put to the policy decision point
  changes INTEGER NOT NULL DEFAULT 0,       -- of those, calls whose declared effect is not read
  targeted INTEGER NOT NULL DEFAULT 0,      -- calls that named their record (a declared target URN)
  compensable INTEGER NOT NULL DEFAULT 0,   -- changes whose tool declares an inverse tool
  allowed INTEGER NOT NULL DEFAULT 0,
  denied INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,          -- answered require_approval
  unavailable INTEGER NOT NULL DEFAULT 0,   -- refused because no decision could be had
  asked INTEGER NOT NULL DEFAULT 0,         -- decisions asked of people: sum of approval counts on held calls
  answered INTEGER NOT NULL DEFAULT 0,      -- held calls whose approval was approved or denied
  lapsed INTEGER NOT NULL DEFAULT 0,        -- held calls whose approval expired unanswered
  answer_seconds INTEGER NOT NULL DEFAULT 0,-- sum over answered approvals, held to decided
  answer_1m INTEGER NOT NULL DEFAULT 0,     -- answered within a minute
  answer_10m INTEGER NOT NULL DEFAULT 0,    -- in one to ten minutes
  answer_1h INTEGER NOT NULL DEFAULT 0,     -- in ten minutes to an hour
  answer_1d INTEGER NOT NULL DEFAULT 0,     -- in one to 24 hours
  answer_late INTEGER NOT NULL DEFAULT 0,   -- after 24 hours
  shadow_holds INTEGER NOT NULL DEFAULT 0,  -- calls a default budget would have held (not enforced)
  PRIMARY KEY (org_id, day)
);

CREATE TABLE autonomy_agent_daily (
  org_id TEXT NOT NULL,
  day TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  records INTEGER NOT NULL DEFAULT 0,       -- records touched by changes that ran: declared cardinality, else one per call
  sends INTEGER NOT NULL DEFAULT 0,         -- recipients reached by external calls that ran, else one per call
  deletes INTEGER NOT NULL DEFAULT 0,       -- destructive calls that ran
  shadow_holds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, day, agent_id)
);

-- Reads are per org over a range of days; retention deletes by day.
CREATE INDEX autonomy_daily_day ON autonomy_daily (day);
CREATE INDEX autonomy_agent_daily_day ON autonomy_agent_daily (day);
