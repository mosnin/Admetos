# Admetos MCP for Python

Expose a reviewed set of reads on a product's HTTPS route. The global gateway authenticates the host. The product verifies a separate, short-lived Accounts delegation, then checks current workspace membership, tool permission and record access. This package implements the stateless product protocol `2026-07-28`. It is an ASGI endpoint for the product team. Users continue to connect to their workspace gateway.

## Install and verify

Use Python 3.11 or newer. Install the wheel from a controlled release together with your application's reviewed dependency lock. This source tree does not imply publication to a package index.

```sh
python -m pip install --no-index --find-links ./approved-wheels ./admetos_mcp-0.9.0rc3-py3-none-any.whl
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

Start from `examples/notes.py` in the source kit. It exports `build(notes, load_public_keys)`. The sample URLs are placeholders. Supply a tenant-aware repository and your trusted issuer key loader. Mount the resulting `Product` through the service's ASGI HTTP router on the exact configured path. Leave lifespan and other paths with the parent application.

1. Define the smallest useful `Record` input and output with bounded Pydantic fields. Use closed nested records. Map each name to a `Read` with exact scopes, `principals` and optional `person_roles`. An agent is a distinct principal with an agent id and a role of `agent`. A person-only rule never authorizes an agent.
2. Specify a canonical lowercase HTTPS host and literal route in `Catalog`. Use an ASCII DNS hostname without a port, query, fragment or percent escapes. Choose a short stable application slug. Keep dotted names in source. The gateway supplies their portable spelling.
3. Supply an asynchronous `authorize(actor, access)` that returns a `frozenset` containing **only** the allowed members of `access.names`. Return an empty set for a denial. Check current permissions against your product's primary. Each list page can share one batched decision. A call supplies the typed arguments and exactly one candidate name. A new request repeats authorization.
4. Constrain the final business query by `actor.workspace`, `actor.kind`, `actor.id` and the authorized row. Treat the signed role, membership version and teams as inputs to review. A product's own revocation wins. Never use arguments to select the tenant, actor, credential or upstream endpoint.
5. Export `product.catalog.mcp` as the manifest MCP section, merge `product.catalog.auth` with your application's actual OAuth settings, and use `product.catalog.listing` as the deduplicated tools listing. Review the three artifacts together with the matching `admetos-conformance --mcp` and `--stage-mcp` commands. A product cannot approve its own installation.

An existing FastMCP deployment can share its internal read functions with this route. Refactor functions to take the verified principal explicitly. Never relay requests to an existing desktop stdio server under a common API key. Never infer read safety from the function name or a description. A handler that consumes messages, calls a paid provider or changes records needs a different reviewed implementation.

## Budgeted fixed keys

If a key owner limits the lifetime number of reads, the signed product credential requires one durable redemption before the read handler can run. Without a store, that read is refused. The issuer has already used one grant. Avoid retries on a refusal or lost reply. Other credential classes and listings do not touch this store.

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

An application using a different primary supplies an async `redeem(ticket, expires)` callback. Return exactly `True` only after one atomic, durable insert of a previously absent ticket. The arguments are a fingerprint and an expiry in Unix seconds. Check expiry at the primary and retain rows for at least ten minutes past expiry. The SQLite adapter reclaims up to eight expired rows on each insertion. Use synchronized clocks, durable commits and a primary that cannot lose acknowledged writes during failover. An independent database per process would allow multiple admissions. A crash can consume the grant without producing any data.

## Issuer configuration

`IssuerKeys(load_public_keys)` accepts an async zero-argument loader. Return the parsed public JWKS from the **configured** Accounts origin's `/.well-known/jwks.json` or from an authenticated internal publication of that key set. Verify TLS, pin the origin, deny redirects, set byte and time limits and apply normal service egress controls. The library performs no network requests or dynamic discovery. No header, argument or token selects the key source.

Only public ES256 P-256 keys with a unique `kid` are accepted. Use one loader per event loop and issuer. The immutable public material is eligible for 60 seconds by default, configurable from 1 to 300 seconds. A cold or expired snapshot refreshes once for overlapping requests. A failure stops requests and backs off for one second. An unknown key id fails verification against the current snapshot. It never forces an extra fetch. Publish planned rotations with overlap. On immediate retirement call `invalidate()` on every process or recycle the fleet, then check the new public set. For a stricter retirement objective, supply a provider returning a fresh `PublicKeys` directly. Already executing operations need their own incident response.

## HTTP and data boundary

- Preserve the configured HTTPS host, path, HTTP method, MCP headers, JSON parameters, `Authorization` and any `admetos-receipt-id` through trusted ingress. Strip untrusted forwarding headers at the edge. Configure the ASGI server's scheme through trusted infrastructure. No browser origin, wildcard route, URL rewriting, compression, redirect or session cookie is needed.
- Upgrade Accounts first. Delegated lists require the signed `admetos_mcp_selection` claim. Keep every declared name in the catalog even when permissions suppress its listing. An old issuer, changed name set or missing claim stops discovery. The ASGI handler passes only selected and eligible names to the live ACL callback.
- The verifier checks the issuer, the single `urn:admetos:app:<id>` audience, `at+jwt` type, time bounds, principal form, destination, signed purpose and method. For a call it also checks the read effect, exact tool and canonical digest of the complete parameters and receipt. Accounts checks the installed authority when exchanging the grant. Keep the gateway definition lock and the product authorization checks active.
- Install rc2 on the product before enabling fixed key arguments. rc1 rejects the new permit shape. The original argument commitment and the current receipt-bound call must both match. Only key-backed people can use this form. Preserve the exact compact UTF-8 body from the trusted gateway. A constrained call is limited to 16 KiB including protocol metadata. Argument numbers must be safe integers. Use NFC strings and test the product runtime's Unicode version for non-ASCII values. Unsupported values fail closed. A pinned identifier may refer to changing data, so continue to authorize the record on every call.
- A list token lasts at most 300 seconds. A call token lasts at most 60 seconds. There is no general OAuth access-token or client-credential fallback. The request deadline defaults to five seconds and cannot exceed 30. Use non-blocking application code, bounded driver timeouts and cancellation-aware queries.
- Only the eleven pilot read scopes are eligible. The interface has no writer, cost-bearing request, credential issuer or automatic registration. The handler must still be a true read. The adapter never treats returned text as instructions.
- Limits are 1 MiB per request, 64 KiB per tool, 2 MiB of definitions, at most 500 tools, at most 100 tools per page and a 4 MiB response. Use finite JSON numbers and interoperable integers up to `2⁵³ − 1` in magnitude. Use strings for larger identifiers.
- Keep output projections narrow. The adapter refuses invalid results, known credential shapes and the invoking bearer. Project-specific secrets must be removed before return. Do not put JWTs, private fields, exception strings, request bodies or unredacted record identifiers in telemetry.

Run a staging test with the real router, current issuer keys, product membership service and per-record database authorization before enrollment. Test owner, member and agent visibility, revocation, unavailable issuer data, the wrong tenant, stale permissions, disconnect and an expired grant. The local test uses a synthetic Notes repository and an in-process grant issuer.
