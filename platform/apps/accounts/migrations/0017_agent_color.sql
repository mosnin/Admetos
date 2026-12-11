-- An agent's colour (src/agents.ts `setAgentColor`, ADR 0051): the one record of how an agent is drawn, read by
-- setup, the app and, through `agent.updated`, every product that shows the agent (messaging's Slack face).
--
-- agentColor: one row per agent that was given a colour. color is a palette name (AGENT_COLORS in
-- @admetos/contracts), or null when an owner or admin cleared it and the agent wears the colour its id gives.
-- version grows with every change and is what `agent.updated` carries, so a late delivery changes nothing.
-- Removed with the workspace. Times are epoch milliseconds.
--
-- The colour setup recorded for the first agent (workspaceSetup.orb, an index into the palette) moves here.

create table "agentColor" ("agentId" text not null primary key, "organizationId" text not null references "organization" ("id") on delete cascade, "color" text, "version" integer not null, "updatedAt" integer not null);

insert into "agentColor" ("agentId", "organizationId", "color", "version", "updatedAt")
select "agentId", "organizationId",
  case "orb" when 0 then 'iris' when 1 then 'lagoon' when 2 then 'ember' when 3 then 'dawn' when 4 then 'citrus' when 5 then 'mint'
    when 6 then 'orchid' when 7 then 'glacier' when 8 then 'moss' when 9 then 'indigo' when 10 then 'rose' when 11 then 'tide' end,
  1, coalesce("doneAt", 0)
from "workspaceSetup" where "agentId" is not null and "orb" is not null;
