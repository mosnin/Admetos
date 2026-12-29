# Pending database migrations

Use the target database's migration ledger as the authority. The ranges below describe the files in the repository. They do not establish what has been deployed. The [MCP release procedure](mcp.md) covers the gateway, product rollout, migration drills and rollback for this candidate.

## The rule for every product

Confirm the target, take a backup or restore bookmark, record current migration names and rehearse on an isolated copy. Apply pending migrations in filename order before deploying their dependent Workers. For a missing database, provision it in the correct account and region and record its id in the deployment system. For an existing target, check the ledger before applying anything.

For D1 run the following from the app directory using the approved rendered Worker configuration and target name. Add the selected `--env` for a named environment. Compare the pending set with this release before running the apply command.

```sh
pnpm exec wrangler d1 time-travel info "$DATABASE"
pnpm exec wrangler d1 migrations list "$DATABASE" --remote
pnpm exec wrangler d1 migrations apply "$DATABASE" --remote
pnpm exec wrangler d1 migrations list "$DATABASE" --remote
```

Deploy compatible code against the upgraded schema. Preserve permission, approval, business, audit and command records during code rollback. Reverting to software that ignores active permission restrictions or reservations is unsafe. If a data restore is necessary, pause affected writes and reconcile changes since the restore point before reopening.

## 1. Accounts (D1) through `0034`

The original production evidence was at `0013`. Check the current ledger in `platform/apps/accounts`. Later files include the following.

- `0014_mcp_access`: `clientMetadataCache` and `mcpAccessKey`. Keys are
  deleted with their person or their workspace (foreign key cascade).
- `0015_workspace_setup`: `workspaceSetup` and `workspaceSetupIntent`, what the
  Admetos app's first-run setup saved (ADR 0051).
- `0016_approval_requester`: `approvalRequester`, who asked for a held call, so
  they are never asked to approve it themselves.
- `0017_agent_color`: `agentColor`, the one record of an agent's colour. It
  copies the colour setup recorded in `workspaceSetup.orb`, so it must run after
  `0015` (it does, in file order).

- `0018_mcp_boundaries` creates permission selections, revision counters and atomic audit triggers.
- `0019_mcp_grant` adds the nullable approved MCP destination and agent ceiling on an installation.
- `0020_mcp_directory` adds the software id and application type lookup and the keyset index for installations with an MCP review. Budget index build time and storage against a recent copy, especially on a large issuer.
- `0021_mcp_targets` indexes member workspaces, consent, key, team and agent pages, saved modes for the permission preview, and the per-client lookups during live authorization. Apply it before updating Accounts.

- `0022_mcp_clients` adds the OAuth registration revision and change trigger, workspace consent index and two client policy audit triggers. Apply this once before deploying the new Accounts code.

