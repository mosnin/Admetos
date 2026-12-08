# 0052 Admetos Cloud: one Cloudflare account as the shared backend, adopted per capability

Status: accepted (2026-12-08). Builds on ADR 0002 (the org is the boundary), 0005 (Cloudflare first, products keep their databases), 0023 (rate limits), 0029 (traces), 0033 (platform meters), 0036 (a platform service bound to Accounts). Code: `packages/contracts/src/cloud.ts`, its test `packages/contracts/test/cloud.test.ts`. First service built on it: Drive (ADR 0053).

## Context

The platform's own services (Accounts, events, billing, the gateway, research, connections, cards) already run as Workers with D1 and Durable Objects. The products do not: Operate is Convex on Vercel, Podium is Node on SQLite or Postgres with LiveKit, Scalar is Next with Prisma on Supabase, Pipes and Everest are Convex, Symbolic and Marketer are Next with their own stores, stored.to is Next with its own Postgres. Each has, or is about to grow, the same handful of needs: files, background jobs, a vector index, model calls with a budget, email in, bot protection, scheduled work.

The question is not "move everything to Cloudflare". ADR 0005 already rejected that for products: each product's database is its own and its team moves fastest in its own stack. The question is which capabilities are worth sharing, how a product adopts one without a migration, and what the shared account must guarantee so that one product, one workspace or one bad deploy cannot hurt the others.

Every limit and price below was read from Cloudflare's documentation (the `cloudflare-docs` source, as published on 2026-12-08). They are in `CLOUDFLARE_LIMITS` and `CLOUDFLARE_PRICES_MICROS`, so a design that depends on one can assert it in a test (Drive's part size does). Where a page was not read, the row says so and the capability is not adopted until it is.

## Decision

### 1. What runs on the shared account

A capability moves to the shared account when three things hold. It is the same need in at least two products. It can sit behind a port with a local adapter, so tests stay offline and a product can leave. And it has a natural tenant key (the workspace id) the service can enforce on every call. Products keep their own databases and their own hosting. They call shared services over HTTPS with Admetos tokens, as they already call Accounts and the bus.

| Capability | Verdict | Why, and the limit that decides it |
|---|---|---|
| R2 (objects) | **Shared, now: Drive (ADR 0053)** | Egress is free and Standard storage is $0.015 per GB-month. Objects go up to 5 TiB, 10,000 parts each. Every product needs files; one bucket per environment, keys under `o/<org>/`. |
| D1 | **Platform services only** | It already backs every platform Worker. A product's relational data stays in its own store (ADR 0005). 10 GB per database and up to 1,000,000 databases per account (100,000 included) make per-service databases cheap. Per-tenant D1 is kept as the scaling move for a service, not a default. |
| Durable Objects | **Platform services only** | Rate limits (ADR 0023), held calls, taint, quiet timers. Up to 10 GB per object and 500 classes on Paid. Coordination for products stays in their stacks (Convex already does it). |
| Queues | **Shared, next** | 128 KB messages, 5,000 messages a second per queue, 14 days retention, $0.40 per million operations. It replaces cron-polled outboxes in platform services first; products get a "run this later" port after that. |
| Workflows | **Later** | 1 MiB per step result, 10,000 steps by default, 50,000 concurrent instances. Adopt only when a platform flow outgrows an outbox plus cron. None does yet. |
| KV | **Platform config only** | 1 write a second per key; reads are cheap ($0.50 per million). Good for published manifests and JWKS caches. Never for counters (use Durable Objects). |
| Vectorize | **Shared, behind Drive's and memory's search ports** | 1,536 dimensions, 50,000 namespaces per index, 20M vectors per index. One namespace per workspace keeps the tenant filter in the index, not in the query. Off until a model is named. |
| Workers AI | **Optional adapter** | $0.011 per 1,000 Neurons, 10,000 a day free. Only behind a port (embeddings for Vectorize). No product depends on it. |
| AI Gateway | **To verify before adoption** | It would give one place for model spend per workspace. Its limits and pricing were not read for this ADR. |
| Hyperdrive | **Per product, its own account** | It speeds up a product's own Postgres (Scalar on Supabase, stored.to) from Workers. It is included on both plans (Free: 100,000 queries a day), but it holds that product's credentials, so it lives in that product's account, not the shared one. |
| Images, Stream | **To verify before adoption** | Drive's previews would use Images first. Not read for this ADR; Drive ships without them (decision 9 of ADR 0053). |
| Calls / Realtime | **No** | Podium's LiveKit is the product; replacing it is a product decision, not a platform one. Not read for this ADR. |
| Email Routing | **To verify before adoption** | Inbound email to a workspace (reply-to-comment in Operate) is a real shared need. Not read for this ADR. |
| Turnstile | **To verify before adoption** | Sign-up and public forms. Not read for this ADR. |
| Browser Rendering | **To verify before adoption** | Research and Drive previews of web pages. Not read for this ADR. |
| Containers | **No, for now** | Sandboxes are Symbolic's and Swarms' product. Not read for this ADR. |

