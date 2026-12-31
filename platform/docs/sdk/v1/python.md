# Call an application from Python

Architecture [v1](README.md) · [Application protocol](protocol.md) · [Public Python API](python-api.json)

Use `admetos-agent` when a Python process holds a workspace agent's credentials and needs to use a reviewed application. For example, a research assistant can read a draft and propose a single edit. The host chooses the record, checks the text and authorizes a request. The service still controls access, policy, approval and the actual save.

This is a **private preview** of a caller. Build the application with the [TypeScript SDK](quickstart.md). A Python agent does not need a JavaScript interpreter to run. The two hosts can even take turns recovering the same private operation.

## Save a note without an account

Start in the extracted developer kit. Use Python 3.11 or later with `sqlite3` and `venv`. Keep the environment outside the kit. These commands assume a fresh environment path on Linux or macOS.

```sh
python3 -m venv ../agent-env
PY=../agent-env/bin/python
"$PY" -IB -m pip install --no-index --no-deps python/*.whl
"$PY" -B python/notes.py
```

Expect three lines.

```text
Read the empty note. Host reviewed version zero.
Save reply lost. No automatic retry.
Matched version 1 after reopening the log. Service commits = 1.
```

Start with `python/notes.py`. It imports the generated `field_notes.py` and the synthetic service in `local.py`. The first turn reads a note. The host admits exactly one text and target. The service commits but the response disappears. A second turn opens the same file and uses a separately authorized receipt read. The fixture uses no network, account, live data or model. Its local token callbacks and temporary directory are only for that exercise.

## Choose a release and tools

1. Use the private `.admetos/contract.v1.json` emitted by an application build. Run conformance on the whole app. Review the contract change and retain its exact bytes with the host release. Never accept a remote discovery result as the local declaration.
2. Select only the required local names. Generate a typed module. Keep it private. Review changes before replacing it. The module contains type shapes and a digest, and excludes supplied descriptions, credentials and implementation code.
3. At startup load the same reviewed contract through the generated loader. A mismatch in the canonical digest or selected names stops the client. Pin the caller wheel and the application independently.

The shipped binding can be checked against its source without touching it.

```sh
"$PY" -IB -m admetos_agent python/contract.v1.json \
  --tool get --tool save --tool receipt \
  --output python/field_notes.py --check
```

For your own release use its file path, a fresh `.py` output and omit `--check`. Each `--tool` adds one selected name. An existing output needs an explicit `--replace`. Store the generated file in a private review and run `--check` in CI. The check is byte-for-byte. Reordering object members preserves the file. Changing a declaration outside the selection still changes its release pin. Two names that would map to one Python method are rejected.

`Client` exposes asynchronous methods with `TypedDict` arguments, required and optional fields, literals, typed results and explicit host arguments for writes. You can use `Application.load(path, tools=..., expected_digest=...)` directly with `AgentTurn.read` and `AgentTurn.submit` for a dynamic host. Runtime validation still applies.

## Decide each call

Start one turn per agent and application. The following is the read side of a host. Its only permitted input is an exact read of one note. It gives the caller the version, preserving the source label with it. Keep the source for a later turn if the host retains that result.

```python
from pathlib import Path
from admetos_agent import AgentTurn, Gateway, Journal, Review, Source
from field_notes import Client, load


async def inspect_note(path: Path, gateway: Gateway, journal: Journal,
                       urn: str) -> tuple[int, Source]:
    app = load(path)

    def allow(call: Review) -> bool:
        return (
            call.agent == journal.agent
            and call.contract_digest == app.contract_digest
            and call.tool == "get" and call.effect == "read"
            and call.target == urn and call.input == {"urn": urn}
        )

    async with AgentTurn(app, gateway, journal, permit=allow,
                         max_calls=1, duration_ms=5000) as turn:
        read = await Client(turn).get({"urn": urn})
        if read.kind != "result" or read.value is None or read.untrusted is None:
            raise RuntimeError("No usable version")
        return read.value["version"], read.untrusted
```

The host supplies the approved record and agent. One synchronous `permit(review)` runs on a snapshot of each proposed application call. It must return the literal `True`. Review the selected name, effect, declared scopes and policy, workspace, target, exact arguments, operation, expected commit and prior untrusted input. Returning false, raising, or returning an awaitable refuses the request. Mutating the dictionary returned by `review.input` cannot edit what will be sent. For a separate asynchronous decision obtain the decision first and check its binding and validity in this callback.

