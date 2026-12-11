-- Agents speak as themselves on Slack (ADR 0066).

-- The conversation a message was in, so a reply in a thread goes to whoever
-- started it and an agent keeps writing where it last spoke with the person.
ALTER TABLE messages ADD COLUMN conversation TEXT;
CREATE INDEX messages_conversation ON messages (org_id, conversation, created_at) WHERE conversation IS NOT NULL;

-- What an agent is called in a workspace and the colour it wears, so its
-- messages carry its name and face and `@Name` reaches it. The name comes
-- from the agent's own token each time it calls the service; the colour is
-- set by an owner or admin and is a palette name (never a free value).
CREATE TABLE agents (
  org_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, agent_id)
);
