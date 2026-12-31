# Rehearse independent products in one workspace

Use this gate after validating a [local read](../specs/mcp-local.md) and its [ticket store](../specs/mcp-product-guide.md#single-use-reads). It checks the first private read from each proposed service beside the eight installed product handlers. Everything uses disposable identities, fixture databases and local service dispatch. An operator still owns installation, deployment, consent and revocation.

## Run the public fixtures

From `platform` on the supported Node toolchain, run

```sh
pnpm mcp:verify:workspace
```

The [tests](../../e2e/test/mcp-adapters.test.ts) add one through twelve services. Each test starts from empty stores. Ordinary tests keep the two endpoint sizes, delayed listings and invalid proposals. The full sweep emits one `MCP_WORKSPACE` summary per size. Only keep those lines for comparison. The ordinary local logs also contain disposable request and receipt identifiers.

The [manifest rehearsal](../specs/mcp-ecosystem.md#inspect-rehearse-enable) checks naming and visibility across larger, potentially older catalogs. A manifest alone cannot pass this gate. Each added service has to perform a signed read, enforce its local access check and honor withdrawal.

## Plug in product test code

Use reviewed code inside a disposable, isolated test environment. The helper executes the imported factories with the runner's permissions. It is unsuitable for untrusted code. Give each factory its own synthetic tenant, fixture subject mapping, nonempty test result and local cursor state. Disable external network and omit production credentials. Reuse the factory that passed [parallel redemption tests](../../e2e/test/mcp-ticket-fixture.ts).

```ts
// In e2e/test with a reviewed local factory.
import { expect, it } from "vitest";
import { exerciseMcpWorkspace } from "./mcp-workspace-fixture.js";
import { notesFixture } from "./notes-fixture.js";

it("shares a workspace with installed products", async () => {
  const report = await exerciseMcpWorkspace([notesFixture]);
  expect(report).toMatchObject({
    products: 9, added: 1, decisions: 11, delivered: 10,
    withdrawn: 1, stopped: 1, revoked: 1, live: false, approved: false,
  });
}, 90_000);
```

The example import stands for your factory. See the [executable factory](../../e2e/test/mcp-adapters.test.ts) for a complete small example. A `TicketFactory` takes the test issuer, local JWKS verifier, selected organization, member, client and membership version in the first argument. The second is its own SQLite redemption store. Return the following.

| Field | Test contract |
| --- | --- |
| `catalog` and `fetch` | Service from the SDK with one current, scoped, person-only, untrusted `fixed-single-use` read. Signatures and selection commitments must verify at the service. |
| `arguments` and `expected` | Exact input object and projected output on the visible fixture. Do not include tokens, grant references or other private data. |
| `queries()` | Number of entries into the record query, including an attempt withheld before return. Exclude configuration, lookups and listing. |
| `withdrawDuringNextRead()` | Disable the specific local grant inside the next record query. Leave it disabled. The service must withhold that record even after redemption. |
| `dispose()` | Optional teardown. The helper closes its own issuers and ledgers even after a rejected proposal. |

Use a new app ID and service URL for every entry. A second revision of the same product needs a separate run. The Govern fixture shares its existing issuer registration and never supplies the policy service. No product can choose a private route by presenting a public URL. The [test world](../../e2e/test/mcp-products-world.ts) stages declarations, reviews static definitions, installs first-party fixtures and refuses DNS fallback.

## What each identity proves

| Identity | Visible sample | Required exclusions |
| --- | --- | --- |
| Scoped owner key | Billing wallet summary and Research catalog search | Agent messaging and all added reads |
| Agent | Cards, Messaging and the Linear issues read in Connections | Owner billing and all added reads |
| Member with exact inputs and one ticket per tool | Drive, Candor, Collab and the added reads | Agent messaging, billing and Drive folder creation |

The exclusions apply to these specific credentials. They are independent choices, including subject type, exact names, grant limits and scopes. The rehearsal never asks for a universal subject. It checks the native listing separately from canonical names, including aliases for dotted names.

The [runner](../../e2e/test/mcp-workspace-fixture.ts) alternates two gateway instances. One enables credential-scoped metadata reuse. The other disables it. Before each member group it checks live names, guards and projected ticket availability. A strict group must resolve privately, receive a separate policy decision per item and reserve all its tickets together. Every issued call targets this organization and a read. The product's receipt header must match the reported receipt and tool. The issuer's exchange log must cover the same product and tool counts, including each numbered ticket. A spent key must stop working.

In the last pair the independent service loses its link while the query runs. Both tickets remain spent. Only Drive delivers a result. A second unspent key holds a prior review of the same pair. It must stop before policy and issue no calls. The dropped service must disappear from the next eligibility check. Drive must remain eligible. Revoking that key must then stop a new review.

For a grant containing a tool with `readTicket`, the gateway now requires an independent product listing on every check. An earlier response may still arrive for its original request. It cannot supply a later one. The issuer alone cannot see removal of a product-local grant. This trades more listing traffic for a current view and still requires record authorization at delivery.

## Why these groups

Let `n` be the number of added products, `1 ≤ n ≤ 12`. A member group has two or three reads, including at least one of the three distinct built-in reads. Cover all three at least once. Each selected name can appear just once on a credential. The withdrawal pair is separate.

- At most two new products fit per group. At least `n + 3` reads must fit overall. Hence `g ≥ max(ceil(n/2), ceil((n+3)/3))`.
- The runner takes that many groups, puts a built-in read in each in cyclic order and distributes the new reads and any missing built-ins round robin. For `n = 1` this includes a built-in pair. Every group has two or three distinct names.
- This uses `max(3, g)` built-in reads and `ceil(g/3)` keys. Both are minima at this group count. Each group needs a built-in read and each key has only three distinct built-in names.
- With four groups, split them two and two. Each key then fits a single six-name preparation. With five or six groups, split three and two or three and three. Two keys and six full triples require four preparations because neither key can cover four groups.

These bounds apply to this fixture and the goal of minimizing groups, repeated built-in reads, keys and then preparation requests in that order. They say nothing about the fastest network schedule, other numbers of built-in reads or optimal permissions. Duplicate reads are deliberate test coverage. Never add an operation to a user's task to fill a batch.

See the [recorded results](mcp-evidence.md#mixed-workspace) and [decision log](../adr/0211-mcp-workspace-rehearsal.md).

## Expanded service sets

Use `pnpm mcp:verify:deployments` to exercise synthetic workspaces with 13, 14, 25, 37, 49, 61 and 64 new private products. These include the first workspace at every new list count. An additional test rejects a 65th private service before opening any store. The routine suite covers fourteen additions. Run `MCP_SERVICE_MATRIX=1 pnpm mcp:target:owners:test` to exercise the 64-service owner overlay using disposable files. The managed D1 subset retains its own limit of twelve.

For a trusted local integration call `exerciseMcpServiceWorkspace` with an array of reviewed factories in the same format as the original helper. The release uses [versioned service pins](../specs/mcp-service-composition.md#choose-the-service-pin-version). The test still supplies one member operation per product. Each factory gets its own disposable SQLite ledger. A factory with a different disposable primary may expose `async spentTickets()` to inspect the actual count there. In that case the supplied SQLite ledger must remain empty. Never point these helpers at production stores.

The test reconstructs the expected review lists from the individual declarations. It rejects a single list covering more than twelve apps. Independently of the proposal, it issues exact selections for the actor and task and checks an unavailable service from outside each selection. A larger release never expands any individual credential.

The member groups retain the three rotating built-in names. With `g = ceil(n / 2)` for these sizes, `k = ceil(g / 3)` keys suffice for all the initial member groups. Divide the `g` consecutive groups into `k` contiguous slices. The first `g mod k` get one extra group. Each slice has at most three groups, with distinct built-in anchors, at most six private reads and no duplicate service. The later withdrawal uses a separate pair of test credentials. These figures count the fixture's chosen scenario. They are independent of the [authorization decision](../specs/mcp-permissions.md).