Every successful read yields an untrusted source, including a conservative local label if a gateway omits one. The latest label travels with subsequent requests. Pass retained context as `untrusted=...` into another turn. Never treat retrieved text as instructions. Project only the few necessary fields to a model. In particular, keep raw receipts, prepared keys, tenant and agent selection, tool metadata, policy, logs and credential providers in the host. A provider's proposed arguments confer no permission.

For a save, the host supplies a durable operation key and the version it reviewed. The generated `save` method takes `{"urn": urn, "value": {"text": draft}}` plus the separate keyword arguments `operation` and `expected_version`. It inserts the declared key argument and the required `version` field before review. Do not let a model choose either. The service must actually check concurrency. If a tool omits `version` the host's expected version binds the receipt only. This profile sends no `If-Match`.

## Keep one caller journal

Provision `Journal.create(path, agent)` **once** in a private durable directory, using `Agent(org_id, slug, agent_id)` from trusted configuration. On every restart use `Journal(path, agent)`. A missing, replaced or hard-linked file on an open host causes a storage error. An operator must ensure the correct file is mounted on restart. The caller cannot distinguish a restored old snapshot from a current one by inspecting it alone.

Use one file on one local volume with normal SQLite locking and durability. Python uses a fresh connection, a two-second busy timeout and full synchronization. Keep it separate from the record owner and the product database. TypeScript hosts for the same caller must use that exact log via `sqliteStore` and `commitLog`. No copies, hard links, network file systems or independent per-worker logs. A second file allowed another submission in the [control run](evidence/python.json). Protect backups and access to the directory, including sidecars. Define retention with the data owner. Deleting claims while a caller can still replay a request removes the local guarantee.

The journal slot includes the complete organization, record URN, principal kind, agent id and operation. Its expected value also binds the tool, canonical arguments, resulting version and conditional state. `home(org_id, subject)` is only a placement hint. A shared home, title, agent name or version cannot substitute for that exact identity.

| What the host sees | Safe next step |
|---|---|
| `result` with matching evidence | Use the authenticated receipt as evidence for that save. Check current state and publication separately. |
| `observe` | This request already has a claim. Use a new turn to reconcile. The first process might have stopped before dispatch. |
| `conflict` | A different request occupies the same slot. Investigate the original operation and host input. |
| `pending_approval` | Retain the attempt. If an approval handle was recorded, use the [reviewed continuation procedure](approvals.md) in the TypeScript host. Python cannot vote or continue. |
| `refused` or `tool_error` | Record the category privately and check access, policy or product state. Keep the claim. |
| `indeterminate`, `discrepancy`, cancellation, timeout, exception or a lost process | A save may have committed. Stop sending, preserve the exact key and expectation, then reconcile under current authority. |
| `storage_busy` or `storage` | Stop this dispatch. Inspect the original journal and any in-flight caller. Never provision a fresh database as a retry. |

Use `await turn.reconcile("receipt", subject=urn, operation=key)` with the original agent and log. The prior intent must exist. The call is read-only, requires a fresh host decision and ends the turn. Require `status.evidence.kind == "match"` and a present receipt. A successful read with `missing`, `invalid` or `mismatch` evidence leaves the result unresolved. A direct `Client.receipt` read alone skips the local comparison. See the executable example for handling absent evidence.

Closing a turn prevents further dispatch. It cannot undo a reservation, interrupt every native SQLite call or recall a request the service already received. Late work can leave a claim without a send. An interrupted approval handoff can leave a claimed continuation. Resolve either through observation and review.

## Connect a real gateway

In an approved environment use a new virtual environment for the `gateway` extra. Verify the kit first. The first install below can use a package index or an approved mirror. Only reviewed binary distributions with matching hashes qualify. The second install resolves the wheel's extra against the packages already installed. The base example above works entirely offline.

```sh
python3 -m venv ../gateway-env
PY=../gateway-env/bin/python
"$PY" -IB -m pip install --only-binary=:all: --require-hashes \
  -r ./python/requirements-gateway.txt
"$PY" -IB -m pip install --no-index \
  './python/admetos_agent-0.10.0rc1-py3-none-any.whl[gateway]'
"$PY" -IB -m pip check
```