- `0023_mcp_key_selection` preserves existing access keys, adds the immutable individual-selection bit and starts newly restricted keys off in the same insert. [Apply it before the issuer rollout](mcp.md#access-key-rollout).

- `0024_mcp_key_activity` maintains the key display time from successful use records. Drain older issuers to guarantee monotone timestamps. The trigger is a required part of the issuer release.

- `0025_mcp_revision_receipts` adds a nullable receipt marker and the `auditLog_mcp_settings` index. The replacement permission triggers accept earlier writers and record only matching revision fingerprints. Apply the complete migration before deploying Accounts. Check [receipt rollout](mcp.md#receipt-rollout).

- `0026_mcp_consent` adds the consent revision and binding flag, the private authorization table, expiry and lookup indexes, eight triggers and the expanded audit index. Apply the [OAuth consent rollout](mcp.md#oauth-consent-rollout) with all Accounts readers and writers. New connections must bind codes, access tokens and rotations to the exact consent. Earlier grants lose legacy compatibility on a reduction.

- `0027_mcp_proofs` follows 0026. It adds the OAuth registration revision trigger for sender mode and replaces both client audit triggers. Follow the [sender proof rollout](mcp.md#sender-proof-rollout). Keep new and old issuer modes isolated.

- `0028_mcp_fixed_reads` adds a nullable digest on `mcpAccessKey`, replaces the ordinary selection trigger, guards fixed keys and their exact selections, and adds the `mcpIssueFixedRead` view and single-statement issuer trigger. Follow the [fixed read key rollout](mcp.md#fixed-read-key-rollout). Keep existing rows and the key creation audits.

- `0029_mcp_read_grants` follows 0028. It adds the optional fixed-key ceiling, count and private audit reference, a unique partial index, immutable state guards and the `mcpReserveFixedRead` view. It replaces the issue trigger. Apply before upgrading any Accounts reader, including account export and ordinary access key redemption. Follow the [read grant rollout](mcp.md#read-grant-rollout). Never reset counters after a restore.

- `0030_mcp_consent_reads` follows 0029. It adds the `oauthConsent.mcpReadMode` column, immutable `mcpReadApproval` record, transition triggers and a replacement code trigger. The empty `mcpApproveReads` view and its insert trigger require a matched first client selection, original approval, OAuth consent and both audit events. Leave existing grants intact. Apply before enabling the [first read selection form](mcp.md#first-read-selection-rollout).
- `0031_mcp_safety` follows 0030. It adds a session view and updates the two permission audit triggers. Apply before the [safety limit rollout](mcp.md#safety-limit-rollout). It leaves all existing choices intact. Check for the 18-byte reserve before relying on a reversible stop for an older selection.

- `0032_mcp_change_review` follows 0031. Apply before the [preview requirement rollout](mcp.md#preview-requirement-rollout). It adds the private membership view and extends both permission audit triggers. Stored documents are unchanged.

- `0033_mcp_change_approval` follows 0032. Apply before the [independent approval rollout](mcp.md#independent-approval-rollout). It adds the verified membership view used by safety edits and witnessed exchanges and revises both permission audit triggers. No boundary values are backfilled.

- `0034_mcp_input_limits` follows 0033. It adds `mcpBoundary.inputRevision` with default zero and replaces the two audit triggers. Keep the previous restrictions, membership views and receipt machinery. Complete the [change input rollout](mcp.md#change-input-rollout) before allowing the first input restriction.

After applying, verify `mcpSafetySession`, `mcpSafetyMember`, `mcpApprovalMember`, `oauthConsent.mcpRevision`, `oauthConsent.mcpBound`, `mcpOAuthGrant`, `mcpBoundary.receipt`, `mcpBoundary.inputRevision`, `auditLog_mcp_settings`, `mcpAccessKey_last_use`, `mcpAccessKey.requiresSelection`, `mcpAccessKey_selection`, `mcpAccessKey_fixed_selection`, `mcpBoundary_key_inheritance`, `mcpBoundary`, its four audit triggers, `oauthClient.mcpRevision` and its update trigger, the `mcpGrant` column and both indexes (`oauthClient_softwareId_applicationType_idx` and `appInstallation_org_status_app_idx`). Existing installations have no approved MCP destination until an administrator reviews them in Accounts. Keep these grants and denials during rollback. Do not delete `mcpAccessKey` or edit the migration ledger by hand.

## 2. Messaging (D1) through `0009`

Use `platform/apps/messaging`. If the database is new, apply the initial file and all later files.

- `0002_channels`: `provider`, `delivery` and `delivery_at` on `messages` (all
  nullable) with a partial index, and the `installs` and `install_states`
  tables (a Slack workspace the app was added to; the line's credential is
  sealed with `MESSAGING_SEAL_KEY`).
- `0003_agent_identity`: `conversation` on `messages` (nullable) with an index,
  and the `agents` table (an agent's name and colour per workspace).
- `0004_agent_colors`: `agent_colors`, colours as Accounts records them.

- `0005_slack_surfaces` adds Slack presentation and response state.
- `0006_questions` stores questions addressed to an individual.
- `0007_home_replies` adds home conversation reply metadata.
- `0008_mcp_commands` preserves mutation reservations across Worker deployments.
- `0009_mcp_read_redemptions` installs single-use read claims.

Set `MESSAGING_SEAL_KEY` before deploying code that reads `installs`. Verify the installation, prompt and command tables. Recheck Slack and home replies in staging. Preserve saved installations, delivery history and all outstanding command records when reverting code.

## 3. Collab (D1) through `0003`

The migration directory is `packages/collab/migrations`, configured in `apps/collab/wrangler.toml` for both production and preview. Use a different database and Durable Object namespace for each. `0001_collab` creates the room store. `0002_mcp_discussions` adds three indexes for page and inbox reads. Check for `collab_mcp_threads`, `collab_mcp_comments` and `collab_mcp_activity`. `0003_mcp_read_redemptions` installs single-use read claims. Worker migration `v2` adds the MCP rate limiter. Keep the existing room Durable Objects, D1 records and Drive binding when disabling the new service.

## 4. Other platform databases

Placeholder ids in source are not sufficient evidence of a live deployment. Verify every target independently. This is the current span of migration files in each Worker.

| Database | Run from | Migrations |
|---|---|---|
| `admetos-billing` | `apps/billing` | `0001` to `0004` |
| `admetos-candor` | `apps/candor` | `0001` to `0009` |
| `admetos-cards` | `apps/cards` | `0001` to `0003` |
| `admetos-connections` | `apps/connections` | `0001` to `0005` |
| `admetos-drive`, `admetos-drive-preview` (`--env preview`) | `apps/drive` | `0001` to `0010` |
| `admetos-events` | `apps/events` | `0001` to `0013` |
| `admetos-mcp` (binding `METERS`) | `apps/mcp` | `0001`, `0002` |
| `admetos-research` | `apps/research` | `0001` to `0003` |

Events `0012` adds object audience support and `0013` supports forgetting. Two earlier migrations add indexes, `0010_graph_reads` (the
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

The earlier command migrations for Candor, Cards, Connections, Drive and Research add `admetos_mcp_commands`. Check those and Messaging with [the schema test](../../e2e/test/mcp-migrations.test.ts). Gateway D1 still has two migrations. Apply the gateway's Durable Object migrations `v5` for `OperationStore` and `v6` for `McpProofStore` with the Worker. Preserve its namespace and command rows even after disabling writes. Resolve service binding dependencies in a private stage before public cutover. See [deployment order](mcp.md#dependency-order).

Each of the eight product databases now ends with an additive `mcp_read_redemptions` migration. It creates only the private ticket table, expiry index and cleanup trigger. [Check these eight ledgers](mcp.md#migration-ledger) before [switching on single-use read delegation](mcp.md#single-use-read-rollout). Preserve ticket data across upgrades and failover.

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
