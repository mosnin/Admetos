# Admetos MCP for Python

Expose a reviewed set of reads on a product's HTTPS route. The global gateway authenticates the host. The product verifies a separate, short-lived Accounts delegation, then checks current workspace membership, tool permission and record access. This package implements the stateless product protocol `2026-07-28`. It is an ASGI endpoint for the product team. Users continue to connect to their workspace gateway.

## Install and verify

Use Python 3.11 or newer. Install the wheel from a controlled release together with your application's reviewed dependency lock. This source tree does not imply publication to a package index.

```sh
python -m pip install --no-index --find-links ./approved-wheels ./admetos_mcp-0.9.0rc9-py3-none-any.whl
```

For development, start from the platform checkout with the frozen Node workspace installed. This builds the wheel in a temporary environment and runs both Python and actual Accounts-to-gateway integration tests before copying the artifact to a **new** directory.

```sh
pnpm mcp:check:python --out /tmp/verified-python
```

The release check verifies two builds from different directories, including one from only the package inputs. It checks the exact source file set, the Apache license, the PEP 561 type marker and every digest and length in the wheel's `RECORD`. It uses a fixed ZIP time to remove filesystem modification dates. The printed SHA-256 identifies the tested bytes. Compare that value through the release channel before installing.

Pass `--wheelhouse /path/to/approved-wheels` to keep Python dependency installation offline. It must contain wheels matching `ci.txt` for the target interpreter. Otherwise pip uses the configured index. CI requires hashes and prebuilt wheels. Regenerate the test lock deliberately from this directory and review the changes.

```sh
uv pip compile --only-binary :all: --python-version 3.11 --generate-hashes \
  --no-header pyproject.toml ci.in -o ci.txt
```

## Wire a product

Start from `examples/notes.py` in the source kit. It exports `build(notes, load_public_keys, redeem=...)`. This example requires a person, a metered read with the exact reviewed input, and a shared ticket store. The sample URLs are placeholders. Supply a tenant-aware repository and your trusted issuer key loader. Mount the resulting `Product` through the service's ASGI HTTP router on the exact configured path. Leave lifespan and other paths with the parent application.

1. Define the smallest useful `Record` input and output with bounded Pydantic fields. Use closed nested records. Map each name to a `Read` with exact scopes, `principals` and optional `person_roles`. An agent is a distinct principal with an agent id and a role of `agent`. A person-only rule never authorizes an agent.
2. Specify a canonical lowercase HTTPS host and literal route in `Catalog`. Use an ASCII DNS hostname without a port, query, fragment or percent escapes. Choose a short stable application slug. Keep dotted names in source. The gateway supplies their portable spelling.
3. Supply an asynchronous `authorize(actor, access)` that returns a `frozenset` containing **only** the allowed members of `access.names`. Return an empty set for a denial. Check current permissions against your product's primary. Each list page can share one batched decision. A call supplies the typed arguments and exactly one candidate name. A new request repeats authorization.
4. Constrain the final business query by `actor.workspace`, `actor.kind`, `actor.id` and the authorized row. Treat the signed role, membership version and teams as inputs to review. A product's own revocation wins. Never use arguments to select the tenant, actor, credential or upstream endpoint.
5. Export `product.catalog.mcp` as the manifest MCP section, merge `product.catalog.auth` with your application's actual OAuth settings, and use `product.catalog.listing` as the deduplicated tools listing. Review the three artifacts together with the matching `admetos-conformance --mcp` and `--stage-mcp` commands. A product cannot approve its own installation.

An existing FastMCP deployment can share its internal read functions with this route. Refactor functions to take the verified principal explicitly. Never relay requests to an existing desktop stdio server under a common API key. Never infer read safety from the function name or a description. A handler that consumes messages, calls a paid provider or changes records needs a different reviewed implementation.

## Bind product accounts

When Accounts and your application use different identities, install rc9 and start with [the SQLite adapter](examples/local_notes.py) and [its schema](examples/local_notes.sql). It exposes the same single person-only Notes read. It uses the product primary to translate identity and check the exact row. The service needs no outbound connection to an existing MCP or desktop session.