Per product, that means:

| Product | Stays where it is | Adopts from the shared account |
|---|---|---|
| Operate (Convex, Vercel) | Its data, realtime, hosting | Drive for page images and attachments (proven here); the bus and billing it already uses |
| Podium (Node, SQLite or Postgres, LiveKit) | Calls, the floor manager, its database | Drive for recordings and shared files; Queues for post-call work later |
| Scalar (Next, Prisma, Supabase) | Its CRM data | Drive for uploads (it uses Uploadthing today); Hyperdrive in its own account if it moves compute to Workers |
| Symbolic | Its run graph and evidence ledger | Drive for evidence artifacts over 10 KB |
| Pipes (Convex) | Workflows and versions | Drive for attachments |
| Marketer | Its own stack | Drive for assets; Images once verified |
| stored.to | Its memory store | Vectorize behind its own search port only if it chooses; nothing forced |
| Everest (Convex) | Its data | Drive |

### 2. Shared services behind ports

A shared service is an Admetos platform service (`PLATFORM_PUBLISHERS`). It has its own Worker, its own D1, its own manifest, its own MCP tools and its own events. Inside it, every Cloudflare binding sits behind a port with an in-memory adapter: `BlobStore` (R2), `FullTextIndex` (D1 FTS5), `SemanticIndex` (Vectorize), `StorageMeter` (billing). The composition root (`index.ts`) is the only file that names a binding. A product never binds a shared resource itself. It calls the service with a token, and the service applies the tenant rules. That is what lets a product adopt one capability at a time and leave again: the contract is an HTTP API and a URN, not a binding.

### 3. Tenancy and isolation

- **The workspace is the tenant** (ADR 0002). Every row carries `org_id`. Every object key starts with `tenantPrefix(org)` (`o/<org>/`), and `keyBelongsTo` checks it.
- **One resource per service per environment**, named by `cloudResourceName(service, env)`: `admetos-drive` in production, `admetos-drive-preview` in preview. A preview Worker can only bind its own database and bucket; the test fails a `wrangler.toml` that crosses.
- **Blast radius is the service.** Each service has its own Worker, database and bucket. A bad Drive deploy cannot read Accounts' database, because it has no binding to it.
- **Per-tenant D1 is a scaling move, not a default.** One database per service holds every workspace until it nears the 10 GB limit or its write rate. Then the service shards by workspace (the id is already on every row). An enterprise that wants its own database gets one by the same move.

### 4. Cost attribution and metering

The account pays Cloudflare one bill. A service that costs money per workspace meters it into that workspace's wallet as a platform meter (`PLATFORM_METERS`, ADR 0033). It uses `POST /v1/usage` with an idempotency key that names the workspace and the period, so a retry never charges twice. Drive is the first: storage past the free allowance, billed per day (ADR 0053 decision 10). `CLOUDFLARE_PRICES_MICROS` says what the platform pays. What it charges is each service's decision, priced above cost.

### 5. Quotas and limits

Each service enforces its own quotas with compare-and-set statements in its database, so two concurrent requests cannot both pass a check that only one fits. Drive's quota reservation is one `UPDATE ... WHERE used + reserved + n <= quota`. Rate limits are ADR 0023's Durable Object counters, per principal, per workspace and per address. Cloudflare's own limits are designed against in code. Drive's 8 MiB parts fit R2's 5 MiB minimum and the 100 MB request body of the smallest zone plan, and a 5 GiB file needs 640 of the 10,000 parts allowed. Each of those is a test assertion.

