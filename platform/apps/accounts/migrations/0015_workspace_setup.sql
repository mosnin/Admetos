-- Workspace setup (ADR 0051, src/setup.ts): what the Admetos app's first-run flow saved, beside what
-- Accounts already holds (the workspace's name, installations, agents and invitations).
--
-- workspaceSetup: one row per workspace once setup was saved. agentId names the first agent setup made
-- (an agentPrincipal row); orb is its colour, an index into the app's palette; client is the AI client
-- the person chose; doneAt is set when the save finished (the agent is kept as soon as it is made, so a
-- retry after a failure never makes a second one). No person's data. Times are epoch milliseconds.
--
-- workspaceSetupIntent: one row per (workspace, idempotency key): the answer the first save gave and a
-- hash of the input it was given, so a repeat returns the same answer and a different input under the
-- same key is refused. Removed with the workspace.

create table "workspaceSetup" ("organizationId" text not null primary key references "organization" ("id") on delete cascade, "agentId" text, "orb" integer, "client" text, "doneAt" integer);

create table "workspaceSetupIntent" ("organizationId" text not null references "organization" ("id") on delete cascade, "key" text not null, "inputHash" text not null, "response" text not null, "createdAt" integer not null, primary key ("organizationId", "key"));