1. Apply the schema and `READ_REDEMPTIONS_SQL` to one disposable SQLite primary. Require foreign keys on every administrative connection. Publish `note_links` and `note_acl` only through trusted application code after the user and client have been approved. Retire a link by setting `active = 0` and incrementing `revision` in the same update. Prohibit replacement inserts, id reuse, filesystem access by clients and restores that roll back acknowledged grants. Use a new grant identity and assignments on identity changes.
2. Mount `local_notes.build(primary, load_public_keys, redeem=sqlite_read_redemptions(primary))` with an absolute `Path`. The link lookup matches issuer, product, workspace, principal kind, subject and client id verbatim. Personal access keys may share a client id. This mapping cannot distinguish individual keys. Keep credential restrictions and revocations in Accounts.
3. `LocalProduct` calls `resolve(LocalKey)` once per eligible page or ordinary call. With `record_id_field="note_id"`, it calls `resolve_record(LocalKey, LocalRecordTarget)` instead for each read. This function receives only the key, local operation and exact signed ID. Require one live link and one current assignment. Return a `LocalRecordGrant` with the linked grant, tool, record ID, minimum role and literal `True`. Return one active `LocalGrant` from an authoritative snapshot or `None` for any missing, ambiguous or stale link. Include only explicit local tool names. The membership version must match the signed value, including absence. This example requires a version. A product can insist on stronger checks than the SDK.
4. Only a `LocalContext` and validated input reach the record handlers. The signed person role must qualify, and the lower of signed and local roles must independently qualify. The local tool set must already incorporate the product's own role restrictions. An agent requires an explicit declaration and a separate grant with role `agent` and no membership version.
5. `authorize` returns exactly `True` only when all remaining input and domain checks pass. In the example, the joined resolver has already proved the assignment and the adapter has checked the minimum role. A required ticket is claimed after that check. `query` must repeat the live checks in the same snapshot as the projection. Return `None` on denial. Construct `LocalResult` from that query's workspace, actor, grant, revision, operation, permission and public fields. For a [joined read](../../../docs/specs/mcp-local.md#look-up-one-record-by-id) include `record_id` and `minimum_role` on that result as well. Copying those coordinates from the request would defeat the check. Bump the revision on every authority change, even if an earlier policy is reinstated.

The [database test](tests/test_local_notes.py) uses the same actor and note ids in two workspaces. It withdraws and restores an assignment during redemption and requires a fresh ticket. Role changes, revocations, primary availability, freshness of the publisher and the actual SQL predicates remain product responsibilities. The example opens a read-only connection per check and uses a short busy timeout. On a distributed primary use a bounded pool, current reads, statement deadlines and one durable redemption ledger. A cancelled Python task may leave a database thread running. Keep queries side-effect free.

## Ticket requirements

Set `read_ticket` separately on each `Read`. Review the exported `readTicket` alongside the allowed principals. The product enforces this requirement before the record authorization callback. A wider key or a broader workspace setting cannot relax it.

| Product requirement | Acceptable call after all other checks |
| --- | --- |
| Omitted or `None` | An ordinary authorized read, or a stricter credential with all of its own restrictions |
| `"single-use"` | A metered fixed read key or a Govern agent run with exact arguments and `oncePerTool: true` |
| `"fixed-single-use"` | Both a ticket and a matching original input commitment, including for people |

Keep `principals=("person",)` for the example. A product that grants agents must check the agent's current assignment, workspace and record permissions in both callbacks. Accounts exchanges the run for a separate product credential. For exact agents, the ASGI verifier requires Govern provenance and a signed marker matching the ticket mode. The run bearer and its raw list of rights never belong at the product. Normal OAuth grants have no tickets. For a fresh OAuth connection, the person can choose one-time reads, approve exact arguments and set an end time. Each selected tool then has a single ticket across refresh and sign-in. Accounts marks only its bound product read with `admetos_oauth_ticket: true`. This requires both a fixed proof and single redemption. A raw OAuth grant, an agent marker or a key claim in the same token is refused.

The inputs bind a complete argument object. For this example choose `notes_get_note context:read` in the personal fixed read list, a limit of `1` and `{"notes_get_note":{"note_id":"visible"}}` in the reviewed inputs for a disposable test note. The note id is illustrative. Each issuance can spend one unit from the key's allowance. A limit larger than one permits several distinct tickets, each redeemable once. For agents, one per selected tool is per run. Start a new review for new work.

Install rc9 and the current Accounts, gateway and contracts together before admitting ticketed products. The listing selection commits to all sorted names and their minima whenever any tool requires tickets. A policy change requires new installation and definition review. Unchanged catalogs without a minimum keep the previous listing digest. Retire older replicas before routing any reads with a new requirement.

## Budgeted fixed keys

For a budgeted person key or a one-ticket-per-tool agent run, the signed product credential requires one durable redemption before the read handler can run. A catalog declaring a minimum cannot start without `redeem`. Otherwise a missing store refuses the individual ticketed call. The issuer has already used one grant. Avoid retries on a refusal or lost reply. Other credential classes and listings do not touch this store.

