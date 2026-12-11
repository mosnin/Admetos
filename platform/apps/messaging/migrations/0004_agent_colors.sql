-- An agent's colour comes from Accounts, the one record of it (ADR 0066, `agent.updated` through the lifecycle
-- route). One row per agent Accounts gave a colour in a workspace: color is a palette name, or null for the one
-- its id gives; version is Accounts' counter, and only a newer one replaces a row, so a late or repeated
-- delivery changes nothing. Kept apart from `agents`, which holds only agents that called the service, so a
-- colour never makes an agent reachable by `@Name`. agents.color is no longer read.
CREATE TABLE agent_colors (
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  color TEXT,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, agent_id)
);