### 6. Observability, events, secrets

- **Traces.** Every service wraps its fetch and cron in `withTrace` and `inTrace`, and every outbound call uses `tracedFetch` with a deadline (ADR 0029). An event carries the `traceparent` of the request that caused it.
- **Events.** A shared service publishes as a platform publisher: CloudEvents through its outbox, `actortype: system`, `actorid` its id, with ids-only payloads under strict schemas in `@admetos/contracts`. The tests prove that a name, a size or content cannot reach the bus.
- **Secrets.** They are set with `wrangler secret put` and never written in `wrangler.toml`. `wranglerProblems` fails any variable whose name says secret (`*_SECRET`, `*_TOKEN`, `*_KEY`, `*_PASSWORD`) and that has a value in the file. They are never logged: loggers take named fields, never a whole env.

### 7. Environments and the deploy pipeline

- **Three environments.** `dev` runs locally on `wrangler dev` with in-memory adapters (`*_ALLOW_MEMORY=1` in `.dev.vars`). `preview` and `production` are separate Workers with separate resources, declared as `[env.preview]` in the service's `wrangler.toml`.
- **Deploy order for a service.** Typecheck, the service's tests and the conformance kit. Then `wrangler d1 migrations apply` on preview, deploy to preview and run the smoke test. Only after that the same steps on production. Migrations only add: new columns are nullable or have a default, and a column is dropped one release after the code stops reading it.
- **No agent deploys to production.** The owner runs the production step.

## Rejected

- **Move product databases onto D1.** It breaks ADR 0005 and gains nothing a product needs today. Convex's realtime and Supabase's Postgres are each product's reason for its stack.
- **One giant shared Worker.** One deploy would carry every service's risk, and one binding list would let every service reach every resource.
- **Products bind shared buckets directly.** A product's code would then enforce tenancy. It would not be revocable, and every product would re-implement the key rules.
- **A database per workspace from day one.** At 100,000 included databases it is affordable, but every migration would run N times and every cross-workspace admin query would fan out. Keep it as the scaling move.

## Invariants as tests

- Every `apps/*/wrangler.toml` is named `admetos-<service>`, has a compatibility date, writes no secret as a value, and binds only its own environment's resources (`cloud.test.ts`).
- Tenant keys: a key under another workspace's prefix, or with `..`, is refused (`cloud.test.ts`).
- Design limits hold against the verified Cloudflare limits (`cloud.test.ts`).
- The first service's tenancy, metering, events and secrets rules are proved in `apps/drive/test`.

## Solo accounts

A person alone has a personal workspace (ADR 0015), and a shared service treats it like any other: the first call creates its row. There is nothing to set up and nothing to install. Platform services need no installation.

## How products adopt it

1. Choose the shared service (Drive first). Do not choose a Cloudflare capability.
2. Register nothing in the product's own stack beyond one URL (`DRIVE_URL`) and the client credentials the product already has.
3. Call the service with an app token for its audience. Store URNs, never keys or signed URLs.
4. Keep a fallback until the owner turns the service on in that environment. Operate's page images fall back to Convex storage.

## Adoption plan, ranked by leverage

1. **Drive (ADR 0053).** Every product stores files. Built here, adopted in Operate.
2. **Queues behind the platform's outboxes.** It removes cron polling latency from the bus, billing and Drive. Port: the existing `drainOutbox` publisher.
3. **Vectorize behind Drive's and memory's search ports.** One semantic layer across files and memories, a namespace per workspace.
4. **Email Routing for workspace inboxes**, after its limits are read.
5. **AI Gateway for per-workspace model spend**, after its limits are read.

## Owner steps

- Keep one Cloudflare account on the Workers Paid plan for the platform; products keep their own accounts for their own stacks.
- For each shared service and environment, create its resources with the names `cloudResourceName` gives, then fill the ids in `wrangler.toml`.
- Read the Cloudflare pages this ADR marks "to verify" before adopting those capabilities, and add their limits to `CLOUDFLARE_LIMITS`.
