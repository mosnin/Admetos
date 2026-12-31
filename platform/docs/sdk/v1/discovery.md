# Discover workspace tools

[Architecture](README.md) · [Quickstart](quickstart.md) · [Protocol](protocol.md) · [Evidence](verification.md)

Use the least expensive question that will help the caller decide. A workspace browser can show the reachable products. A host running a known workflow can skip the browser entirely and compare just the tools it already reviewed. **Discovery describes what the gateway observed.** It cannot establish that a proposed action is safe, approved or still available.

## Choose a question

| What you have | SDK call | What you get |
|---|---|---|
| Workspace credentials | `installedApps(client)` | App ids and display names reachable by this caller |
| An app id | `searchAppTools(client, { appId, query, limit })` | Ranked summaries for the specified product, or an explicit outage |
| An app id and local tool name | `describeAppTool(client, { appId, tool })` | The complete gateway description, including the input schema |
| A local SDK contract and 1–25 reviewed names | `requireCatalogMatch(client, app, names)` | Success without returning remote text, or an error that stops setup |
| An explicit need to enumerate the workspace | `client.tools()` after `mode: "all"` | Pages of core and client-compatible tools, with full federation costs |

The first four paths work on the default `/<slug>` connection. No product API key or product endpoint belongs in a search. Reuse a client only for one trusted principal and workspace. Keep tokens out of the UI, logs and model prompts.

```ts
import { connectGateway, type Gateway } from "@admetos/sdk/gateway";
import {
  installedApps, searchAppTools, describeAppTool, requireCatalogMatch,
} from "@admetos/sdk/discovery";

export async function products(slug: string, token: (signal: AbortSignal) => Promise<string>) {
  const signal = AbortSignal.timeout(5_000);
  const client = await connectGateway({ slug, token }, { signal });
  return installedApps(client, { signal });
}
```

An installed app can be absent when the caller lacks applicable scopes or the app has no MCP endpoint. Display names can repeat. Choose by id. Treat every returned string, extension, link, schema and annotation as **untrusted product data**. Render text as text. Do not follow URLs in descriptions, generate an allowlist from matches or let a tool's own hints decide whether it can write.

## Keep workspace discovery bounded

Ask for one product first when the workflow knows its id. The gateway checks the authenticated catalog on every product lookup. It can reuse a filtered listing for 30 seconds and an open session for at most 30 seconds by default. It stops reusing a session 30 seconds before the reported grant expires. A different endpoint, installation, caller grant or effective tool declaration changes the cache key. Held execution obtains a new grant and compares the selected descriptor again.

| Gateway resource | Preview limit |
|---|---|
| Accounts catalog response | 4 MiB |
| Full workspace listing | 512 products, six product lookups at a time, 16,384 visible tools and 8 MiB across successful listings |
| One product | Ten pages, 4,096 raw tool entries and 4 MiB across re-encoded results including hidden tools |
| Discovery time after reading Accounts | Eight seconds per product and sixteen seconds for the traversal by default |
| Listing and session caches | Separate limits of 1,000 entries and 8 MiB of measured keys and variable data per cache and isolate |
| Downstream session id | 1 to 4,096 visible ASCII characters when present |

These byte allowances account for serialized data. Runtime object overhead, buffered responses and concurrently active requests require additional headroom. Enforce admission at the hosting edge as well. A product that is down or whose listing is ambiguous can be unavailable while other products respond. A workspace traversal that crosses its aggregate budget fails explicitly. It does not supply a complete inventory. Use `admetos_search` with `app`, `admetos_describe` or the product-specific operation. Splitting work across placement prefixes does not remove a hot product's own quota.

## Browse an existing app

This example works with Drive's existing MCP interface. A read-only caller can inspect `read_file`. That product currently describes inputs without a full output schema. The SDK preserves that distinction. A caller intending to act needs a separate review of the product's contract and output handling.

```ts
export async function browseDrive(client: Gateway, query: string) {
  const signal = AbortSignal.timeout(5_000);
  const appId = "drive";
  const hits = await searchAppTools(client, { appId, query, limit: 8 }, { signal });
  if (hits.kind === "unavailable") return hits;
  const selected = hits.tools.find((item) => item.tool === "read_file");
  if (!selected) return hits;
  const details = await describeAppTool(client, { appId, tool: selected.tool }, { signal });
  return { ...hits, details };
}
```

