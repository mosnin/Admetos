# Which application owns a capability?

A workspace address can discover tools from several services. The user, installation, connection and domain permissions still decide which tools and records are reachable. This is the ownership map for teams adding capabilities. It gives no app authorization to serve traffic.

## In this repository

The [generated inventory](mcp-products.md) lists every declaration for the eight product Workers. [The HTTP test](../../e2e/test/mcp-products.test.ts) uses the production routing table, actual product code, locally issued tokens, controlled data stores and simulated providers. Use the [release procedure](../runbooks/mcp.md) to establish the state of a particular environment.

| Worker | Operation boundary | Owner acceptance check |
| --- | --- | --- |
| Billing | Workspace totals | Owner or admin and `billing:summary`. No payment credentials. |
| Candor | Evidence and reviews | Apply record and attachment permission on every action. |
| Cards | Authorized spending and credentials | Confirm the grant, limits, effects and client acceptance of secrets. |
| Collab | Shared room discussions and personal thread notifications | Re-evaluate room membership, file access and notification recipient. |
| Connections | Linked tools from reviewed providers | Require a live link, tool grant, bounded schema and destination. |
| Drive | Workspace files | Recheck file ACL and sharing each time, including after a warm list. |
| Messaging | Communications | Distinguish a view, inbox consumption, a response and an external send. Enforce consent. |
| Research | Research and web operations | Treat spend as an effect with a maximum charge and approval path. |
| Accounts | Identity, consent, product authorization, user controls | Test enrollment, revocation, installation review and tenant isolation. Administration stays in Accounts. |
| Events | Workspace graph for object, relationship, brief and fitness tools | Require the graph grant and membership. Check data minimization separately from product scopes. |
| Web | Dashboard and resident clients | Use a user's own connection and scope. Keep gateway service credentials off the browser. |
| Edge | Routing and host boundary | Preserve resource paths and metadata discovery. Never forward arbitrary credentials between origins. |
| MCP | Common dispatcher | Verify the workspace, cap discovery, require the policy receipt and record mutation status. No generic service proxy. |

## Separately maintained services

The [product map](../product-map.md) describes ownership and consolidation. The [site catalog](../../../content/products.json) describes the user-facing offerings. A brand may be a client, a workflow inside another app or a separate backend. Use the exact app id in the reviewed manifest. Confirm this mapping with the maintainer for the target revision. Keep external services out of the default deployment until their owners can pass the [same release review](mcp-product-guide.md).

| Application | First integration question for the owner |
| --- | --- |
| Operate | Which workspace, project and task permissions authorize each read, assignment or state transition? |
| Company OS | Which committed version and department may this principal see? Separate draft, revision and commit. |
| Stored | Who owns the memory, what are its visibility and provenance, and when can it be saved or forgotten? Preserve dotted local names. |
| Poggle | Which operations are its own coding context, and which belong to Stored or Pipes? Avoid duplicating underlying writes. |
| Pipes | Which approved workflow revision may run? Bind per-step capability, envelope and cancellation. |
| Govern | Separate any user-facing registry tools from the privileged decision and approval services. An MCP call cannot authorize itself. |
| Podium | Whose thread, recording or meeting may be read? Require separate authorization and consent for outbound contact. |
| Scalar | Bind contact and opportunity operations to the current record, team, recipient, campaign and spend limit. |
| TellMe | Limit response visibility and distinguish viewing a form from triggering an action on a submission. |
| Glove | Identify one deployed revision. A different communications catalog needs a new worksheet and a fresh effect review. |
| Symbolic | Preserve existing dotted tool identities. Keep deployment, execution, environment access and credentials under explicit control. |
| Orbit | Separate open catalog information from a private workspace. Treat paid runs and publication as separate effects. |
| Everest | Export the exact generated manifest for the target origin. Sign-in and event capabilities do not expose a product tool surface. |
| Cadre | A client invoking the gateway needs an actor grant. A server offering teammate controls needs a separate reviewed product contract. |
| Swarms and Burst | For runtime features integrated into Cadre, bind compute, time, spend, inheritance and cancellation to an explicit mandate. Require an independent owner if exposed separately. |
| Marketer and Callix | Keep draft review, publication, attribution and billing distinct. Verify destination ownership and outbound consent. |
| Chippi | Resolve whether the requested operation belongs to Everest or Scalar. Require a designated service before adding a separate namespace. |
| Clusters | Identify the owner for catalog lookup, installation and publication. Installing a package must never be a side effect of discovery. |
| GunkHub, Overkill Setup and Onboarding OS | Follow Symbolic's ownership plan. Bundled setup steps do not acquire deployment or installation rights. |
| Company Human | Follow the Accounts, Operate, Scalar and Marketer ownership split. Never duplicate identity or billing authority. |

