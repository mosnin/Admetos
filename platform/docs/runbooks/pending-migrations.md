# Pending database migrations

What to run, in what order, to bring each product's production database up to
the platform branch, how to check it worked, and how to undo it. Every
migration here was applied to an empty database and to a copy at the previous
schema holding realistic rows, run twice, and rolled back and forward again
before this was written (Postgres 16, SQLite and local D1).

## The rule for every product

Apply the migration, check it, then deploy the code. Every change here only
adds: new tables, nullable columns or columns with a constant default, and
indexes. The code that is live today never reads the new names, so it keeps
working on the migrated database. The new code does read them, so it must not
go live first.

There is no ordering constraint between products. The order below starts with
Accounts because the other products consume its events.

Take a backup or note a restore point before each step. Commands assume a
checkout of the platform branch of the product's repository.

## 1. Accounts (D1): `0014` to `0017`

The only platform database with deploy evidence: production `admetos-accounts`
was at `0013` when this runbook was first written. Four migrations follow it,
applied in order by one `migrations apply`:

- `0014_mcp_access`: `clientMetadataCache` and `mcpAccessKey`. Keys are
  deleted with their person or their workspace (foreign key cascade).
- `0015_workspace_setup`: `workspaceSetup` and `workspaceSetupIntent`, what the
  Admetos app's first-run setup saved (ADR 0051).
- `0016_approval_requester`: `approvalRequester`, who asked for a held call, so
  they are never asked to approve it themselves.
- `0017_agent_color`: `agentColor`, the one record of an agent's colour. It
  copies the colour setup recorded in `workspaceSetup.orb`, so it must run after
  `0015` (it does, in file order).

Nothing existing is altered; every new table is removed with its workspace.

Run from `platform/apps/accounts`:

```sh
npx wrangler d1 time-travel info admetos-accounts           # note the bookmark
npx wrangler d1 migrations list admetos-accounts --remote   # expect 0014 to 0017 pending
npx wrangler d1 migrations apply admetos-accounts --remote
```

If `list` shows something older than `0014` pending, the database is behind
the evidence: apply anyway (every file only adds) and record what was pending.

Then deploy the Worker (`npx wrangler deploy`).

Check:

```sh
npx wrangler d1 migrations list admetos-accounts --remote   # nothing pending
npx wrangler d1 execute admetos-accounts --remote --command \
  "select name from sqlite_master where name in ('mcpAccessKey', 'clientMetadataCache', 'workspaceSetup', 'workspaceSetupIntent', 'approvalRequester', 'agentColor')"
# six rows
```

Roll back: deploy the previous Worker first, then drop newest first (stop at
the migration you want to keep):

```sh
npx wrangler d1 execute admetos-accounts --remote --command \
  "drop table \"agentColor\"; drop table \"approvalRequester\"; drop table \"workspaceSetupIntent\"; drop table \"workspaceSetup\";
   delete from d1_migrations where name in ('0017_agent_color.sql', '0016_approval_requester.sql', '0015_workspace_setup.sql');"
npx wrangler d1 execute admetos-accounts --remote --command \
  "drop table \"mcpAccessKey\"; drop table \"clientMetadataCache\"; delete from d1_migrations where name = '0014_mcp_access.sql';"
```

Saved setups, agent colours and requesters recorded in between are lost with
their tables (an agent then wears the colour its id gives). Access keys minted
in between are lost too, and clients that connected by metadata document keep
an `oauthClient` row (`clientDiscoveryId` `cimd`) that the old code ignores.
`npx wrangler d1 time-travel restore admetos-accounts --bookmark <bookmark>`
also works, but drops every write made since the bookmark. The `0015` to
`0017` statements above were checked on SQLite (all seventeen files, then
down and up twice), not on a live D1 copy.

## 2. Messaging (D1): `0002` to `0004`

There is no deploy evidence for `admetos-messaging` at all. If the database is
new, `migrations apply` runs `0001` to `0004` and there is nothing to roll back
but the database. If `0001` is live:

- `0002_channels`: `provider`, `delivery` and `delivery_at` on `messages` (all
  nullable) with a partial index, and the `installs` and `install_states`
  tables (a Slack workspace the app was added to; the line's credential is
  sealed with `MESSAGING_SEAL_KEY`).