For processes sharing one trusted local SQLite primary (3.38 or newer), run the migration once under the database owner. Then configure the adapter with the same primary. All replicas must share the same committed state.

```python
from contextlib import closing
from pathlib import Path
import sqlite3
from admetos_mcp import READ_REDEMPTIONS_SQL, sqlite_read_redemptions
from notes import build

path = Path("/var/lib/notes/tickets.sqlite")
with closing(sqlite3.connect(path)) as db:
    db.executescript(READ_REDEMPTIONS_SQL)
app = build(notes, load_public_keys, redeem=sqlite_read_redemptions(path))
```

An application using a different primary supplies an async `redeem(ticket, expires)` callback. Return exactly `True` only after one atomic, durable insert of a previously absent ticket. The arguments are a fingerprint and an expiry in Unix seconds. Check expiry at the primary and retain rows for at least ten minutes past expiry. Both supplied adapters reclaim at most eight expired rows per claim statement. Use synchronized clocks, durable commits and a primary that cannot lose acknowledged writes during failover. An independent database per process would allow multiple admissions. A crash can consume the grant without producing any data.

### Handle SQLite bursts

The adapter shares a bounded queue across handles for the same resolved file and event loop. There is no fill timer. A quiet service submits one claim in autocommit. When requests arrive together, up to 32 SQL statements share a transaction. Each statement checks its own ticket and deadline. No success is returned until the commit completes. If the database fails, all requests in that transaction lose their replies. A later transaction may still proceed.

The queue counts both active and waiting claims and refuses new work at 512. Use upstream concurrency limits and a separate service budget per product. A cancelled request waiting for dispatch is skipped. A cancellation after dispatch can still spend its ticket. A worker owns a short-lived connection and can outlive the caller. Never refund or replay after cancellation or an unknown result.

Distinct event loops and processes still compete for the primary. The queue is a local optimization. Correctness across replicas still requires the shared unique index, writer clock, a durable file and honest commit acknowledgements. A distributed fleet should use a shared transactional primary with a tested failover policy.

For a local comparison, set `MCP_PYTHON` to an absolute interpreter path with the reviewed wheel installed. Run `pnpm --silent mcp:bench:python` in the platform checkout. The comparison uses disposable synthetic databases, 100 individual pairs and eight rounds of bursts at five widths. It alternates the order and records stored rows as well as times. Recheck on a representative volume. Saturation, file locks and durability settings affect the result.

### Use PostgreSQL

For a fleet using PostgreSQL, apply `POSTGRES_READ_REDEMPTIONS_SQL` once as the migration owner, after any TypeScript command migration. It installs exactly the same schema and policies as the TypeScript read ledger. Skip this migration if that version is already installed. Keep `admetos_mcp` private and off public data APIs. Grant a dedicated runtime role only `USAGE` on that schema and `SELECT, INSERT, DELETE` on `admetos_mcp.read_redemptions`. Use a non-owner role without superuser, role inheritance, schema creation or row-security bypass. The policies reject out-of-window insertions and prevent removal of live or recently expired rows. Never grant update or truncate privileges.

Use `postgres_read_redemptions` with a dedicated asyncpg pool on a durable writable primary. Install the driver with your product's locked dependencies. The adapter imports no driver and never receives a connection string. Configure verified TLS or a protected local socket, a trusted search path, synchronous commits, a bounded pool and connection, lock and statement deadlines. Require acknowledged rows to survive failover. This callback refuses connections already in a transaction. It checks the one returned ticket and the final time after releasing the connection. On connection loss or cancellation the insert may already have committed. Withhold the result and do not retry.

```python
from admetos_mcp import postgres_read_redemptions
from notes import build

redeem = postgres_read_redemptions(primary_pool)
app = build(notes, load_public_keys, redeem=redeem)
```

Use `pnpm mcp:check:python --postgres --out /tmp/verified-python-pg` on a Linux test host with local PostgreSQL tools. Set `MCP_PG_BIN` to their absolute directory if `pg_config --bindir` cannot locate them. The fixture creates and removes its own cluster in a private directory with a Unix socket and no TCP listener. It uses only synthetic fingerprints. Both runtimes queue for the same table lock, contest 32 tickets and replay the other runtime's committed tickets. The test compares both SDKs' migration and claim statements byte for byte. For offline tests include the additional wheels from `ci-postgres.txt` in the wheelhouse. To update that test-only driver lock, review `ci-postgres.in` and run `uv pip compile --only-binary :all: --python-version 3.11 --generate-hashes --no-header --no-annotate ci-postgres.in -o ci-postgres.txt`.

### Test the shared store

Use `verify_read_redemptions` only on a disposable primary with the product's actual schema and privileges. Each index needs an independently opened client. The fixture owns teardown. For SQLite, `test_path` points to a new migrated file.