## Inspect, rehearse, enable

1. Collect one reviewed manifest per app and one revision per id. Keep files under owner control. Use `--plan-mcp` for existing tools, including those with initialize-era endpoints. The owner supplies explicit access and the product code proves it.
2. In `platform` run `pnpm mcp:rehearse` to exercise built-in discovery. To include independent candidate manifests, put each in its own `<app>.app.json` file in a trusted local directory. Use an absolute path.

```sh
MCP_MANIFEST_DIR=/absolute/path/to/manifests pnpm mcp:rehearse
```

The [rehearsal](../../e2e/test/mcp-rehearsal.test.ts) renders built-in listings from local adapters. For additional manifests it uses the declared names, effects and access with synthetic input schemas. All endpoints, principals, DNS answers and exchanges are simulated locally. Run the member, admin, owner and agent cases separately. Each receives its whole declared scope ceiling in the simulation. The gateway traverses every native page and every per-app search page. Results include counts of distinct product tools, client aliases and missing access fields. Core tools are checked separately. A legacy declaration without access describes an upper bound before product-side enforcement. A missing agent ceiling contributes no tools for an agent. Inspect both actor results. This command cannot prove schema safety, product authorization, runtime readiness or the absence of service errors.

Each caller row contains a `directory` summary. `compatibleApps` and `compatibleTools` retain only current protocol entries with explicit access on the complete visible declaration. The other name counts include the compatibility exercise. `bytes` covers synthetic full and projected directory pages, excluding the organization envelope. The rehearsal validates cursor positions in the [same decoder](../../apps/mcp/src/issuer-directory.ts). Format compatibility alone cannot establish working product authentication or active registration.

Inputs are bounded to 128 regular manifest files, 4 MiB each, 16 MiB combined and 10,000 declarations including built-ins. Split larger catalogs by product set. No URL supplied by a manifest is contacted or made routable.

When the proposed product has a signed, ticketed read, run it alongside installed handlers with the [mixed workspace gate](../testing/mcp-workspace.md). It checks the actual query and result, live listing, member key review, policy decisions, ticket debits, withdrawal and revocation in a disposable workspace.

3. Complete the [product guide](mcp-product-guide.md), capture the declaration and listing diff, verify actual signatures, tenant and record checks and recover a simulated interrupted write. Run the [release checks](../testing/mcp.md) and require human owner review of scopes, effects and destinations.
4. Verify that an unreviewed app is unreachable. Add the exact operator-owned route, review the install in Accounts, configure a narrow connection and start with a controlled read. Test revocation before allowing writes. Pause by withdrawing its route, preserving receipts and reconciling pending actions.

## Rehearse the size of a catalog

From the platform workspace on an idle machine with development dependencies installed, run the standard signed scenarios or supply the two counts per proposed product. For example, a 150-tool service with two dotted names and a 12-tool service with none can be exercised together.

```sh
pnpm mcp:verify:capacity
MCP_CATALOG_SHAPE='[[150,2],[12,0]]' pnpm mcp:verify:capacity
```

Use only numbers. The array allows 1–64 products, 1–500 tools per product and 10,000 tools total. The second count must be an integer from zero through that product's size. The environment value must fit 2,048 characters. Product names, code, scopes, URLs, credentials and tenant data stay out of the input. The fixture adds generated agent reads to a local workspace with the eight integrated products and a synthetic provider. It uses real local signatures and a small schema. It exercises both private encodings with approved static listings and live provider discovery.

Compare `MCP_SIGNED_CAPACITY` lines for identical dimensions. Check `cold.checked` against the population, `warm.pages` for extra listing work, `windows` for host budgeting and `menuBytes` for native menu cost. A false `fullMenu` means only the first two pages were exercised. For tooling beyond the host menu use ranked search and exact preparation. Investigate any unavailable product or deadline failure before increasing load. Retain the owner-specific permission, execution, output and revocation tests and rehearse cold deployment separately. [Recorded cases](../testing/mcp-evidence.md#signed-catalog-capacity) define the measurements.
