# @admetos/contracts

**0.10.0-rc.1 preview.** Shared runtime schemas and TypeScript types for Admetos products and platform services. Pair with the same release of `@admetos/sdk` and `@admetos/conformance`. The local developer kit includes all three ESM packages, example code and portable schema files.

[Signed delivery setup](../../docs/sdk/v1/registration.md) uses `WebhookRequest`, `WebhookBinding`, `WebhookPreparation` and `WebhookStatus`. The preparation includes the one-time private key. Keep only the public binding in setup receipts. Installation references carry the exact Accounts id and generation.

The `@admetos/contracts/meter` entry point validates [product metering](../../docs/sdk/v1/meter.md). Parse the request and reply, compare `meterBinding` and check `meterMatches`. For a refusal, compare the same binding and check `meterRefusalMatches` against the submitted action and HTTP status. An unrecognized or missing answer cannot authorize a new submission.

The `@admetos/contracts/writer-transfer` entry point validates the [private transfer](../../docs/sdk/v1/transfer.md) plan, stop, frames and observations. A host must check the local file and read the authoritative decision to activate it. Keep these messages out of product and model traffic.

## Parse at the boundary

```ts
import { AppManifest, CellLayout, RecordReceipt } from "@admetos/contracts";

export const oneGroup = CellLayout.parse({
  geometryVersion: 1, revision: 1, depth: 0, splits: [],
});

export const readManifest = (input: unknown) => AppManifest.parse(input);
export const readReceipt = (input: unknown) => RecordReceipt.parse(input);
```

Schema validation checks shape and selected semantic rules. Validate provenance, audience, current grant and product permission separately. Check an authenticated record receipt against the original caller expectation through `compareReceipt` in `@admetos/sdk/records`. Parsing alone cannot establish the result of an action.

## What changed

- The existing token, scope, manifest, event, actor, object, policy and delivery contracts remain shared across services. `toolAction` and `argumentsHash` derive the same action for the gateway and product.
- `filtersForEventType(type)` returns the six subscription filter strings matching a v1 event type. Scope lookups to one workspace, retain every subscriber at each key and check audience and current grants. On `null` use the forward matcher for older stored types. Validate new events with `EventEnvelope`.
- `@admetos/contracts/mcp-wire` exports shared wire constants independently of the runtime schemas. Use `@admetos/sdk/mcp` for the optional per-request profile.
- `RecordProjection`, `RecordView` and `recordViewOf` check the opt-in [complete view](../../docs/sdk/v1/shared.md) including its event binding. `GRAPH_LIMITS` and `compareGraphNames` keep the Graph reader and gateway consistent.
- `CatalogSelection` and `CatalogObservation` describe an optional MCP metadata exchange. `catalogPageDigest` binds selected tool descriptors seen together by the gateway. A comparison cannot replace live product checks.
- `CellLayout` and `LayoutEntry` describe an immutable revision and a reviewed journal entry. `@admetos/contracts/placement` exposes small dependency-free primitives for routing. Applications can use `geometry` from `@admetos/sdk/geometry` directly.
- `WorkloadWindow` and `WorkloadReport` describe one complete, ordered capacity review. `FleetWindow` binds a fleet budget and full replacement inventory. `OwnerBinding` and `OwnerSplit` describe a physical record writer and its transition to two children.
- `AppContract` holds the unfiltered build declaration used by `@admetos/conformance/review`. Keep it private. Serve only the manifest for discovery.
- `InstallationSnapshot`, `PrincipalQuery`, `PrincipalDecision`, `PrincipalBatch` and `PrincipalBatchResult` are private exchanges between authenticated product services. `GrantRevision` records the relevant access state at commit. `OperationKey` and `RecordReceipt` bind a specific local change.

Read the [application protocol](../../docs/sdk/v1/protocol.md) and [compatibility policy](../../docs/sdk/v1/versions.md) or their copies in `architecture/` in the kit. The source workspace holds JSON Schema 2020-12 files under `schemas/`. The portable `interop.json` examples separate structural validity from runtime acceptance, canonical JSON and placement.
