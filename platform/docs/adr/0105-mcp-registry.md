# 0105 A deployment registry for many applications

Branch decision, 27 December 2026. Updates [0097](0097-mcp-definitions.md). See [onboarding](../specs/mcp-product-guide.md#6-mount-approve-and-verify).

The product owns its service and declares tools. The platform operator owns the network path. A workspace decides which reviewed product to install. A declaration alone must never activate a route. In the first implementation the deployment repeated product ids and URLs in a JSON variable and a bundled review. These copies could drift and a long list did not fit in one variable.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D136 | Keep portable metadata proposals independent of transport. Require the operator’s version 2 registry entry to select `service`, `public` or `disabled`. | No product or tool argument can opt into egress. Version 1 lacks that choice. It is incompatible with the new runtime. |
| D137 | With `MCP_ROUTES = "reviewed"`, compile the active index from the packaged registry at startup. An inline route array can select a subset of these exact targets. | Avoid duplicating the service table in an environment variable. Runtime route settings cannot change transport, revive disabled entries or change URLs. Changes to the packaged registry require a reviewed build. |
| D138 | Derive private binding names from the app slug and require an actual service. Check the exact Worker identity against its configuration at preflight. Fail closed on extra fields, duplicate active URLs, mismatched transports, invalid endpoints or missing services. | The runtime holds a binding object and cannot independently establish its deployment name. Check the rendered configuration and actual service ownership. Public egress still requires network enforcement. |
| D139 | Add `--stage-mcp` for one new application, with an explicit transport and an independently supplied complete listing. Preserve existing rows. Refuse replacements and destination reuse. Emit a separate candidate and report. | A staging operation cannot silently change an existing release or add provider-input exceptions. Apply the normal change review to upgrades and reactivation. |
| D140 | Run deployment checks against the source registry, an isolated render, a temporary subset and the real dry-run bundles. Test the largest supported route count independently. | A parser bound is separate from hosting limits. Verify upload size, startup time, memory, subrequests, bindings, outbound capacity and durable storage for the intended mix of products. |

## Invariant

Let `P` contain the active registry entries projected to `(app, URL, transport, binding)`. The default index is `P`. Every supplied subset `S` must satisfy `S ⊆ P`, with one row per app and destination. Service names are `MCP_PRODUCT_` plus the uppercase slug with hyphens replaced by underscores. App slugs only use lowercase letters, digits and hyphens, so this transformation is injective. Public entries cannot have service bindings. Neither mode infers a route from a manifest or redirects to another URL.

Activation alone does not prove membership, grant a scope or issue a token. Keep the application, its complete wire definitions and the network decision together in release review. Route table creation takes linear work in registry and configuration size. Exact lookups use maps. Startup validates even infrequently used entries.

## Migration and incident handling

1. Reconcile every existing version 1 route with the reviewed id, URL, tool hashes and current service target. Add an explicit transport to each entry. Keep inactive records `disabled`. Validate against the [new schema](../../schemas/mcp-definitions.schema.json). Do not infer public approval from an absent binding.
2. Stage the new bundle, registry, Worker bindings and control setting as one version. Test [preflight](../runbooks/mcp.md#local-gates-and-rendered-configuration) and exercise every enabled route in an isolated environment. An old bundle cannot consume the new selector.
3. To suspend an active service temporarily, omit its row from an explicit subset and remove its gateway service binding. Use the suspension argument in preflight. Recheck discovery, direct dispatch and held calls. Revoke credentials separately and reconcile any submissions in flight.
4. Restore a previously compatible tuple of bundle, registry, selector and bindings. Do not combine one release’s code with another release’s egress decision.

[Runtime tests](../../apps/mcp/test/routes.test.ts) cover the 2,048-route ceiling, substitutions in both directions and disabled records. [Preflight tests](../../integrations/mcp/test/preflight_test.py) repeat the checks independently in Python. [Staging tests](../../packages/conformance/test/mcp-stage.test.ts) verify preservation, input review, permissions and exclusive output.