- `0003_agent_identity`: `conversation` on `messages` (nullable) with an index,
  and the `agents` table (an agent's name and colour per workspace).
- `0004_agent_colors`: `agent_colors`, colours as Accounts records them.

Set `MESSAGING_SEAL_KEY` before deploying code that reads `installs`. Run from
`platform/apps/messaging`:

```sh
npx wrangler d1 time-travel info admetos-messaging
npx wrangler d1 migrations list admetos-messaging --remote
npx wrangler d1 migrations apply admetos-messaging --remote
```

Then deploy the Worker. Check that `list` shows nothing pending and that
`select name from sqlite_master where name in ('installs', 'install_states', 'agents', 'agent_colors')`
returns four rows.

Roll back: deploy the previous Worker first, then

```sh
npx wrangler d1 execute admetos-messaging --remote --command \
  "drop table agent_colors; drop table agents; drop index messages_conversation; alter table messages drop column conversation;
   drop table install_states; drop table installs; drop index messages_provider_id;
   alter table messages drop column delivery_at; alter table messages drop column delivery; alter table messages drop column provider;
   delete from d1_migrations where name in ('0004_agent_colors.sql', '0003_agent_identity.sql', '0002_channels.sql');"
```

Slack installs, delivery receipts and agent names recorded in between are lost;
a Slack workspace must add the app again. Checked on SQLite (down and up twice).

## 3. Collab (D1, new database): `0001_collab`

`admetos-collab` (and `admetos-collab-preview`) do not exist yet. Create each
database, write its id into `apps/collab/wrangler.toml`, then apply the one
migration, which lives in `packages/collab/migrations`. Run from
`platform/apps/collab`:

```sh
npx wrangler d1 create admetos-collab                        # write the id into wrangler.toml
npx wrangler d1 migrations apply admetos-collab --remote
npx wrangler deploy
npx wrangler d1 create admetos-collab-preview                # the same for preview
npx wrangler d1 migrations apply admetos-collab-preview --remote --env preview
npx wrangler deploy --env preview
```

Deploy collab before Accounts and the Admetos app, which bind it. Check:
`migrations list` shows nothing pending, and `select count(*) from sqlite_master where name like 'collab_%'`
returns 10 (six tables, four indexes). Roll back: unbind it from Accounts and
the app, then delete the Worker and the database. Collab keeps no files, so it
has no R2 bucket.

## 4. Every other platform database: no deploy evidence

Nothing in the repository shows that billing, cards, connections, drive,
events, mcp or research were ever deployed: every `database_id` is
`REPLACE_WITH_D1_ID`. Treat every migration of theirs as pending:

| Database | Run from | Migrations |
|---|---|---|
| `admetos-billing` | `apps/billing` | `0001` to `0003` |
| `admetos-cards` | `apps/cards` | `0001` |
| `admetos-connections` | `apps/connections` | `0001`, `0002` |
| `admetos-drive`, `admetos-drive-preview` (`--env preview`) | `apps/drive` | `0001` to `0014` |
| `admetos-events` | `apps/events` | `0001` to `0011` |
| `admetos-mcp` (binding `METERS`) | `apps/mcp` | `0001`, `0002` |
| `admetos-research` | `apps/research` | `0001` |

The two newest events migrations only add indexes: `0010_graph_reads` (the
Graph's search, ADR 0067) and `0011_fitness_evidence` (a partial index on
`events (orgid, received_at)` covering only claim, verification and billing
spend events, for the fitness ledger, ADR 0068). Check either with
`npx wrangler d1 execute admetos-events --remote --command "select name from sqlite_master where name in ('objects_kind', 'events_evidence')"`
(two rows); undo with `drop index objects_kind` or `drop index events_evidence`
(the reads still answer, scanning instead).

Drive's `0007_copies_and_zips` (ADR 0053 decisions 20 and 21) rebuilds
`bulk_plan` so its operation may be `copy`, keeping every row, and adds the
`zip_ticket` table. Check it with
`npx wrangler d1 execute admetos-drive --remote --command "select name from sqlite_master where name in ('zip_ticket', 'zip_ticket_expiry')"`
(two rows). Undo: `drop table zip_ticket`; the widened check on `bulk_plan`
can stay, since nothing older writes `copy`.

Drive's `0008_activity_links_memory` (ADR 0053 decisions 23, 24 and 26)
rebuilds `share` (an editor link on a file, with its maker's role and an upload cap) and `upload`
(a link may replace a file), keeping every row; adds `org_usage.edit_links`
(off), `org_usage.memory_synced_at` and `memory_cursor`, the `audit_target` index,
`folder.remember_by`, `remember_at`, `remember_role`, `memory_pass`,
`memory_walk_folder` and `memory_walk_file`, the `folder_child` index, and the
`memory_file` table. Check it with
`npx wrangler d1 execute admetos-drive --remote --command "select name from sqlite_master where name in ('memory_file', 'memory_folder', 'audit_target', 'folder_child')"`
(four rows). Undo: `drop table memory_file`, `drop index audit_target` and `drop index folder_child`; the
widened checks and the new columns can stay, since nothing older writes them.

For [Files](files.md), migration `0009_files` adds user preferences, guarded edits
and folder rules. `0010_trash` records confirmed deletions and external cleanup.
`0011_files_consistency` coordinates part writes and guards the final upload and
purge transactions. `0012_transfer_recovery` identifies signed-in browser
transfers that can be resumed later. `0013_files_display` stores each member’s
folder colors, preferred view and sort order. `0014_folder_view_links` ends and audits
public folder view links on trash. Keep the queue tables until all work has
finished. Apply the migrations before releasing the storage service, then
Accounts and Web. Use the Files runbook for the local config and checks.

For each: `npx wrangler d1 create <name>`, write the id into the app's
`wrangler.toml`, `npx wrangler d1 migrations apply <name> --remote`, then
deploy. If a database turns out to exist already, run
`npx wrangler d1 migrations list <name> --remote` first and record here what
was pending, so this runbook gains the evidence it lacks. Deploy mcp, cards,
billing, drive and collab before Accounts, which binds them, and events after
Accounts, which it binds.

## 5. Govern (Postgres on Neon): `20261225`, `20261226`, `20261227`

- `20261225_admetos_teams`: `policies.approver_team`, an index on
  `admetos_call_approval_votes (principal_id)`, and
  `workspace_members.admetos_teams`.
- `20261226_admetos_footings`: four new tables (member footings, team names,
  footing cursors, escalation audit rows) and drops
  `workspace_members.admetos_teams` again. No released code reads that column,
  so applying the two together is safe.
- `20261227_admetos_outbox_dead_letters`: `dead_at` and `redriven_at` on
  `admetos_event_outbox`, backfills `dead_at` for rows already dropped, and a
  partial index on dead letters.

All three are guarded (`if not exists`) and record themselves in
`schema_migrations`. `scripts/neon-migrate.py` applies each file as one
transaction. The longest lock is the index build on the outbox: 0.5 seconds
on 200,000 rows. The other tables are small.

First confirm the earlier migrations are in place:

```sql
select id from schema_migrations order by id desc limit 5;
-- expect 20261224_admetos_membership_versions as the newest
```

If an earlier `2026121x` or `2026122x` file is missing, apply it first, in file
name order. Then, with the connection string read without echoing it:

```sh
read -rs NEON_URI && export NEON_URI
python3 scripts/neon-migrate.py \
  supabase/migrations/20261225_admetos_teams.sql \
  supabase/migrations/20261226_admetos_footings.sql \
  supabase/migrations/20261227_admetos_outbox_dead_letters.sql
unset NEON_URI
```

Then deploy Govern.

Check:

```sql
select id from schema_migrations where id >= '20261225' order by id;  -- three rows
select count(*) from admetos_event_outbox where status = 'dropped' and dead_at is null;  -- 0
select to_regclass('admetos_member_footings'), to_regclass('admetos_call_approval_escalations');
```

Roll back: deploy the previous Govern build first (the new code names these
tables and columns), then apply the down files in reverse order:

```sh
read -rs NEON_URI && export NEON_URI
python3 scripts/neon-migrate.py \
  supabase/migrations/20261227_admetos_outbox_dead_letters.down.sql \
  supabase/migrations/20261226_admetos_footings.down.sql \
  supabase/migrations/20261225_admetos_teams.down.sql
unset NEON_URI
```

Footings and team names are read again from the bus log when the migration is
applied again; escalation audit rows and dead-letter timestamps are lost.

## 6. Scalar (Postgres on Supabase): the Prisma schema

Adds ten `admetos_*` tables, `enrichmentCorrectedAt` on `contacts` and
`entities`, `agentId` on `field_provenance`, and `amount` and `currency` on
`pipeline_entries`. All new columns are nullable; nothing is dropped. The new
tables cascade from `users` (identities, workspaces, sessions), never the
other way.

`pnpm db:deploy` applies the schema without dropping the pgvector HNSW index on
`memory_chunks` (a plain `prisma db push` drops it, because Prisma cannot
describe it), refuses any change that can lose data, and creates the index
concurrently if it is missing. Set `POSTGRES_URL_NON_POOLING` (or
`.env.local`) to the direct connection, then:

```sh
pnpm install
pnpm db:deploy --dry-run   # prints the SQL; expect only CREATE TABLE, ADD COLUMN, CREATE INDEX, ADD CONSTRAINT
pnpm db:deploy
```

Then deploy Scalar.

Check:

```sh
pnpm db:deploy --dry-run   # "The schema is in sync." and the index line only
```

```sql
select indexname from pg_indexes where indexname = 'memory_chunks_embedding_hnsw_idx';
select indisvalid from pg_index where indexrelid = 'memory_chunks_embedding_hnsw_idx'::regclass;  -- true
```

If the index build was interrupted it is left invalid: run
`drop index concurrently "memory_chunks_embedding_hnsw_idx";` and
`pnpm db:deploy` again.

Also check that the Supabase Data API cannot read the `public` tables with the
anon key (no Scalar table enables row level security, and the new
`admetos_subscriptions` holds sealed webhook secrets).

Roll back: deploy the previous build first. The old code reads none of the new
names, so the schema can stay. To remove it:

```sql
drop table if exists admetos_links, admetos_inbound_events, admetos_subscriptions,
  admetos_outbox, admetos_logout_tokens, admetos_sessions, admetos_agent_blocks,
  admetos_membership_marks, admetos_workspaces, admetos_identities;
alter table contacts drop column if exists "enrichmentCorrectedAt";
alter table entities drop column if exists "enrichmentCorrectedAt";
alter table field_provenance drop column if exists "agentId";
alter table pipeline_entries drop column if exists amount, drop column if exists currency;
```

## 7. stored.to (Postgres on Neon): `20261210000000_admetos_outbox_delivery`

Adds `intent`, `claimId`, `deadAt` and `redrivenAt` (all nullable) to
`AdmetosOutboxEvent` and an index on `(status, updatedAt)` for the dead-letter
list and the prune. 0.3 seconds on 200,000 outbox rows. The migrations match
`schema.prisma` exactly (`prisma migrate diff` finds no difference).

The production Vercel build runs `prisma migrate deploy` before `next build`
when `DIRECT_URL` is a Postgres URL, so a production deploy applies it before
the new code serves. To apply it yourself first, from `web/` with
`DATABASE_URL` and `DIRECT_URL` set:

```sh
npx prisma migrate status    # lists every migration not yet applied
npx prisma migrate deploy
```

`migrate deploy` applies every pending migration in order, so if `status`
lists `20261207*` to `20261209*` too, they go first, as they should.

Check: `npx prisma migrate status` reports the database is up to date.

Roll back: deploy the previous build first, then

```sql
drop index if exists "AdmetosOutboxEvent_status_updatedAt_idx";
alter table "AdmetosOutboxEvent" drop column if exists "intent", drop column if exists "claimId",
  drop column if exists "deadAt", drop column if exists "redrivenAt";
delete from "_prisma_migrations" where migration_name = '20261210000000_admetos_outbox_delivery';
```

Rows the new code left `reserved` are then never drained by the old code;
delete them (`delete from "AdmetosOutboxEvent" where status = 'reserved';`)
after the rollback.

## 8. Podium (Postgres or SQLite): `SCHEMA_V24`

Adds `status` (`not null default 'pending'`, no table rewrite), `claim_id`,
`last_error`, `dead_at` and `redriven_at` to `admetos_outbox`, and an index on
`(status, next_at)`. Every row the old drain left is unsent, so `pending` is
right for all of them. 45 milliseconds on 100,000 rows.

There is nothing to run: the server applies it when it starts, under an
advisory lock, recorded in `_migrations` as version 24. Back up first
(`pg_dump`, or a copy of the SQLite file with the server stopped), then
deploy.

While old and new servers overlap during a rolling deploy, an old server may
send a dead letter again; the bus drops the repeat by its idempotency key.

Check:

```sql
select max(version) from _migrations;                       -- 24
select status, count(*) from admetos_outbox group by status; -- pending, and later dead
```

Roll back: deploy the previous build. It runs on the new schema (it ignores
the new columns, and the migration is not repeated when the new build returns).
To remove the schema too, with the server stopped:

```sql
drop index if exists admetos_outbox_status;
alter table admetos_outbox drop column status;
alter table admetos_outbox drop column claim_id;
alter table admetos_outbox drop column last_error;
alter table admetos_outbox drop column dead_at;
alter table admetos_outbox drop column redriven_at;
delete from _migrations where version = 24;
```

The same statements work on SQLite 3.35 or later. Dead letters become pending
again and are retried by the old code.
