# 0086 Read-only evidence after an uncertain write

Branch decision, 27 December 2026. Extends [0081](0081-mcp-execution.md) and [0085](0085-mcp-expiry.md).

Two failures can leave the same gateway record. A product may have lost a provider response before recording completion. The product may instead have acknowledged the write and lost its reply on the way back to the gateway. Repeating either call could repeat an effect. A caller can now compare the product record with the gateway record before deciding what to escalate.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D53 | Offer an explicit product check through `admetos_describe`. | A normal schema lookup and a gateway-only status check keep their existing cost. Comparing records costs a fresh token exchange and one product read on supported routes. |
| D54 | Bind a separate status grant to one actor, destination, tool, effect and parameter digest. | It has no execution purpose, accepted receipt or business data. Older products and incomplete registrations supply no evidence. |
| D55 | Derive an opaque reference for status and bind it to verified identity a second time when selecting a row. | No raw operation key or arguments travel to the product on a status read. All writers must use the same storage identity revision. |
| D56 | Compare actual input digests within the gateway and publish only finite outcomes. | Different inputs require investigation. Agreement between stores still leaves provider delivery and later changes open. |
| D57 | Keep the two records independent and leave unresolved work for an owner. | There is no globally consistent snapshot. A delayed answer can change a later observation. A status request can never write, release a reservation or authorize resubmission. |

## Request sequence

1. Keep the original workspace, verified principal, product, tool and intent key. Use `admetos_describe` with `checkProduct: true` or `createGatewayClient(...).inspectOperation`. Check that the current schema supports the option first. A normal description works without either option.
2. The gateway obtains the live Accounts catalog and looks for the exact advertised tool under current authority. Only enterprise mutations with a valid original key enter the recovery path. Loss of visibility ends the lookup.
3. Read the gateway's `OPERATIONS` object by the [shared identity](0081-mcp-execution.md#operation-identity-and-transition-rules). An unavailable store prevents the comparison. A well-formed absent record is an observation with limited meaning.
4. Accounts issues one [status permit](../../schemas/mcp-permit.schema.json) on a stateless app with explicit access. The private RPC is `org.admetos/commands/status` with `{name, reference, _meta}`. The permit covers the complete method and parameters, destination, authority, tool and effect. Its lifetime is at most 60 seconds and bounded by the caller and [access deadline](0085-mcp-expiry.md). It cannot be grouped, used to list tools, call tools, attach a receipt or use REST.
5. The product verifies the signature, direction, exact parameters, subject, scopes, declaration and expiry. It derives its own row key from its verified workspace, actor, app, tool and reference. The SDK calls the product's `authorize` hook with `purpose: "status"`. The built-in adapters check the authenticated identity and scoped declaration. An observation grants no access to the resource, provider connection or result.
6. Read one command by principal-scoped identity on the primary store. Return the [strict private response](../../schemas/mcp-command-evidence.schema.json). The gateway validates it, compares operation and input digests, and sends only the [public report](../../schemas/mcp-operation-report.schema.json). A timeout, malformed response, wrong operation or unsupported server supplies no usable product evidence. The new method never delegates to a domain handler.
7. The SDK validates state consistency and supplies local guidance. No observation is cached, accepted as permission or used for an automatic retry. The optional lookup is subject to the same authenticated request controls as a description. A business read to reconcile the result requires its own permission and policy decision.

## Interpretation

Use `operation.state` for the gateway and `operation.productState` for the product. `retrySafe` is always false. Presence of a different input digest takes precedence over apparent success.

| `assessment` | Observations | Next step |
| --- | --- | --- |
| `no_record` | Both absent | Check actor, tool, key, retention, approval and provider history. |
| `one_record` | One absent | Check time ordering, restores and retention before drawing conclusions. |
| `unresolved` | Both submitted, matching input | Ask the owner to check the business record and any provider receipt. |
| `product_acknowledged` | Gateway submitted, product complete, matching input | A lost reply is possible. Inspect the resulting business state without resubmitting. |
| `gateway_acknowledged` | Gateway complete, product submitted, matching input | The product completion write may be missing. Confirm through the owner. |
| `acknowledged` | Both complete, matching input | Inspect any later changes, async provider status or outstanding delivery. |
| `conflict` | Same operation, different input | Freeze related work and escalate. Check for a restore or a disagreement between services. |
| `unavailable` | Product evidence absent from the comparison | Treat as unknown. Recheck authorization and product health through normal channels. |

## Deployment constraints

The initial release uses `admetos.operation/v2` at both stores. The pre-release single-hash layout is incompatible. Do not mix writers using different derivations or restore a stale store to regain a key. A site running an earlier development build must stop writes, reconcile every pending intent and preserve its existing duplicate barriers before switching. The base revision for this change had neither registry. Future changes to the formula need a coordinated migration.

This comparison is an authenticated report from a participating service. An unreliable product, incorrect domain implementation, asynchronous queue, third-party provider or database restore can still misrepresent the real business effect. Use an independent product receipt or a verified resource check before marking an incident settled. For raw data and digest retention see [0081](0081-mcp-execution.md#retention-and-incident-limits).

[Tests and the two-store model](../testing/mcp-evidence.md#independent-recovery-check) cover the decision table, service-side status verification, an interrupted write, a lost product acknowledgement and a real D1 and Durable Object comparison on local Workers.