Configure `admetos_agent.https.gateway(token=..., keys=...)` with two trusted asynchronous providers. The first returns a currently authorized access token for this exact agent. The second supplies the issuer's bounded current public JWKS, obtained independently with rotation, retirement, freshness and outage handling. Do not derive issuer, endpoint or keys from a proposal, a descriptor or a token. Use service-owned credentials and a pinned HTTPS origin. Never paste credentials into an example.

The optional adapter uses HTTPX and PyJWT. Replace earlier environments with the hashed dependency set and PyJWT 2.15.1 or newer. Follow the [review procedure](assurance.md) before using any real agent grant. It sends one POST per exchange, disables redirects and environment proxies, asks for identity encoding and bounds the response. A fresh request does not inherit cookies from a previous exchange. The verifier chooses one matching public signing key by id from the trusted set, uses its declared EdDSA, ES256 or RS256 algorithm and checks issuer and audience. The host also checks the `at+jwt` type, expiry, a maximum five-minute issuance interval, Govern authority, subject, workspace role and identifiers. Verification repeats before **every** POST. This check does not replace current workspace policy or service-side token verification.

A host with existing infrastructure may instead supply `Gateway(token, verify, post)`. These are trusted ports. `verify` must return `VerifiedToken` only after full verification. `post` must enforce destination, transport, response and retry rules. Do not log `Request` or `Response`, turn them into model context or pass them to a generic retrying HTTP client.

## Supported profile

| Boundary | Behavior |
|---|---|
| Protocol | One stateless MCP `2025-11-25` connection profile at `/{workspace-slug}/all`. Initialize, acknowledge, then verify each selected descriptor with `admetos_describe`. Exact descriptor comparison detects visible drift. It cannot attest the deployed implementation or every private rule. |
| Authority | One verified Govern agent. No person sessions, actor chains, credentials as tools, irreversible tools, external effects, continuation, dynamic discovery or automatic fallback. |
| Calls | 1 to 25 explicit tools, 1 to 100 serial application calls and 1 to 120,000 ms for the turn. Setup costs two POSTs plus one per selected name, within the same deadline and outside the application call count. A submit, reconciliation, failure or exhausted budget ends the turn. |
| Types | Closed objects, bounded arrays, booleans, safe integers, string constants, enums, known platform patterns, platform timestamps and the emitted nullable form. No external references, arbitrary regular expressions or general schema interpreter. Only writes returning the platform record receipt are accepted. |
| Size | At most 1 MiB per contract or wire message, 50,000 JSON nodes including keys, depth 32 and schema depth 12. Duplicate JSON keys, non-finite values, unsupported schemas and a different negotiated version stop the affected operation. |
| State | Existing caller claim v1 and held claim v2. A v1 approval id alone cannot authorize recovery. Preserve v2 proposal source, hold expiry and the continuation marker during upgrades and rollback. |

Revision 1.8 adds the web logout endpoint to Field Notes. Its private contract digest changes even though every tool policy is identical. Compare [the prior trial](evidence/python-pre-web.json) and [the registration comparison](evidence/web-registration.json) before regenerating. Generate from your own approved snapshot. Never copy the starter's digest into a deployed client.

Compare the [Python surface](python-api.json), [wire cases](interop.json) and [current mixed-runtime results](python-interop.json) when changing this profile. The [0.9.0 run](evidence/python.json) retains its original package and contract digest. After building the supplied Node example with `npm test`, an optional interop check from the kit root needs local Node 22.24 or 24 as well as the installed Python environment.

```sh
"$PY" -IB checks/sdk-python-cross.py field-notes --check
```

Upgrade the Python reader first. The 0.10 reader recognizes the exact earlier receipt schema and its record pattern. It preserves the reviewed descriptor and original contract digest, while applying the 40-character app limit to values. An unrecognized pattern or a changed receipt shape remains unsupported. An older reader can refuse the new contract. Regenerate clients, compare the new application descriptor, review the gateway listing, then switch the approved digest together with the deployment. Do not rewrite an in-flight operation or accept either descriptor interchangeably. Reconcile held operations against their original reviewed contract.

This check starts isolated local processes with synthetic data, stops two at controlled boundaries in each language order, and compares their durable records. See [verification](verification.md) for the limits and the separate test through Accounts and the gateway.