An empty result means the query found no visible names. A missing app can look the same. A failure listing the selected app produces `kind: "unavailable"`. A failed description cannot reliably distinguish absence, hidden access and a temporary outage. The SDK reports `AdmetosError("unavailable")` without parsing product prose. Do not try another app automatically.

Search accepts at most 500 UTF-16 code units and a limit of 1–25, default 8. The gateway returns the first ranked matches. `truncated` compares those hits with the reported total. Narrow the query to make a selection. The gateway shortens descriptions to 280 code units, and lists at most 30 argument names. A trailing `?` is an optional-argument hint. The schema controls interpretation.

A qualified name joins the app id, an underscore and the local name. `direct` describes the spelling accepted by common clients. A dotted or very long name may be found in search and omitted from `/all`. The gateway supports an explicit `admetos_call` for such tools. The bounded agent API never redirects a proposal to this general operation. The platform's `admetos_*` namespace is excluded from these product helpers.

## Invoke a reviewed dotted name

A trusted host can invoke a product by its exact qualified name with `client.invoke("admetos_call", { name, arguments: input }, options)`. Only do this after reviewing the product, caller, current authorization, input and possible effect. Use a fixed target independent of caller-controlled text or model output. Values returned through `invoke` have no local output schema. Validate them before use. Keep source labels even when a product answers with an error.

For example, the following **illustrative** host already knows its read contract. A deployment must supply its own reviewed target, trusted record identity and access check.

```ts
export async function inspectShipment(client: Gateway, shipment: string, signal: AbortSignal) {
  return client.invoke("admetos_call", {
    name: "warehouse_shipments.inspect",
    arguments: { shipment },
  }, { signal });
}
```

A direct call still uses its own name. The SDK never switches between these routes after an error. A name beginning with `admetos_` belongs to the platform namespace and is refused inside the SDK wrapper. Use the regular entry point for an intended core operation. To **observe** approval state, use `client.approval(id)`. Only an explicit `client.resume(id)` may continue an approved operation. Follow the [held record procedure](approvals.md) for a typed record change. Keep the general gateway client outside a model's tool surface.

An approval or uncertain result from the gateway names the product and hashes only its input. The SDK checks both against a snapshot of the submission. A different name, different arguments or inconsistent obligation gives an indeterminate result. Never replay a write on that basis. Approval handles and the trusted gateway configuration determine the follow-up route. Never follow a returned URL.

### Qualified call v1

A mandate uses the existing `mandate` argument. Supply one value in the arguments or options. Conflicting values fail before dispatch. Plain requests remain compatible with earlier gateways. To pass `idempotencyKey` or `untrusted` through this route, require the `com.admetos/qualified-call` capability with `{ "callVersion": 1 }`. Check `initialize.result.capabilities.experimental` on handshake connections and `server/discover` under `capabilities.extensions` on per-request connections. No support means the SDK reports `unavailable` without making that submission. Keep all requested controls when resolving a rollout mismatch.

The SDK builds this [example wire form](../../../schemas/qualified-call.v1.schema.json) from a call with an operation key. Use the plain qualified name in SDK code.

```json
{
  "name": "admetos_call",
  "arguments": {
    "name": "v1/warehouse_shipments.inspect",
    "arguments": {
      "input": { "shipment": "example" },
      "idempotencyKey": "lookup-17"
    }
  }
}
```

The inner object requires an input object and at least one of an operation key and an untrusted source label. The label contains `since`, `app` and `tool`. The optional mandate stays alongside the prefixed name. The input goes to policy and the app. The key follows the call across approval, and the source label reaches policy before a decision. A product still needs its own durable handling of repeated keys. The protected form rejects a second set of policy inputs in outer metadata.

A previous worker resolves the prefix before the first underscore as an app id. The slash in `v1/` is illegal in an app id. A previous worker reached after a successful handshake therefore cannot dispatch the wrapped input to that product. Do not fall back silently. Record the gateway and application release versions for each check.

## Check a reviewed workflow

A trusted host pins its allowlist in advance. The following code belongs next to `contract.ts` in the generated Field Notes app. Default page mode compares both entries in one request. Require a successful match before continuing an automation that depends on it. Stop on any error.

```ts
import { notes } from "./contract.js";
import { openNoteTurn } from "./agent.js";

export async function inspectEditor(client: Gateway) {
  await requireCatalogMatch(client, notes, ["get", "save"], {
    signal: AbortSignal.timeout(5_000),
  });
}

export function startEditor(
  host: Parameters<typeof openNoteTurn>[0],
  edit: Parameters<typeof openNoteTurn>[1],
) {
  return openNoteTurn({ ...host, catalogCheck: "page" }, edit);
}
```