```python
from admetos_mcp import sqlite_read_redemptions, verify_read_redemptions

async def check(test_path):
    async def open_client(index):
        return sqlite_read_redemptions(test_path)

    report = await verify_read_redemptions(open_client)
    if report["ok"] is not True:
        raise RuntimeError(report["stage"])
    return report
```

Each run opens 32 clients plus a fresh handle, refuses stale and overlong grants, races one ticket and admits 32 different tickets. It checks that the new client sees old commitments and earlier clients see its own. It writes 34 synthetic rows and checks 65 duplicate denials. A passing report still says `approved: false`. Rehearse restart, primary loss, restoration, clock skew, latency and cancellation in your environment. The fixture has a 60 second cooperative timeout. Bound database I/O separately.

## Issuer configuration

`IssuerKeys(load_public_keys)` accepts an async zero-argument loader. Return the parsed public JWKS from the **configured** Accounts origin's `/.well-known/jwks.json` or from an authenticated internal publication of that key set. Verify TLS, pin the origin, deny redirects, set byte and time limits and apply normal service egress controls. The library performs no network requests or dynamic discovery. No header, argument or token selects the key source.

Only public ES256 P-256 keys with a unique `kid` are accepted. Use one loader per event loop and issuer. The immutable public material is eligible for 60 seconds by default, configurable from 1 to 300 seconds. A cold or expired snapshot refreshes once for overlapping requests. A failure stops requests and backs off for one second. An unknown key id fails verification against the current snapshot. It never forces an extra fetch. Publish planned rotations with overlap. On immediate retirement call `invalidate()` on every process or recycle the fleet, then check the new public set. For a stricter retirement objective, supply a provider returning a fresh `PublicKeys` directly. Already executing operations need their own incident response.

## HTTP and data boundary

- Preserve the configured HTTPS host, path, HTTP method, MCP headers, JSON parameters, `Authorization` and any `admetos-receipt-id` through trusted ingress. Strip untrusted forwarding headers at the edge. Configure the ASGI server's scheme through trusted infrastructure. No browser origin, wildcard route, URL rewriting, compression, redirect or session cookie is needed.
- Upgrade Accounts first. Delegated lists require the signed `admetos_mcp_selection` claim. Keep every declared name in the catalog even when permissions suppress its listing. An old issuer, changed name set or missing claim stops discovery. The ASGI handler passes only selected and eligible names to the live ACL callback.
- The verifier checks the issuer, the single `urn:admetos:app:<id>` audience, `at+jwt` type, time bounds, principal form, destination, signed purpose and method. For a call it also checks the read effect, exact tool and canonical digest of the complete parameters and receipt. Accounts checks the installed authority when exchanging the grant. Keep the gateway definition lock and the product authorization checks active.
- Install rc9 on the product before enabling one-time OAuth reads, fixed agent inputs or ticket minima. The original argument commitment and the current receipt-bound call must both match. Fixed keys for people, one-time OAuth reads and exact Govern approvals can use this form. Preserve the exact compact UTF-8 body from the trusted gateway. A constrained call is limited to 16 KiB including protocol metadata. Argument numbers must be safe integers. Use NFC strings and test the product runtime's Unicode version for non-ASCII values. Unsupported values fail closed. A pinned identifier may refer to changing data, so continue to authorize the record on every call.
- A list token lasts at most 300 seconds. A call token lasts at most 60 seconds. There is no general OAuth access-token or client-credential fallback. The request deadline defaults to five seconds and cannot exceed 30. Use non-blocking application code, bounded driver timeouts and cancellation-aware queries.
- Only the eleven pilot read scopes are eligible. The interface has no writer, cost-bearing request, credential issuer or automatic registration. The handler must still be a true read. The adapter never treats returned text as instructions.
- Limits are 1 MiB per request, 64 KiB per tool, 2 MiB of definitions, at most 500 tools, at most 100 tools per page and a 4 MiB response. Use finite JSON numbers and interoperable integers up to `2⁵³ − 1` in magnitude. Use strings for larger identifiers.
- Keep output projections narrow. The adapter refuses invalid results, known credential shapes and the invoking bearer. Project-specific secrets must be removed before return. Do not put JWTs, private fields, exception strings, request bodies or unredacted record identifiers in telemetry.

Run a staging test with the real router, current issuer keys, product membership service and per-record database authorization before enrollment. Test owner, member and agent visibility, revocation, unavailable issuer data, the wrong tenant, stale permissions, disconnect and an expired grant. The local test uses a synthetic Notes repository and an in-process grant issuer.