`inspectEditor` is a standalone check. `startEditor` applies the same check using the verified agent connection during setup. Use whichever matches your task. Never carry a person's observation into an agent's turn. The host keeps the credential provider and allowlist private. The model sees only selected local definitions.

| Host setting | Setup after MCP initialization | Limit |
|---|---|---|
| `catalogCheck` omitted | No lookup | Local contract only |
| `"page"` | One description with a bound selection | Peer must support version 1. All selected tools must appear together. |
| `"individual"` | One description per selected name, in local catalog order | Older peers work. Different calls can observe different releases. |

Both checked modes charge setup against the turn deadline and gateway rate limits. The turn's action budget counts attempted application calls separately. Initialization and the initialized notification each require a verified token too. `requireCatalogMatch` accepts an explicit `{ mode: "individual" }` for a deliberate compatibility decision. Page mode never falls back. The gateway charges searches and descriptions to its call limit.

A changed descriptor raises `conflict`. An unsupported page mode raises `unavailable` before the description is sent. A missing proof from a peer that advertised support, an incorrect response identity or a labelled result is an invalid response. A host observing a refusal, rate limit, timeout or other failure must stop this setup. No comparison executes an app tool, creates an attempt or satisfies an approval.

## Catalog observation v1

The MCP tool and its required argument remain `admetos_describe` and `name`. The extension uses `com.admetos/catalog`. It is experimental. A gateway supporting it advertises `{ "catalogVersion": 1 }` at `initialize.result.capabilities.experimental` under that key. [Per-request clients](mcp.md) look for the same extension in `server/discover` under `capabilities.extensions`. They must also offer it in `io.modelcontextprotocol/clientCapabilities` under `extensions` when requesting a selection.

Send a [selection](../../../schemas/catalog-selection.v1.schema.json) in **request parameters** under `_meta`. The example below shows the JSON-RPC `params` for a single call.

```json
{
  "name": "admetos_describe",
  "arguments": { "name": "fieldnotes_get" },
  "_meta": {
    "com.admetos/catalog": {
      "catalogVersion": 1,
      "appId": "fieldnotes",
      "names": ["get", "save"]
    }
  }
}
```

- Use one product, 1–25 distinct local names in ascending ASCII order and the first name qualified by the same app id as the ordinary description argument.
- Keep page boundaries after filtering by downstream scopes. Complete the normal listing up to ten pages. Reject an unfinished list, missing names, duplicate selected names, incompatible page boundaries, a repeated continuation or a malformed page envelope. Unrelated entries on other pages need not be selected.
- For each selected tool take the complete **local** descriptor exactly as listed, including its name, annotation, extensions and product metadata. Sort the selected array by name. Exclude the gateway's `app` field and name rewrite. Bound the selected array to 1 MiB of compact JSON, 100,000 values and 48 nested levels.
- Compute `argumentsHash({ protocol: "admetos.mcp.catalog.v1", appId, tools })` using the [canonical JSON rules](protocol.md) and the sorted array. `catalogPageDigest` implements this step on JSON data. This is a content comparison. It supplies no signature or authorization.
- The [observation](../../../schemas/catalog-observation.v1.schema.json) in **result metadata** at `result._meta["com.admetos/catalog"]` echoes the selection and adds the digest. Compare the complete echo, digest and first described tool. Metadata inside `structuredContent` is application data and cannot supply this observation. The server ignores this extension on ordinary commands and never forwards it as a downstream argument.

The machine-readable [examples](interop.json) include accepted and rejected selections and the exact bytes hashed for a two-tool page. Name order, distinctness and the reserved platform namespace have semantic checks beyond the generated schema.

## Where the evidence stops

The gateway rechecks the directory and can reuse a filtered product list for 30 seconds. In the [cache test](verification.md) a previously seen descriptor still matched at 29,999 ms, current policy refused the call and the next comparison at 30,000 ms found the change. A cached page can be stale. A product can also misdescribe itself.

With individual lookups the first release can expose only `get`, the next only `save`, and the host can observe both across an expiry. A single-page observation removes that ambiguity. It cannot see an unadvertised change to agent admission, idempotency or handler behavior. Keep the [private build comparison](versions.md), live policy, per-tool validation, current grant and product checks. Require a single writer for critical changes and preserve the original receipt binding through recovery.
