# Evidence for the global MCP candidate

**Local engineering evidence, 27–31 December 2026.** These checks exercise the Admetos code and controlled dependencies. They do not attest to any live tenant, production geography, marketplace review, regulatory certification or universal optimality. For acceptance criteria see [verification](mcp.md) and the [operator runbook](../runbooks/mcp.md).

The [guarded group](#guarded-read-groups) and [reviewed change](#reviewed-change-admission) each add one core entry. Earlier measurements retain the list sizes from their revision. The current gateway has twelve core tools. In the active Worker fixture the owner sees 67 names and the agent sees 60. The narrow key sees thirteen before revocation and twelve after. The separate product-handler fixture lists 61 for the agent.

## The release boundary

| Claim | Evidence | Remaining work |
| --- | --- | --- |
| The configuration covers the product services in this checkout | [Generated inventory](../specs/mcp-products.md), [manifest review](../../packages/conformance/src/mcp-review.ts), real listing adapters and [HTTP integration](../../e2e/test/mcp-products.test.ts) | Install, review and test each requested product for the deployment. Independently hosted applications require their own evidence. |
| The global address works with both protocol generations | Gateway snapshots and MCPJam, eleven client profiles, actual Accounts consent and token exchange, [official MCP SDK](../../e2e/test/mcp-sdk.test.ts) 1.32.2 and 2.6.0 over Streamable HTTP and a generated stdio child process. The 2.6.0 client negotiates automatically and verifies the selected profile's skills | Test the target host versions, callback, refresh, consent UI and administrator settings on the final domain. |
| An embedded directory can display the same authorized results | [Gateway and Chromium tests](../../e2e/test/mcp-app.test.ts) with official AppBridge 1.7.5, client 2.6.0, Drive metadata and 24 synthetic apps | Validate sandbox isolation and rendering in each intended host. Operator can disable all UI hints. |
| An existing token respects a new personal restriction | [Chromium](../../e2e/test/mcp-permissions-browser.test.ts) 156.0.8078.79 and Playwright 1.66.1. Consent and PKCE, 375 and 1,280 px layouts, scripts off, public CSS, preview, save, same-token directory read, stale tab rejected with 409 | Test the production skin, other browser engines and the organization's accessibility requirements. |
| The [offline toolkit](../../integrations/mcp/console/build.mjs) generates matching client files | [Checks](../../integrations/mcp/test/console.test.mjs) compare extracted files and exact ZIP bytes across both builders for all eight downloads on both surfaces. The [offline verifier](../../integrations/mcp/verify.py) rejects a different workspace, host, surface, issuer, gateway or changed byte. Downloaded ChatGPT ZIPs in Chromium at 390 and 1,440 pixels, light and dark. No live requests. | The test provides the HTML in memory. The test environment blocks local file navigation. Verify browser policy on the target device or use the CLI. |
| Product admission is reproducible | Three matching npm tarballs in an empty project, public type imports, CLI positive and negative cases, generated starter tests, exported review and the [Notes example](../../packages/sdk/examples/notes.ts) | Implement real owner ACLs and transactions before mounting any new app. No registry publication is implied. |
| Worker state and schema changes have executable checks | Eleven local Wrangler D1 migration runs and Worker dry-run bundles. [SQLite upgrade tests](../../e2e/test/mcp-migrations.test.ts), existing grants, duplicate reservation and command retention tests | Test a backup and restore under the target D1 and Durable Object namespaces. A dry run cannot verify secret provisioning or deployed identities. |
| The checked-in configuration fails closed | Nine [offline configuration tests](../../integrations/mcp/test/preflight_test.py) and negative startup cases. Source mode reports a blank client id and eleven D1 placeholders. Release mode rejects them. | Run preflight on a reviewed rendered target, check all secrets in the deployment system and test actual bindings and network policy. |

[Scheduled access](../adr/0085-mcp-expiry.md) has a separate 125-case clock grid for the three levels. Additional checks cross the exact cutoff during a binding computation, verify the signed deadline on actions, individual and grouped listings and graph access, and exercise the graph verifier within the ordinary service clock tolerance.

### Runtime and search coverage

The [key rule tests](../../apps/accounts/test/access-keys.test.ts) exercise the mandatory selection on a new key, missing permission rows, graph-only grants, stale edits and revocation. A [768-case check](../../packages/contracts/test/mcp-access.test.ts) covers independent selection requirements for workspaces, teams, users and keys. The mobile browser test also mints a one-day key. The same token sees no products before or during preview, only `drive_list_files` after saving, then no products after the key type is blocked.

The [bundled rehearsal](../../e2e/test/mcp-workers.test.ts) runs two instances of the gateway from the same bundle, with separate in-memory caches and shared Durable Objects. It uses eleven dry-run bundles, local D1, an isolated issuer, a fake Cards provider, a single connector schema and the policy floor standing in for Govern. The owner's key saw 65 tools, including the two Billing reads. The agent saw 58, including Messaging and one separately granted Linear tool. Both totals include the ten core tools. A read-only key lost all write tools.

[The shared listing check](../../e2e/test/mcp-fixture-listing.ts) compares every returned name against the inventory, actor eligibility and the connector schemas for that fixture. The [local Worker](../../e2e/workerd/stack.mjs) supplies only the Linear issue-listing schema. The [HTTP handler fixture](../../e2e/test/mcp-products.test.ts) also supplies the issue-creation schema on the same kind of connection. This accounts for its 59-tool agent page. The counts depend on the installation and its grants.

Eight competing requests split between a legacy core call and a stateless native tool call produced one Drive folder and one completed product command. The other seven responses reported a submitted or completed operation. A subsequent duplicate did not create another folder. A policy outage produced a refusal and an audit row. The test checks that the row excludes raw fixture arguments, operation key and access key. A change to personal permissions stopped reads with the existing key and preserved the separate agent’s access. All four `admetos_read` outcomes matched the expected split. Only the authorized lookup before revocation ran. Every gateway dispatch from the fixture produced a request record accepted by the health reader.

The [SDK comparison](../../packages/sdk/test/mcp-search.test.ts) checks the ordered top k against exhaustive sorting on 200 generated catalogs, including ties and empty windows. The [gateway case](../../apps/mcp/test/directory.test.ts) uses three searches for 55 apps with seven tools each. A higher-scoring match in the last window displaces a lower earlier hit. The tests also exercise budget exhaustion, a partial response, a missing app and a revoked grant. See the [order proof](../adr/0084-mcp-directory.md#why-the-merge-is-exact).

### Discovery record

All eight [built-in HTTP handlers](../../e2e/test/mcp-discovery.test.ts) answered 35 signed listing cases. They covered all 234 declared principal and tool pairs for the 125 definitions. The Billing member view was empty while both owner and admin saw two reads. Connections used synthetic grants and a controlled provider schema. The [source record](../../integrations/mcp/discovery.lock.json) also covers the application registration and exact tool definitions. Review identified four changed product fingerprints and no wire definition changes for [the role upgrade](../adr/0134-mcp-product-audience.md). The runner never invokes a domain action. Independently test actual permissions and tool calls for each deployed release.

The [deployed metadata policy](../adr/0097-mcp-definitions.md) covers all 125 definitions. An independent Python comparison using the static fixture objects matched all 87 complete and 38 provider-input digests. [Failure cases](../../apps/mcp/test/definitions.test.ts) exercise closed schema requirements and a changed description on the second page. The gateway discarded the entire product, kept a healthy peer, attempted no action exchange and accepted the restored definition on the next fresh listing.

### Person roles

`pnpm mcp:rehearse` on the eight local products returned 110 canonical names across six products for a member, 121 across seven for an admin or owner, and 113 across seven for an agent. The signed fixture independently exercised three role-specific products. Billing returned 0, 2 and 2 names for a member, admin and owner. Candor returned 11, 18 and 18. Cards returned 1, 3 and 3. An agent saw 13 Candor names, four Cards names and 19 Drive names. These are controlled discovery results with the relevant scopes. Live data and connection restrictions may narrow them.

The [two-scope test](../../packages/contracts/test/mcp-roles.test.ts) encodes 15 nonempty caller sets and three nonempty scope requirements. Six more cases use the older unrestricted spelling on the person branch. The 51 × 51 ordered declaration pairs each check all four callers with four scope holdings, or **41,616 admission decisions**. All were equal to intersection. All 2,601 structural tightening decisions matched set inclusion with the remaining policy fixed.

Use `MCP_EVIDENCE=1 pnpm --filter @admetos/contracts exec vitest run test/mcp-roles.test.ts --silent=false --reporter=verbose`. The `MCP_ROLES` record contains the caller mask (member, admin, owner, agent), required scope mask (`context:read`, `org:read`) and implicit-role flag for each axis entry. The low 16 bits of each row index caller within held scopes and bit 16 records tightening. The SHA-256 of the parsed record after Python `json.dumps(record, sort_keys=True).encode()` was `f8ec474cbb941c73477be603a55ff8409a1b9070cc717670c13e611a46532036`.

An independent set evaluator checked that record with Pro's discovery and authority routines. Admission yielded all 16 combinations of installed caller, current caller, installed scopes held and current scopes held. Tightening yielded 45 realizable combinations of the four caller and two scope inclusions. A nonempty pair cannot violate every caller inclusion or both scope inclusions. The complete-grid selector ran on the whole admission table and two complete faces of the tightening table, fixing other inclusions true. Removing each of the ten conditions produced an actual pair with the same remaining inputs and different decisions. These finite checks cover the tested vocabulary and model.

### Connection management

The [Accounts fixture](../../apps/accounts/test/mcp.test.ts) enumerates 273 extra workspaces and pages through 273 OAuth connections, 273 keys and 273 agents without duplicates. The account download crosses the 256-row page boundary. A [separate test](../../apps/accounts/test/rights.test.ts) covers 301 members, a late co-owner and a sign-in flag without private credentials. It covers other owners, a membership version change, a retired agent, a disabled client, duplicate consent, an expired setting, a demoted administrator and a 1,001-agent overflow. The [browser fixture](../../e2e/test/mcp-permissions-browser.test.ts) navigates to a later page and finds one of 25 active agents from a phone. The aggregate preview is advisory and returns no other member's identity or selected tools.

A separate [revision receipt fixture](../../apps/accounts/test/mcp-receipts.test.ts) verifies 256 saved apps across all pages using the downloaded bytes. SQLite selected the partial audit index and returned both changes even with 225 newer key events. The [upgrade test](../../apps/accounts/test/migration.test.ts) starts from a database at 0024 with a blocked key and an existing workspace setting. Wrangler also applied all 25 migrations to a local D1 fixture from scratch and from a local database at 0022. The second pass reported no pending migrations on either fixture.

### Database readiness

[The metadata check](../runbooks/mcp.md#database-comparison) matched **78 migrations and 417 explicit schema objects across 11 freshly migrated databases** on local D1. The largest generated statement was 52,903 bytes for Accounts. A separate Accounts database upgraded from migration 0022 also matched the 25-file order and 100 objects of the fresh one. The source contract for these measurements was `sha256:0439b16c3fef36a2961c54015b0b08aa2e60efed29bbde8abe05d7b94e47b2e8`. Source replay produced the same contract on SQLite 3.46.1 and 3.53.1.

The [test cases](../../integrations/mcp/test/schema_test.py) use SQLite's read authorizer to constrain the observed tables to metadata. They cover a replacement trigger under the same name, a missing index, unexpected objects, changed ledger order, reused plans, swapped service results, reported writes and invalid files. The [migration fixtures](../../e2e/test/mcp-migrations.test.ts) replay the full release suffix and roll it back before applying it to populated and empty installations. These are local checks. No deployment or customer data was verified.

## What the formal checks establish

1. [Permission intersection](../../packages/contracts/test/mcp-access.test.ts) enumerates `22³ = 10,648` triples for a two-scope, two-tool product with graph access independent. Four combinations of the workspace and personal selection requirement bring the count to **42,592**. A bit-mask oracle checks the set implementation. Other cases cover reordering, duplication, live narrowing and changed bindings.
2. [Decision tables](../../apps/mcp/test/decision-grid.test.ts) cover 224 observations. The first covers all 128 combinations of workspace, personal, client, scope, principal, destination and advertised scope checks. The second covers 64 combinations of workspace and personal permission, each parent's individual selection requirement, connection mode and selection. Six rows allow both channels in this fixture. The third covers all 32 combinations of call purpose, tool, arguments, receipt and destination **after signature and audience verification**. The first and third tables admit only their respective all-true vector.
3. The Pro reference system was run separately. Its portable verification passed 305 tests and reproduced four reference reports. Its independent decision and observation checks found a pair of rows with opposite outcomes when each individual condition was hidden. The retained observations are necessary **for these tables**. Its outcome model agreed on starting from a pristine registry, reconciling an unresolved submission and recognizing completion. The optional native-engine replay requires source archives outside this checkout and was not run. Neither the private source nor a production input is required for the public tests.
4. The [TLA+ model](../../specs/tla/McpOperation.tla) reached 151 distinct states in its bounded baseline. It checks single ownership, currency at exchange, approval binding, quarantine and completion for two contenders on one key. Three weakened configurations must violate their target invariant. Three witnesses must reach completion, an uncertain outcome that blocks a retry, and dispatch after revocation of an already issued permit. The [model suite](../../specs/tla/README.md) explains all 29 expected outcomes across the platform.
5. The [workerd test](../../apps/mcp/test/local/check.mjs) races 32 reservations against a real local Durable Object. One starts, 31 see a submitted operation, a changed argument digest conflicts and an acknowledged operation becomes complete. The HTTP integration tests exercise product-side ownership independently.
6. [Ranking tests](../../apps/mcp/test/search.test.ts) include 500 seeded page traversals against a complete sort, 2,000 tokenizer cases, all pairs in the synonym dictionary and 1,500 scored examples against a separate reference. Every eligible hit must preserve its score and order on a fixed catalog. This is a statement about the specified lexical scoring rule. It cannot measure a person's intent.

Reproduce the public decision data without logging any signed token or content.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/mcp exec vitest run test/decision-grid.test.ts --silent=false --reporter=verbose
bash specs/tla/run.sh McpOperation
bash specs/tla/run.sh McpObservation
bash specs/tla/run.sh McpAuthority
node apps/mcp/test/local/check.mjs
```

The three `GRID` arrays and `OUTCOMES` array have a combined SHA-256 of `b66f07dd9d43a88291dde9db70d3040b7b46eaa32e5f999d8f023975285db192` in the reviewed run. Hash UTF-8 Python `json.dumps([grids, outcomes], sort_keys=True)` with default separators, preserving row order. To reproduce the information test, drop one column, group equal remaining bit vectors, and look for a group with both outcomes. In the first and third tables, compare the all-true row with each one-bit neighbor. For an enrollment requirement in the second table, start with both parents permitting inheritance, an inherited connection and no other requirement. Changing just that parent to require an individual selection flips the result. In custom mode, changing the selection can flip the result even when both parents permit the operation. The digest identifies the observations. It offers no independent assertion about their correctness.

### Independent recovery check

The [two-store TLA+ model](../../specs/tla/McpObservation.tla) reached 402 distinct states. The baseline adds no side effects on read. Removing the digest check permits an incorrect acknowledgement. Repeating an intent after two empty reads permits a duplicate effect. Three witness checks reach lost replies, two missing records after an effect and observations separated by a write. The bounded model assumes correct identity and one domain effect. See [model limits](../../specs/tla/README.md#mcpobservation).

[Command comparisons](../../packages/contracts/test/mcp-reconciliation.test.ts) cover 12 state pairs including a missing response, nine wrong-operation answers and four input disagreements. In [the product exercise](../../e2e/test/mcp-products.test.ts), an agent lost the provider response with both stores submitted. A separate call completed at the product but lost the reply to the gateway. The comparison distinguished them without a repeated business action. The [compiled Workers](../../e2e/test/mcp-workers.test.ts) exercise matching states with a real D1 command and a gateway Durable Object.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/contracts exec vitest run test/mcp-reconciliation.test.ts --silent=false --reporter=verbose
```

The `OBSERVATIONS` array has SHA-256 `8d76df94b4be8560083060c283fdf622bfc57d8f8531023f1013dd1e258802d2` under the same JSON serialization. Pro's consumer decision was run independently for the 25 rows with each possible prior permission indication. A matching pair needs both records present, same identity and same input. The product completion is the signal. A read-only observer has no exclusive ability to commit. With current permission the rule acknowledged four comparisons, held four and declined 42 with insufficient or contradictory matching evidence. With permission withdrawn, it declined all 50. There was no submit. This evaluates the interpretation of observations under stated assumptions, independently of the live access tests. A completed product row can still precede a third-party delivery.

### Independent connection selection check

[The SQL and policy comparison](../../apps/connections/test/mcp-visibility.test.ts) covers 3,072 combinations of four statuses, three owners, two routes, 16 grant subsets and eight principals. The directory, preferred link and independent `mayUse` predicate agreed. To emit the 384 active, delegated-route observations, run the following command.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/connections exec vitest run test/mcp-visibility.test.ts --silent=false --reporter=verbose
```

Pro's discovery selection routines evaluated 24 owner and principal groups. Across 384 observations, 124 allowed selection. For 13 groups the decision was constant over grant subsets. Ten groups required one particular grant bit each. The remaining group needed two, because a person could use a workspace connection through an explicit person grant or a members grant. Every one of the 12 required single observations ceased to distinguish the outcomes when withheld until after the decision. Reversing enumeration order preserved the minimal sets.

For reproducibility, group by owner in order `org`, `self`, `peer`, then by ascending subject index. Number the grant bits from zero in the order members, person, agent, app. Each summary contains `owner`, `subject`, `required` (sorted bit indices) and `allow` (number allowed). The array, with recursively sorted JSON keys and no whitespace, has SHA-256 `a72126eefd51e211549454c1649875e56aebae434fe754652777237557554b4f`. This establishes distinguishability for the fixture only. Ownership, status, current identity, workspace, provider availability and all higher permissions remain independent inputs. Private Pro dependencies stay outside the product and release artifacts.

### Independent client admission check

The [workspace admission test](../../packages/contracts/test/mcp-access.test.ts) evaluates five connection classes for all 256 combinations of eight Boolean inputs. Individual selection is required. The workspace and product otherwise permit this tool and graph access. The implementation and a separate formula agreed in all 1,280 cases. The two paths either both allowed or both denied in this particular fixture.

| Class | Allowed cases | Inputs needed to reproduce that class's decisions on this grid |
| --- | ---: | --- |
| OAuth | 72 | Require reviews, pin present, same id, same registration, individual selection |
| Key | 64 | Key switch, individual selection |
| Specialist | 64 | Specialist switch, individual selection |
| Agent | 64 | Agent switch, individual selection |
| Missing | 0 | None, always closed under managed rules |

With `MCP_EVIDENCE=1` the test emits `MCP_CLIENTS` rows in the table order. Each string indexes masks from 0 through 255, least significant bit first in the emitted field order. The SHA-256 of the array of five parsed objects serialized as compact sorted-key JSON was `8dd173ae496847bee3be86a187328c0c0bf8021731de55bc052ec6f648e8f058`. Pro's discovery selection and decision routines independently found the same unique minimum subsets. In a separate information check, delaying one required observation until after commitment made each of the 11 affected tests infeasible. These finite results assume correct identification of each connection. The [issuer tests](../../apps/accounts/test/mcp.test.ts) check separate client ids with the same name and callbacks, a change of callback and a return to the previous URL.

### Independent product reads

The [gateway test](../../apps/mcp/test/guarded-reads.test.ts) enumerates all 512 combinations of nine Boolean conditions. The test varies current protocol, explicit grant, correct principal, scope, read effect, reversibility, absence of credentials, absence of secret areas and policy allowance. It measures actual dispatch to an isolated product handler. Exactly one row dispatched. The rest did not. Separate fixtures exercise a request for approval, wrapper rejection, operation controls, provenance, receipt checks and authority changes.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/mcp exec vitest run test/guarded-reads.test.ts --reporter=verbose --silent=false
```

The JSON array of `GRID` records, encoded using Python `json.dumps(groups, sort_keys=True)` with default separators, has SHA-256 `e15ac48f1d9c6889ccc526bdca5c9ce3b80762f7cbe4f50b9d89477a686f58ae`. The independent Pro information model reproduced a feasible decision with all nine observations and detected infeasibility with any one of them delayed past the decision. Reversing record order did not change those judgments. Its separate decision engine accepts eight axes, so the check used two complete partitions. It fixed protocol in one and policy in the other. A false fixed value yielded a constant refusal. With the fixed condition true, each of the other eight was necessary.

The [scheduler test](../../packages/sdk/test/mcp-reads.test.ts) enumerates all permutations of five completions. For concurrency `w`, a one-based request id at zero-based completion position `i` is eligible only when `id ≤ i + w`. This gives 1, 16 and 54 feasible orders at widths one through three. Testing a quota response at each position and a run without one yields 426 cases. In each, only the expected prefix of requests left the client and results retained their original indices. These finite checks do not establish every network ordering or the semantics of a third-party product implementation.

### Independent read-list minimum

The [read-list tests](../../packages/contracts/test/mcp-read-list.test.ts) check 512 policy conditions for each of two caller types. They then assign each of three reads a nonempty subset of three scopes. For each of the 343 assignments, the compiled minimum is checked against all eight possible proposed sets. Emit the 2,744 decisions with the following command.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/contracts exec vitest run test/mcp-read-list.test.ts --reporter=verbose --silent=false
```

The `MCP_READ_LIST` record has SHA-256 `6be1971d71183d27f2c26b2d06c0e71d1baff4849d053fd3ccbb8e47bcec6ec3` after `json.dumps(record, sort_keys=True)` with default separators. The results array lists the three nonempty masks from 1 through 7 in nested order, last mask changing fastest. Each eight-character entry gives feasibility for candidate masks 0 through 7. The first scope is the low bit.

The independent Pro information and decision models reconstructed the same unique minimum from the actual answer vectors. Three assignments required one scope, 75 required two and 265 required all three. With the rows reversed, delaying each necessary scope observation past the decision made all 948 such cases infeasible. The independent models use dot-separated axis names and are not runtime dependencies. The [proof for arbitrary conjunctive requirements](../adr/0109-mcp-read-list.md#what-is-minimal) does not depend on that finite example.

### Other tools covered by the same scopes

The [offline planner tests](../../integrations/mcp/test/coverage.test.mjs) compare the [compiled audiences](../../integrations/mcp/inventory.json) with all 35 signed product observations, including the digest of each sorted set of names. With the 125 built-in tools, the 47 member, 49 admin, 49 owner and 48 agent read choices produce 32, 64, 64 and 64 different scope unions respectively. For each union the test takes one generating selection and then all eligible reads it covers. It checks the exact additional names and action count. These are 448 evaluations, including the empty sets. They cover every attainable scope union here. They do not enumerate every selection of individual tool names.

```sh
MCP_EVIDENCE=1 node --test --test-reporter=spec integrations/mcp/test/coverage.test.mjs
```

An independent Python calculation derived the closure of the sets of required scopes, compared every one of the 56,000 tool decisions and checked monotonicity before removing selected names. A finite decision analysis found a witness for each omitted input on the supported combinations of audience, required scopes and already selected status. The `MCP_SCOPE_COVERAGE` record has digest `8c4a8926808fde1590cbc523760713f0597ec1813df375379099e2f93140b08c` under SHA-256 of `json.dumps(record, sort_keys=True)`. These are observations on this release. The [browser tests](../../integrations/mcp/test/console.test.mjs) exercise all caller choices and confirm that the exported file omits other matching tools.

### Independent product authorization

The [Accounts fixture](../../apps/accounts/test/mcp.test.ts) obtains an agent token, verifies it and compares access to one named read under all 256 combinations of eight independent inputs. They are the workspace rule, active installation, enabled web registration, installed and registered scopes, saved agent ceiling, approved declaration and current declaration. It changes the SQLite rows, resolves the actual caller and product together and compares every result with the independent directory path. Only the all-enabled case includes the selected read.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/accounts exec vitest run test/mcp.test.ts \
  -t 'agrees on eight independent' --reporter=verbose --silent=false
bash specs/tla/run.sh McpAuthority
```

The independent Pro decision exercise used the Boolean `MCP_SNAPSHOT` observation table with actions `run` and `wait`. In forward and reverse order it found one minimum set containing all eight inputs. Delaying any single input until after commitment lost the distinction. An independent witness for each input is the all-enabled row paired with that one input turned off. SHA-256 of the parsed fixture object, serialized with Python `json.dumps(data, sort_keys=True)` in UTF-8, was `4e0bd6736d73a3d820cfd1f276cc8a8a0bfd041771d5b8a7e1a04c7b31e78d3a`.

The [authority model](../../specs/tla/McpAuthority.tla) reached 4,800 distinct states and passed the snapshot, declaration, deadline and exact-result invariants. Four negative controls separately allowed a split read, omitted the installation pin check, omitted the current registration check or omitted the earlier deadline. Each produced its expected invariant failure. Four reachability checks exercised warm and cold success, a later revocation and deadline refusal. The model represents one capability, one intervening transaction and two deadline lengths plus expiry. It assumes a consistent primary read. It provides no guarantee about signing or delivery after the read.

### Comparing saved rules

The [comparison cases](../../packages/contracts/test/mcp-comparison.test.ts) independently construct a finite set of possible requests for each saved setting. The set includes an unknown connection, an unreviewed client, a change to a client callback, two possible product versions, another app, a future app, two tools, two scopes, three instants, both enrollment states and the graph. Set subtraction agrees with both reported directions for **520,000** ordered pairs, from 720 workspace settings and 40 individual settings. The same test checks the individual enrollment case against `mcpAccess`.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/contracts exec vitest run test/mcp-comparison.test.ts --reporter=verbose --silent=false
```

The separate `MCP_COMPARISON` vector gives the possible expansion bit for each mask from 0 to 2,047. Its 11 fields start with enrollment at the low bit and end with specialists at the high bit. Its SHA-256 after `json.dumps(record, sort_keys=True).encode()` was `8cee128bcb864c241aeebab10b24dafa062ff3d00f5c7a8459fe94b5e7ba852f`. All changes in this fixture add at least one possibility, even if the new choice replaces an old one.

Pro independently fitted the observations in both orders. Each of the 11 single-field omissions merged requests with different answers, which also rules out any smaller subset. The decision and information models separately enumerated the 256 cases on the first eight axes and 64 on the enrollment, time and four client axes with other values fixed. Each required the whole corresponding input set. Delaying any of those inputs until after commitment failed the same check. These finite exercises check the model in [0119](../adr/0119-mcp-permission-comparison.md). They do not predict the outcome of any particular application call.

## Source checkpoints

The local benchmark logs predate publication. Their commit IDs changed when commit metadata was normalized. Each pair below has an identical Git tree. Use the **checkout** column in a full clone of this branch. Keep the original IDs in the [read](mcp-read-trials.json) and [consent](mcp-consent-trials.json) records so stored measurements remain byte-for-byte reproducible.

| Experiment | Recorded prefix | Checkout | Git tree |
| --- | --- | --- | --- |
| Exact reads | `2dd22ae` | `2e08b83b8632` | `15317bf71fdbcfa7fd2a905a92d57fd5c6eb68cc` |
| Selected discovery | `00d1373` | `2a5cec8908b1` | `7b85b0d9cd430a6fef43e76104047100e6c27aec` |
| Key recheck | `7db3d20` | `2117dad29a0f` | `ab6da282699ec1f5e8b4bff33270b573cdc15483` |
| Consent baseline | `b703dc3` | `6069f148ba03` | `eda0ee1778b8144ad1e0d3660fcc1c29a34f4c17` |
| Concurrent listings | `061a772` | `ed84ea7137da` | `bf1e49756ac246cb3ed76e007ac79fc3d5171e0e` |

For example, check the concurrent listing baseline with `git rev-parse 'ed84ea7137da^{tree}'` before creating a separate detached worktree. Compare the result with the table. Run historical code only in an isolated environment with reviewed dependencies, synthetic data and no production credentials. Replaying the stored samples with the current report commands does not require executing earlier code. Equal trees establish source identity. Timings vary with load and runtime.

## Measurements

The tables use a Linux container with four CPU cores of quota, 16 GiB of memory and Node.js 24.22.3. Timings are elapsed milliseconds, p50 and p95 by nearest rank. They include runtime variability such as garbage collection. Network latency between regions, real DNS, production D1 capacity, Cloudflare admission, external policy latency and model reasoning are absent. Re-run on representative hardware and workloads before assigning an objective.

### Selecting the runtime for a warm request

Run `pnpm mcp:bench:deployment`. The [in-process benchmark](../../apps/mcp/test/deployment.test.ts) measures the time to read the tracing configuration and select the existing runtime when the environment object and service references remain unchanged. It builds once per size and discards five warm-up batches. Columns show nearest-rank percentiles of 20 batch means, in **microseconds per selection**. They exclude cold startup, identity verification, transport and execution.

| Bound services | Selections per batch | p50 µs | p95 µs |
| --- | ---: | ---: | ---: |
| 8 | 20,000 | 0.51 | 0.55 |
| 128 | 4,000 | 5.55 | 6.29 |
| 2,048 | 400 | 30.35 | 31.89 |

The last two sizes exercise in-memory routing overhead. Verify the provider's actual limits before adding bindings. Selection checks each active binding by identity. It performs no per-tool work. The [decision](../adr/0110-mcp-runtime.md) covers invalidation and deployments that replace the environment on each request.

### Repeated declaration parsing

Run `pnpm mcp:bench:declarations`. The [registration fixture](../../e2e/test/mcp-products.test.ts) uses the exact stored JSON from all eight built-in products. It compares the [declaration reader](../adr/0115-mcp-declarations.md) with reuse disabled and enabled on the same serialized inputs. Each measurement averages 20 passes. Alternate the order for 45 pairs, discard five warm-ups and report the nearest ranks for 40 pairs. Times are microseconds per pass.

| Registration group | Rebuild p50 / p95 µs | Reuse p50 / p95 µs | Paired saving p50 µs | Pairs faster with reuse |
| --- | ---: | ---: | ---: | ---: |
| All eight | 1,594.69 / 1,865.34 | 166.77 / 194.62 | 1,421.99 | 40 of 40 |
| Connections | 602.82 / 661.25 | 1.13 / 1.78 | 601.71 | 40 of 40 |
| Drive | 343.16 / 399.05 | 0.54 / 0.60 | 342.71 | 40 of 40 |

Both paths reproduced the 125 declarations. Only Candor, Connections, Drive and Research met the admission criteria. This isolates repeated parsing after one SQLite read. Fresh SQL results, access checks, allocations, signing and network costs remain outside these timings. Sub-microsecond measurements are sensitive to the engine and the averaging loop. Use the request and Worker benchmarks to assess the full path.

### Directory views

Run `pnpm mcp:bench:views` and `pnpm mcp:bench:effects`. The [HTTP integration](../../e2e/test/mcp-products.test.ts) compares the same live agent across seven eligible built-in products. The measurements are uncompressed UTF-8 bytes from Accounts to the gateway. The complete response is 23,851 bytes.

| Requested view | Products that could contribute | Bytes | Reduction |
| --- | ---: | ---: | ---: |
| App names | 7 | 880 | 96.3% |
| Read | 7 | 23,851 | 0.0% |
| External | 5 | 21,028 | 11.8% |
| Write | 5 | 21,904 | 8.2% |
| Destructive | 1 | 12,959 | 45.7% |

The [cold search fixture](../../apps/mcp/test/directory.test.ts) visits all three directory windows for 55 synthetic products with 40 tools each. An eligible product declares one external tool. Before filtering, each run needed 55 listings and ten token exchanges. The same SDK search for the eight best matches now needs the following work.

| Products with a possible match | Product listings | Token exchanges | Directory reads |
| ---: | ---: | ---: | ---: |
| 0 | 0 | 0 | 3 |
| 3 | 3 | 3 | 3 |
| 11 | 11 | 3 | 3 |
| 55 | 55 | 10 | 3 |

[Decoder tests](../../apps/mcp/test/issuer-directory.test.ts) compare 1,280 projected and full pages. The [search tests](../../apps/mcp/test/directory.test.ts) cover a skipped middle window, a missing anchor, changes to grants, mixed tools, relevant outages and cache reuse. The savings depend on effect distribution. [0121](../adr/0121-mcp-directory-views.md) leaves live authorization and the issuer's full page scan in place.

### Ranked directory requests

On 28 December 2026, `pnpm mcp:bench:windows` compared the [ordinary SDK traversal](../../packages/sdk/src/mcp-client.ts) with `windowsPerRequest: 3` using [55 synthetic products](../../apps/mcp/test/directory.test.ts) and 40 declared tools per product. The cold listing cache was disabled. The test measures uncompressed UTF-8 JSON body bytes in both directions between the SDK and gateway. Headers, transport framing, product responses and network latency are excluded. Each pair had identical leaders, scores, match counts, unavailable lists and window counts. Queries and credentials are synthetic.

| Matches | Projection | Three calls, bytes | One call, bytes | Reduction |
| ---: | --- | ---: | ---: | ---: |
| 2,200 | Eight summaries | 10,324 | 3,033 | 70.6% |
| 2,200 | Three schemas | 8,650 | 2,365 | 72.7% |
| 40 | Eight summaries | 6,305 | 3,024 | 52.0% |
| 40 | Three schemas | 5,791 | 2,356 | 59.3% |
| 0 | Eight summaries | 4,023 | 867 | 78.4% |
| 0 | Three schemas | 4,089 | 889 | 78.3% |

Each run visited three windows, made 55 product listings and ten grouped exchanges and consumed three `call` allowances. In a single-window directory the extra coverage data can increase body size. The grouping reduces host round trips when several groups are needed. It cannot guarantee lower service time.

[Generated checks](../../apps/mcp/test/search.test.ts) compared both groupings of three lists against a single stable sort of all hits on 1,000 generated cases. The 15,360-tool [boundary case](../../apps/mcp/test/directory.test.ts) cut a page before the twentieth product at 12 MiB, retained the speculative listings in the cache and counted the matches exactly once. Other cases cover empty groups, metadata reuse after revocation, paid work on a refusal, unavailable products, incompatible cursors and timeout. The [compiled Worker rehearsal](../../e2e/test/mcp-workers.test.ts) exercised proof-bound OAuth and a restricted key. [Browser checks](../../e2e/test/mcp-app.test.ts) exercised incomplete and complete reports in the embedded view.

### Native tool pages

Run `pnpm mcp:bench:native`. The [HTTP fixture](../../apps/mcp/test/directory.test.ts) counts each product listing and each exchange through an entire `/all` traversal starting cold. It compares the same names in order against an independent full list. These measurements use synthetic products and an in-process issuer. The earlier gateway enumerated a full directory window on each page. The [current scheduler](../adr/0118-mcp-native-pages.md) stops when the response fills. An exchange can cover up to six listings.

| Products × declared / live | Tools including core | Host pages before → now | Listings without reuse before → now | Exchanges without reuse before → now | Listings / exchanges with reuse, both versions |
| --- | ---: | ---: | ---: | ---: | ---: |
| 55 × 7 / 7 | 395 | 5 → 4 | 103 → 58 | 18 → 12 | 55 / 10 |
| 24 × 40 / 40 | 970 | 10 → 10 | 240 → 33 | 40 → 10 | 24 / 4 |
| 8 × 125 / 125 | 1,010 | 11 → 11 | 88 → 18 | 22 → 11 | 8 / 2 |
| 24 × 120 / 3 | 82 | 1 → 1 | 24 → 24 | 4 → 5 | 24 / 4 |

For the 970-tool scenario the first response used three product requests without reuse and six with reuse, down from 24 in both cases. Reuse assumes an unchanged token, the same running instance, sufficient cache space and no expiration. With a sparse listing, a narrow initial batch can require one extra exchange. Treat the figures as work counts. The tests do not estimate network latency.

The [finite comparison](../../apps/mcp/test/native-page.test.ts) covers 3,072 traversals and 4,096 hit patterns on a 12-product window. It also checks the byte boundary inside and between products. The gateway fixture exercises older cursors, removed products, native aliases and lookups spanning multiple directory windows.

### Three independent product reads

Run `pnpm mcp:bench:reads`. The [client experiment](../../e2e/test/mcp-products.test.ts) compares one at a time with up to three in flight for Drive `list_files`, Candor `evidence_list` and Messaging `peek`. Each sample measures the total time to obtain all three results. Four fresh agent fixtures per delay each warm up for two pairs and run ten measured pairs. The order of sequential and concurrent execution alternates. Every measured sample required three independent directory reads, token exchanges, policy checks and product calls. Results had to agree in caller order.

| Added delay per request | Sequential p50 / p95 ms | Concurrent p50 / p95 ms | Median paired saving, ms | Pairs faster concurrently |
| ---: | ---: | ---: | ---: | ---: |
| 0 ms | 26.80 / 35.02 | 21.72 / 36.78 | 3.01 | 32 of 40 |
| 25 ms | 109.52 / 126.08 | 50.43 / 58.90 | 60.23 | 40 of 40 |

The delay is a local timer in the HTTP client before each dispatch. It shows what can overlap on independent calls, without modelling a specific network. Faster completion in a group does not reduce authorization or load. Use a smaller width for constrained workspaces or products. The saving is the median of the paired differences.

### Authorized request path

[Harness](../../e2e/test/mcp-products.test.ts) with real request parsing, signed identities, Accounts handler, local SQLite and product Workers called through their HTTP handlers. Policy, durable gateway ports and vendor responses are controlled locally. One agent in one workspace reaches seven eligible products. Billing is restricted to eligible people. The complete first page contains 59 tools. The ten core tools accompany 13 Candor, four Cards, three Collab, two Connections, 19 Drive, three Messaging and five Research tools. Five Candor external actions and two Drive memory actions previously in this fixture are [reserved for people](../adr/0134-mcp-product-audience.md). Both the normal test and benchmark check all seven exclusions. The individual, grouped and warm paths must agree on every ordered name. Result size counts UTF-8 JSON result bytes before transport framing and compression.

```sh
pnpm mcp:bench:path
```

| Operation | Directory / exchange / product / policy requests | Bytes | p50 ms | p95 ms |
| --- | --- | ---: | ---: | ---: |
| Core tools | 0 / 0 / 0 / 0 | 9,360 | 0.71 | 0.97 |
| Directory only | 1 / 0 / 0 / 0 | 842 | 3.00 | 3.91 |
| All, individual cold exchanges | 1 / 7 / 7 / 0 | 51,248 | 43.19 | 56.02 |
| All, grouped cold exchanges | 1 / 2 / 7 / 0 | 51,248 | 30.41 | 55.91 |
| All, warm metadata | 1 / 0 / 0 / 0 | 51,248 | 5.01 | 6.68 |
| Search, warm metadata | 1 / 0 / 0 / 0 | 3,192 | 3.60 | 5.26 |
| Drive list files | 1 / 1 / 1 / 1 | 382 | 7.22 | 16.02 |
| Key list, exact token | 1 / 2 / 1 / 0 | 13,060 | 10.40 | 13.50 |
| Key list, same verified key | 1 / 1 / 0 / 0 | 13,060 | 4.62 | 8.98 |

Each row has five warm-up iterations followed by 40 samples. The last two rows list 16 tools for a separate read-only key. Their exchange count includes key redemption. Exact-token partitioning also needs a list grant on each request. With [credential metadata reuse](../adr/0087-mcp-key-metadata.md), the directory check and key redemption remain live even on a hit. Cold recreates the gateway per request and retains the issuer and product fixture. An empty search requests the directory. Core discovery does no downstream enumeration. Grouping saves five out of seven issuer exchanges in this case, preserving seven independently scoped product requests. A warm lookup must still re-evaluate the directory. A direct read still needs a separate decision and token.

The burst test starts eight simultaneous requests with a shared token on a fresh gateway. After two warm-ups the elapsed time to complete **all eight** was 52.46 ms at p50 and 69.72 ms at p95 across 20 bursts. Each required eight live directory lookups, two exchanges and seven product fetches. The fixture verifies identical names for all eight clients. This is a single-isolate coalescing test. Different tokens, scopes or destinations cannot rely on that reuse.

### Installation count

[Accounts fixture](../../apps/accounts/test/mcp-scale.test.ts) with 1,000 installations, 999 enabled. Five warm-up iterations and 40 samples per path. The full and targeted rows measure loading installations and clients. The page also filters with a previously resolved subject and permission evaluator. Identity resolution, editor rendering, approval and downstream HTTP are outside the timer.

```sh
MCP_BENCH=1 pnpm --filter @admetos/accounts exec vitest run test/mcp-scale.test.ts --silent=false --reporter=verbose
```

| Path | Rows returned | Database queries | p50 ms | p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Full directory | 999 | 13 | 13.71 | 57.57 |
| First authorized page | 24 | 1 | 0.54 | 0.75 |
| One known app | 1 | 1 | 0.17 | 0.39 |

The query counts are properties of this fixture. The first page also computes the subject grant intersection. Full and targeted reads measure installation and registration lookup. Principal resolution and approval execution are outside all three timings. A selective grant may need several blocks to fill a page. The test also follows all pages, narrows a live connection to its last app, turns it off with no catalog queries and checks that editor changes preserve exact selections outside the visible page.

### Sparse authorization

A second fixture in the same command checks [early scope selection](../adr/0107-mcp-sparse.md) on 1,000 active installations. Only the final 34 have the second scope and a saved agent grant. One registration there is disabled. Two others narrowed their user or agent permissions after installation. The control omits the SQL scope filter but uses the same joins, decoder and authorization functions. The two variants alternate first position. Each has five warm-ups and 40 samples per case. Results and continuation cursors must match exactly.

| Subject and grant | Results | Queries before / after | Control p50 / p95 ms | Filtered p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Member with a common scope | 24 | 1 / 1 | 0.56 / 0.93 | 0.62 / 0.93 |
| Member with only the second scope | 24 | 40 / 2 | 17.44 / 22.24 | 1.23 / 1.42 |
| Agent with both scopes | 24 | 40 / 2 | 19.60 / 28.63 | 1.70 / 2.76 |
| Agent with no matching scope | 0 | 41 / 1 | 18.86 / 29.16 | 0.77 / 1.23 |

Counts are database statements. A statement can still inspect many installations. The time includes row conversion and application checks on a single local database. Scanning a dense page can incur extra predicate cost. Late exclusions such as changed registrations, expired selections and missing tool approvals can require more blocks.

### Identity and issuer work

Run `pnpm mcp:bench:authority` to repeat the count. The same [test](../../apps/accounts/test/mcp.test.ts) observed the following SQL preparations before and after [combining live identity reads](../adr/0089-mcp-identities.md), [pairing registrations](../adr/0099-mcp-registration-read.md), [recording key use](../adr/0108-mcp-key-activity.md), [reading limits with the principal](../adr/0111-mcp-authority-snapshot.md) and [including named installations](../adr/0116-mcp-exchange-snapshot.md). Each cell is one fixture request. The current standalone read includes all applicable limits. That work is already included in the catalog and exchange paths. The issuer has local signing keys, two reachable apps for the person and one for the agent. These counts include framework activity. They measure statements prepared, not rows scanned or network latency.

| Request | OAuth before → now | Key before → now | Agent before → now |
| --- | ---: | ---: | ---: |
| Redeem key | — | 12 → 4 cold, 3 on match | — |
| Resolve identity, now with limits | 8 → 1 | 8 → 1 | 3 → 1 |
| Read catalog | 12 → 3 cold, 2 on match | 12 → 3 cold, 2 on match | 7 → 3 cold, 2 on match |
| Exchange for a product | 17 → 5 cold, 4 on match | 17 → 5 cold, 4 on match | 10 → 5 cold, 4 on match |

Combining key activity with the audit write reduced five statements to four. [Comparing the live row](#key-comparison) can save another statement on a repeated request. The combined identity and limit query then changed the catalog from four statements to three, and exchange from seven to six, for each caller. A named catalog lookup takes two statements with a separate JWKS read. An exchange takes five. [Confirming the live public key](#public-issuer-key-comparison) in the private issuer's principal statement reduces those to one and four on a match. The test verifies the primary-key index and checks the absence of private signing material in that statement. Resolving six named products with the caller takes one statement. The test checks the actual SQLite plan for indexed permission, installation and registration lookups. The [specialist fixture](../../apps/accounts/test/agent-layer-gateway.test.ts) checks session and refresh grant expiry in the same snapshot and verifies the lifetime of the delegated token. Tests cover matching and conflicting consent rows, an unverified member, narrower key scopes, earlier key expiry, live teams at both issuances, and a version change after removal from a team.

### Scheduled local requests

Run `pnpm mcp:bench:workers`. The [compiled workload](../../e2e/test/mcp-load.test.ts) uses the stateless HTTP client, real key redemption and audit, local D1, service bindings, Durable Objects and Drive. Govern is a local policy floor that verifies the caller. Each of four members has a read-only key in a shared workspace and another for a separate workspace. They make four requests together every 500 ms, alternating a targeted read-only search with a folder listing. Each layout receives the same workload twice, in the order shown. The later build includes the [single-statement identity check](../adr/0089-mcp-identities.md), team authorization, immutable schema reuse and shared response limits.

One search and one read per key warm each run of the command before the four phases start. Each phase schedules 128 requests. Latency runs from scheduled arrival to validated reply, including delays in the driver. The driver stops admitting work at 16 outstanding requests and counts each missed arrival as a failure. All 512 scheduled requests in each run passed and the issuer recorded all 512 uses. Every read had to return only its own workspace marker and every search had to contain the intended tool with only permitted read results. The product stored no mutation claims.

| Workspace layout | Earlier p50 ms | Earlier p95 ms | Current p50 ms | Current p95 ms | Current p99 ms | Peak in flight now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| One, first pass | 192.33 | 436.05 | 61.96 | 110.96 | 164.59 | 4 |
| Four, first pass | 198.54 | 355.30 | 51.39 | 100.66 | 157.72 | 4 |
| Four, second pass | 197.23 | 365.18 | 50.35 | 85.65 | 105.21 | 4 |
| One, second pass | 216.86 | 365.87 | 57.12 | 94.37 | 119.39 | 4 |

Offered load was eight requests per second. The longest driver lag in the current run was 41.68 ms. Before and after runs were sequential and share no state. Different scheduling, database and runtime conditions affect the distributions. A p99 here is just the second slowest of 128. No capacity limit, causal estimate or production latency guarantee follows from this experiment.

#### Gateway summaries

The [rehearsal](../../e2e/workerd/observations.mjs) collects the gateway console from both replicas. The [health report](../runbooks/mcp-health.md) counted 528 requests including the 16 warm-ups, all with validated results. It found 264 policy allows, no partial directory pages and no invalid records. Search reused metadata on 252 of 264 attempts. There were no submitted business writes. The operation `admetos_call` below invokes the Drive folder read.

| Operation | Requests | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: | ---: |
| `all` | 528 | 35 | 73 | 92 |
| `admetos_search` | 264 | 20 | 36 | 51 |
| `admetos_call` | 264 | 52 | 78 | 128 |

These measurements use server-side integer durations for all requests, including warm-ups, aggregated across phases. The driver table measures from scheduled arrival, including time outside the gateway. Use the same clock and population when comparing revisions.

### Stepped arrival rates

Run `pnpm mcp:bench:capacity` on an idle machine. This [second plan](../../e2e/test/mcp-load.test.ts) uses the same 11 Worker bundles. Four people each have one key in a shared workspace and one in a separate workspace. The test warms up with one search and one read per key. It then schedules 80 arrivals per phase, one at a time at fixed intervals. Each key alternates search and read. Starting positions rotate each round. The driver drains in-flight requests at the end of each phase. It rejects new arrivals at 16 outstanding requests. Drops stay in the denominator and do not reach the gateway.

| Offered per second | Valid of 80 | Dropped | Completed per second | Peak in flight | p50 / p95 ms | Drain ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 8 | 80 | 0 | 8.00 | 1 | 27.45 / 49.93 | 0.00 |
| 16 | 80 | 0 | 16.00 | 2 | 25.34 / 39.36 | 0.00 |
| 24 | 80 | 0 | 24.00 | 4 | 30.29 / 45.79 | 0.00 |
| 32 | 80 | 0 | 31.86 | 2 | 27.04 / 39.95 | 10.94 |
| 48 | 80 | 0 | 47.34 | 5 | 33.39 / 98.73 | 23.23 |
| 64 | 78 | 2 | 56.81 | 16 | 134.80 / 354.38 | 123.09 |
| 48 | 80 | 0 | 47.20 | 6 | 29.21 / 96.72 | 28.25 |
| 32 | 80 | 0 | 32.00 | 2 | 28.06 / 40.10 | 0.00 |
| 24 | 80 | 0 | 24.00 | 2 | 27.42 / 44.98 | 0.00 |
| 16 | 80 | 0 | 16.00 | 1 | 25.93 / 41.68 | 0.00 |
| 8 | 80 | 0 | 8.00 | 2 | 27.95 / 45.34 | 0.00 |

Of 880 scheduled arrivals, 878 reached the gateway and passed. The driver dropped 2. Each dispatch produced one request record and one committed key use. For every key, the displayed last-used timestamp matched its latest successful use. The longest driver lag was 21.93 ms. Durations start at scheduled arrival and include only completed requests. Completed rate includes drain time beyond the nominal schedule. Other overhead between phases is excluded.

An earlier run before the key activity change validated 797 and dropped 83. Two further repeats validated 879 and 880 of 880. The test runs all replicas, storage and the driver on one computer. Do not attribute timing differences to one code change. These short bursts demonstrate queue pressure and correctness during the exercised schedule. They do not establish sustained throughput, a maximum safe arrival rate, tenant fairness or regional performance.

### Team permission cost

See the [algorithm and bounds](../adr/0090-mcp-teams.md). The [direct oracle](../../packages/contracts/test/mcp-access.test.ts) covers 1,584 application decisions across 33 team counts and repeats each decision with reversed and duplicated parent levels.

`pnpm mcp:bench:permissions` builds the contract and [compiles already validated rules](../../packages/contracts/bench/mcp-access.mjs). One broad rule is 39,898 UTF-8 bytes, 16 apps and 2,560 names. One command runs 120 timed compilations after 20 warm-ups and checks the exact result. Run in a quiet environment. Each reported cell is the median of four runs of its version in order ABBA ABBA. A is the earlier implementation that built a set at each level. B is the checked-in implementation. All tests ran in separate processes on the same host. Approximate retained heap is the median change over five sets of eight compilations with explicit GC, divided by eight. It excludes input documents and transient allocations. Sub-millisecond results and small heap deltas are sensitive to runtime noise.

| Rules | Earlier p50 ms | Current p50 ms | Earlier p95 ms | Current p95 ms | Earlier KiB | Current KiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| One broad | 0.122 | 0.100 | 1.319 | 0.305 | 87.3 | 87.1 |
| 35 identical | 5.574 | 0.853 | 27.039 | 1.668 | 3,011.8 | 87.1 |
| 34 remove a different name per app, one broad | 3.818 | 2.277 | 22.018 | 5.899 | 3,011.7 | 47.1 |
| 34 broad, last allows four names | 4.578 | 0.051 | 24.206 | 0.158 | 2,926.4 | 1.7 |
| 34 broad, last off | 3.834 | 0.003 | 16.070 | 0.008 | 2,925.7 | 0.9 |

`pnpm mcp:bench:teams` includes [reading the stored documents](../../apps/accounts/test/mcp-team-scale.test.ts), strict decoding, compilation and one live product binding comparison. Each case uses five warm-ups and 40 samples on local SQLite. Before and after the change to decode identical strings once per query, 35 identical rows totaling 1,396,430 bytes took 25.87 → 3.30 ms at p50 and 37.84 → 16.84 ms at p95. The all-distinct case (1,388,540 bytes, 125 surviving names in the checked app) took 27.17 → 28.76 ms at p50 and 37.83 → 41.99 ms at p95. This second case had no repeated input to save. The extra map lookup and ordinary run-to-run variability remain. Neither experiment includes a production D1 network hop.

### Eligible connection queries

`pnpm mcp:bench:links` creates 10,002 active connections for one toolkit. The [test](../../apps/connections/test/mcp-visibility.test.ts) checks the visibility predicate, permitted provider and preferred link before timing. Four warm-ups precede 30 samples per method with the order reversed every round. The comparison loads full records and grant batches through the management API, then applies the policy in JavaScript. The production discovery query returns toolkit availability and the instant setting. Dispatch selects one eligible account with the basis for its use. Both use a single database statement.

| Visible links | Operation | Full records p50 ms | Full records p95 ms | Projected p50 ms | Projected p95 ms |
| ---: | --- | ---: | ---: | ---: | ---: |
| 2 | Discover | 59.04 | 83.99 | 0.46 | 0.57 |
| 2 | Select for execution | 61.63 | 69.43 | 0.36 | 0.59 |
| 10,002 | Discover | 64.72 | 78.64 | 8.18 | 10.65 |
| 10,002 | Select for execution | 65.19 | 79.48 | 7.31 | 8.83 |

Both plans used `connections_owner` and `grants_grantee` plus connection primary-key lookups. SQLite used temporary trees for grouping or ordering. The dense case shows that the database still processes many matching rows even though the number of returned rows is bounded. The comparison excludes any provider work, credential use, network transfer or policy evaluation by Govern.

### Product membership reads

`pnpm mcp:bench:product` compares two authorization callbacks on the [same SDK handler](../../e2e/test/mcp-access-load.test.ts). It traverses a complete catalog with a signed discovery credential, checks every candidate, and reads the responses over the in-process Fetch API. The test alternates order for 40 timed pairs after five warm-up pairs. A prepared lookup in a 10,001-row in-memory SQLite table returns the caller’s membership. Each method must return identical serialized pages, then an empty listing after removal.

| Tools | Pages | JSON bytes | Lookups per tool / per page strategies | Per-tool p50 / p95 ms | Per-page p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 202 | 3 | 118,562 | 208 / 3 | 3.658 / 7.289 | 3.325 / 7.489 |
| 500 | 5 | 293,006 | 516 / 5 | 6.423 / 7.743 | 5.763 / 6.856 |

The gain is a deterministic reduction in repeated queries. The 202-tool p95 went **up** in this sample. Each page still includes verification, encoding, parsing and per-tool decisions. The number of checks can exceed the number of unique tools because the product examines eight candidates at once and looks ahead before sending a cursor. There is no simulated network delay. The [decision](../adr/0101-mcp-request-access.md) describes when a fresh loader is appropriate.

### Immutable input schemas

`pnpm mcp:bench:static` renders and JSON-serializes the [actual listings](../../e2e/test/mcp-static.test.ts) with either a fresh draft 2020-12 input projection or reuse of frozen, already validated projections. It checks exact byte equality, fresh list and tool objects, and the identity of each reused input. Methods alternate order. The percentiles below describe 40 batch averages of 50 calls, after four warm-up batches per method.

| App | Definitions | Bytes | Rebuilt p50 ms | Rebuilt p95 ms | Reused p50 ms | Reused p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Drive | 21 | 13,109 | 0.440 | 0.506 | 0.026 | 0.029 |
| Cards | 4 | 2,202 | 0.071 | 0.078 | 0.006 | 0.008 |

A separate comparison with the preceding implementation's `listTools` produced the same bytes. The SHA-256 of the compact serialized listing in product order was `dedec14149339a39e0a21b345e9bd72dddb2a787ecf260653e632622fb909879` for Drive and `d48f11f58311988cf03ce11ea5844783c93087a39578a6d51a16285b0db08318` for Cards. The release record uses a different representation, canonical JSON in local-name order. These measurements exclude HTTP handling and the initial projection. Each product still filters by its own authority.

### Inspecting three Drive schemas

Run `pnpm mcp:bench:details`. The [comparison](../../e2e/test/mcp-products.test.ts) uses two independent local workspaces with their normal limits. In each, the same actor searches for `file` within Drive. Compare a search and three parallel descriptions with a single search using `includeSchemas: true`. For each round the test compares names, effects, inputs, outputs, scopes, principals, output labels and operation requirements. Three warm-up rounds precede 20 paired measurements per workspace. The order alternates. Each workspace receives 115 calls, including warm-ups, within the ordinary 120-call allowance.

| Successful inspection | Client requests | Live directory checks | Result bytes | p50 ms | p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Search and three descriptions | 4 | 4 | 8,036 | 8.72 | 33.74 |
| Search including schemas | 1 | 1 | 5,334 | 2.62 | 22.82 |

Sizes sum compact JSON of the response results including compatibility text. Both methods use already admitted metadata. Neither made product, exchange or policy requests during the timed samples. The numbers describe a small specific comparison. An ordinary search alone sends less data than a detailed one, and large definitions can still need separate description calls.

### Database access paths

[Isolated SQL comparison](../../apps/accounts/bench/directory.mjs) on SQLite 3.54.1 with `pnpm mcp:bench:directory`. This in-memory fixture uses 100,000 client records, including 99,000 unrelated native clients. A separate 100,000 installation rows include 50,000 active and 1,000 with reviews. It executes the same prepared statements before and after [migration 0020](../../apps/accounts/migrations/0020_mcp_directory.sql). All results must have the expected ids. Each pair is p50 / p95 in milliseconds across 40 samples after five warm-ups.

| Query | Before | After |
| --- | ---: | ---: |
| One software id | 4.896 / 5.682 | 0.002 / 0.003 |
| 25 software ids | 2.509 / 2.807 | 0.031 / 0.061 |
| Next 25 active installations with reviews | 0.221 / 0.267 | 0.042 / 0.049 |

The software id plans changed from full scans to indexed searches. The installation query already used an organization key. It now walks a partial index in app id order, skipping rows without reviews. The two indexes added 73,728 allocated bytes in this synthetic distribution and took 11.77 ms to construct. Index size and build time depend on key length, review density, storage and existing free pages. There is no D1 network, replication or concurrent write load in these timings.

### Lexical search

[Benchmark](../../apps/mcp/bench/search.mjs) compares the exhaustive baseline with bounded selection at `k = 8`. Eight queries include synonyms, multiple terms, argument names and a miss. Each is repeated ten times. New tool identities force cold indexing outside fixture creation. The warm run reuses the immutable metadata. A separate unique-description corpus reduces repetition and increases text length.

```sh
pnpm mcp:bench
pnpm mcp:bench --diverse
# When the trusted source revision is available locally
base="$(mktemp -d)"
git show 7b600ce:platform/apps/mcp/src/search.ts > "$base/search.ts"
node --expose-gc apps/mcp/bench/search.mjs --baseline "$base/search.ts"
node --expose-gc apps/mcp/bench/search.mjs --baseline "$base/search.ts" --diverse
```

Each pair is p50 / p95 in milliseconds. The prior column uses the exhaustive ranking at `7b600ce`. The cold column includes the new index cost. Warm columns use the same index.

| Corpus | Tools | Prior full sort | Cold top 8 | Warm full sort | Warm top 8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Templated | 100 | 0.607 / 0.919 | 0.449 / 1.196 | 0.026 / 0.086 | 0.014 / 0.031 |
| Templated | 1,000 | 5.880 / 7.406 | 2.264 / 8.135 | 0.345 / 2.375 | 0.071 / 0.126 |
| Templated | 10,000 | 61.500 / 92.740 | 25.735 / 52.586 | 6.101 / 12.648 | 1.611 / 3.860 |
| Unique | 100 | 0.876 / 1.161 | 0.478 / 0.942 | 0.025 / 0.068 | 0.014 / 0.029 |
| Unique | 1,000 | 7.753 / 10.202 | 4.825 / 12.506 | 0.350 / 0.763 | 0.094 / 0.201 |
| Unique | 10,000 | 82.872 / 99.716 | 55.608 / 94.062 | 7.718 / 16.607 | 1.336 / 2.475 |

Cold p95 was slower than the prior implementation in 3 of six cases. Sampling noise and allocation costs matter on first use. A warm speedup depends on repeated queries within the metadata lifetime.

Timing the full sort and bounded selector separately avoids attributing tokenization improvements to the heap algorithm. The [order and cost argument](../adr/0079-global-mcp.md#cost-and-order) specifies exactness **within a window**. Ten thousand synthetic entries are a CPU workload. Availability, installation and wire limits can produce smaller windows.

### Retained search index

Use a new process per measurement. The commands materialize 10,000 rows through JSON, warm the tokenizer, let the stack unwind, force collection and measure the change in V8 heap usage with the rows kept alive. The repeat column is the cumulative delta after all eight queries. Numbers are medians of three runs in MiB. They exclude the original fixtures, do not measure peak RSS and do not establish a Worker memory limit.

```sh
pnpm mcp:bench --heap
pnpm mcp:bench --heap --diverse
```

| Corpus | After first query | After repeats |
| --- | ---: | ---: |
| Templated | 3.96 | 3.96 |
| Unique | 8.66 | 8.66 |

In the implementation comparison, the earlier per-document argument copies and unshared words added approximately 5.7 MiB and 15.7 MiB respectively on the templated and unique corpora. The final design shares repeated schema fields and short words in long descriptions. These figures compare development variants within this branch. The upstream exhaustive scorer did not retain this index.

## Client evidence

The [client package matrix](../../integrations/mcp/README.md) links the host references and release procedure. A generated non-routable workspace was used for structural validation. No account was connected.

| Target | Observed check | Outstanding |
| --- | --- | --- |
| ChatGPT | Agent Plugins 1.0 standard fields and separate checks for the OpenAI OAuth extension, server URL and generated skills. The generic schema alone cannot validate the vendor extension. | OpenAI review, actual installation, production OAuth and policy UX |
| Claude Code and Grok CLI | Claude Code 2.1.358 strict directory validation on the compatible format. The CLI advises adding a marketplace installation line when published. | Claude and Grok end-user pilots, marketplace admission |
| Cursor and Grok Build | Official Cursor template validation of both layouts. Optional hook warning is expected. No hooks are shipped. | Actual editor, web agent and account connection |
| Gemini CLI | Extension validated with Gemini CLI 0.74.1 | Installation on the organization's supported CLI and OAuth flow |
| Portable, HTTP, stdio and xAI | Standard manifest fields, package integrity, transport tests, real MCP SDK HTTP and stdio, constrained remote-tool object | Host-specific sign-in, safe secret storage and provider behavior |

The [product guide](../adr/0135-mcp-product-guides.md) build carried five shared and eight optional skills across the seven profiles. The full non-routable fixture validated 138 source checksums and seven ZIP checksums and compared every archived file to its source. Claude Code checked both compatible directory formats and found all 13 names. The Cursor validator checked both editor layouts. Gemini validated the CLI extension. An independent schema run checked the standard and ChatGPT manifests. None of these tools published a package.

Both generations of official MCP client read the selected Drive document over HTTP and stdio. The modern Skills client also verified a release-pinned product entry over stdio. The SDK checks each selected kit entry against the actual file over a controlled HTTP transport. The offline console generated and verified an explicitly selected Drive and Research package at 390 and 1,440 CSS pixels in both themes.

Generated package checksums detect content drift. Authenticity requires a trusted release channel and independently obtained or signed digests. Rebuild the packages for the exact workspace and domain under operator control.

## Graph permissions

[Graph operation tests](../../packages/contracts/test/mcp-graph-limits.test.ts) fix the v1 order as cards, links, briefs, fitness. The low four bits of each input describe the first parent, then four for a second limit and four for a connection. A hexadecimal output digit records the actual evaluator result for that input. Compare also with a repeated and permuted chain. Run the evidence case with

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/contracts exec vitest run test/mcp-graph-limits.test.ts --reporter=verbose --silent=false
```

The `MCP_GRAPH_LIMITS` record has SHA-256 `353441693682964d5f485bc7fec627b85f9133d82a9e4612b67fa50d736e7694` using `json.dumps(record, sort_keys=True).encode()`. Pro checked the 4,096 operation sets as 16,384 individual decisions. Each read was enabled in 512 inputs and denied in 3,584. Its three corresponding bits determine all outcomes. Dropping any of those bits while retaining the other 11 merged inputs with different outcomes, giving 12 independent omission checks. This concerns the graph choices with other gates held open. Separate tests cover client denial, expiration, enrollment and the installed agent grant.

Each ordered pair of the 16 graph sets was compared at all six target kinds with and without a product grant, for 3,072 checks. The test oracle uses the two bitwise differences. Ordering claims here concern permission sets. The data returned by different graph tools can overlap. [ADR 0129](../adr/0129-mcp-graph-permissions.md) describes this limit.
## OAuth consent histories

[The Accounts test](../../apps/accounts/test/mcp-consent.test.ts) starts with each of the eight choices of `context:read`, `context:write` and `offline_access`, plus sign-in. It obtains a real gateway token for each initial choice. In a rolled-back database fixture it then applies every three-step sequence of choices, including repetitions. Each observation reads the actual issuer authority and the query that determines whether the earlier grant can still issue a token. The provider separately consumes each authorization code once.

| Observation | Allowed | Denied | Reference |
| --- | ---: | ---: | --- |
| Read survives | 256 | 3,840 | Present in all four sets |
| Write survives | 256 | 3,840 | Present in all four sets |
| Refresh scope survives on the old access token | 256 | 3,840 | Present in all four sets |
| Earlier authorization remains eligible for issuance | 125 | 3,971 | No permission was removed in any transition |

The final row describes whether the grant stayed open. Actually refreshing also requires a valid, unspent refresh token, `offline_access` and all other provider checks. A still-present scope on a previously issued access token does not allow issuing a replacement.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/accounts exec vitest run test/mcp-consent.test.ts -t '4,096' --reporter=verbose --silent=false
```

The resulting `MCP_CONSENT_HISTORIES` record contains only choice names and 4,096 hexadecimal digits. The index packs four three-bit inputs, earliest in the low bits. The low three output bits represent the surviving permissions. The high bit indicates that the grant remains open. An independent local check with the private `/pro` selection and challenge routines agreed on all 16,384 outcomes. For each permission, its four time coordinates suffice and removing any one loses information. Closing eligibility after any removal depends on all twelve coordinates. All 24 omission checks found a distinguishing pair. The expected counts follow directly. Each permission fixes four of twelve bits. Each of the three choices has five nondecreasing four-step sequences.

Separate tests cover revoking and reconnecting, the return to an earlier selection in another tab, changing a registration between review and write, a pending code, an old refresh after reapproval, a late refresh insert and failure of the audit write. The finite sweep is specific to the stated choices and path length. It does not cover arbitrary provider or host implementations, all schedules or production data sizes. See [the recurrence and assumptions](../adr/0130-mcp-consent.md).
## Sender proof checks

The [bundled deployment](../../e2e/test/mcp-workers.test.ts) registered an ES256 client, selected scopes through the real Accounts consent page, rotated refresh tokens and made an authorized Drive read. Two gateway instances received the same proof through their shared Durable Object namespace. The responses were 200 and 401. The client could not present that token as Bearer. These are local Workers and a synthetic account. Geography, storage durability during an outage and host support require separate staging evidence.

- [Accounts](../../apps/accounts/test/cimd.test.ts) served issuer metadata and verified request proofs before issuing and refreshing tokens. Missing proofs, another key and repeated proofs were refused. A refreshed metadata document could add the proof requirement and could not remove it.
- [Gateway storage](../../apps/mcp/test/proofs.test.ts) admitted a single claim out of 32 contenders and kept it reserved across object reconstruction. The signing-time checks covered −61, −60, 0, +5 and +6 seconds. Storage checks cover a stalled shard, a wrong reply, a 512-row sweep, a backlog and the boundary of the 90-second reservation.
- [End-to-end](../../e2e/test/mcp-dpop.test.ts) checks cover HTTP method, mount, origin, trailing slash, wrong access token, public versus private issuer routes, concurrent requests, workspace enforcement, stale client-count previews and an established connection whose registration changed. The browser test toggles the requirement without client-side script.
- [Policy comparison](../../packages/contracts/test/mcp-client-proof.test.ts) evaluates 128 client settings on 12 routes including missing context, unresolved pins, a stale callback and the same fingerprint under a different row. Including the unconfigured default gives 129² = 16,641 ordered transitions. Each transition agrees with explicit set differences. With `MCP_EVIDENCE=1` the test emits the 128 decision masks. The independent local analysis used `discovery.selection` and `authority.probes` on 1,536 observations, including 20 checks where dropping a necessary guard merges two distinct results. This result covers the stated finite model.
- The [SDK](../../packages/sdk/test/mcp-proof.test.ts) restored a protected pair, rejected mismatched keys and destinations, and made 24 concurrent requests with 24 distinct proofs and no Bearer fallback.
- The local D1 comparison through Accounts 0027 matched 80 migrations and 430 schema objects across 11 databases. The combined contract digest for this run was `sha256:2117fc240b87a62a5b6c8c45178737f33599d6c050ddfbdb4e937ba15fdfbfb8`. Regenerate for each release.

### Registration review cost

Run `pnpm mcp:bench:registrations`. The [fixture](../../apps/accounts/test/mcp-registration-scale.test.ts) installs the actual Accounts migrations in SQLite, inserts synthetic member × client consents, compares identical returned rows and checks the covering index plan. After four warm-ups it alternates the order of the prepared statements for 40 pairs. Reported milliseconds are p50 / p95 on local Node 24.22.3. Review fetches 12 registrations and one lookahead. Impact fetches at most 256 public proof-mode bits and one lookahead. The baseline uses `DISTINCT`, and the new query seeks the next client ID after each distinct registration. No extra index or summary table is needed.

| Members × registrations | MCP fraction | Review baseline | Review seek | Impact baseline | Impact seek |
| --- | ---: | ---: | ---: | ---: | ---: |
| 10,000 × 10 | 100% | 20.705 / 25.218 | 0.122 / 1.558 | 8.371 / 11.402 | 0.088 / 0.157 |
| 500 × 200 | 10% | 11.193 / 15.633 | 0.365 / 0.591 | 7.332 / 8.882 | 0.529 / 0.670 |
| 1 × 4,000 | 100% | 0.985 / 3.945 | 0.037 / 0.102 | 2.826 / 4.972 | 0.492 / 0.837 |
| 1 × 4,000 | 10% | 0.532 / 1.969 | 0.105 / 0.890 | 2.419 / 4.799 | 2.452 / 5.183 |

The shared cases benefit most. The sparse impact case has a small regression. A workspace with many unrelated clients still pays a seek for each distinct client up to the last match. The result count is bounded independently of that work. Both statements are administrative reads. The grant path pays neither cost. Measure remote D1 queries, read charges and end-to-end page latency separately.
## Interactive host checks

The [SDK tests](../../packages/sdk/test/mcp-oauth.test.ts) cover a mounted URL, fixed metadata endpoints, proof-bound registration, fresh state, nonce, PKCE and keys, wrong destinations, invalid responses, the 128 KiB limit and cancellation of unresponsive injected dependencies. The [consumer smoke test](../../../.github/scripts/consumer-smoke.sh) installs packed artifacts into a fresh project and exercises the published signer and interactive entry points.

The [integration test](../../e2e/test/mcp-oauth-client.test.ts) uses real local Accounts handlers, OAuth provider, SQLite, signed tokens and gateway checks. The clock advances in one test. Four simultaneous lists 30 seconds before expiry share one refresh. A session without refresh consent sends nothing after expiry. A separate twelve-caller explicit renewal burst also performs one exchange. Closing during a rotation stops pending calls and revokes the new credential. The test checks for a remaining live row. A lost rotation response ends the session.

Both official TypeScript MCP clients use the in-memory HTTP transport and the separately compiled Node program. The latter runs in child processes with a synthetic local network and consent fixture. The initial 2.6.0 auto-negotiation trial made an extra sign-in for its disposable discovery process. After moving static negotiation into the local host, the two accepted processes and one refusal produce one registration, three browser callbacks, two exchanges and two revocations. The three sign-ins use distinct states and key thumbprints. The profile remains unchanged. A local discovery probe makes zero network and browser calls.

Run `pnpm mcp:clients:test` for the [standalone checks](../../integrations/mcp/test/stdio.test.mjs) and `pnpm --filter @admetos/e2e exec vitest run test/mcp-oauth-client.test.ts` for the integration. A localhost test does not establish OS launcher compatibility, approval by a hosted client, production routing, issuer registration eligibility or a guarantee of revocation on forced process exit.
## Key comparison

The [history test](../../apps/accounts/test/mcp-key-recheck.test.ts) compares actual SQLite claims and audit rows for two redemptions starting with the same key, membership and successful use. Its ten independently varied conditions cover disappearance of the key, an ambiguous membership, revocation, expiry, version change, unverified account, scope narrowing, role, organization name and team. Across 1,024 cases, 16 succeeded, 240 wrote a known-key refusal and 768 had no unique identity to attribute. Only the unchanged case used the direct comparison. Every claim and audit outcome agreed with a fresh read. The [issuer tests](../../apps/accounts/test/access-keys.test.ts) separately exercise prefix collisions, changed fields, concurrent uses and loss of the write acknowledgement.

An independent local checker compared the seven outcomes in each history with a second specification. It checked all 7,168 decisions and identified a pair of rows with conflicting outcomes for each of 46 omitted required inputs. The audit observation used two inputs, acceptance six, a successful comparison ten and the four changed-claim observations seven each. The decision analyzer accepts up to eight axes. For comparison success it checked two complementary slices, with excluded bits held at zero. Full-table consistency and omission checks used all ten axes. These observations concern this finite grid. Other mutations or interleavings need their own evidence.

Run `pnpm mcp:bench:keys` for the [compiled comparison](../../e2e/test/mcp-key-load.test.ts). Two local Accounts Workers share a D1 database. Their only configuration difference is the key setting. Eight warm-up pairs precede 160 pairs with stable membership. In a further 64 pairs a workspace name changes before every pair, outside both timers. Issuer order alternates. The clock measures the token request and response. Signature verification, ID uniqueness and claim comparisons follow outside the timer. Each successful run requires 464 unique tokens, 464 matching audit entries and two refusals after revocation.

### Paired key timings

| Pass | Record | Ordinary p50 / p95 ms | Compare p50 / p95 ms | Median paired saving, ms | Faster pairs |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | Stable | 7.938 / 12.389 | 7.271 / 11.468 | 0.689 | 124 of 160 |
| 1 | Changed | 7.895 / 14.015 | 8.756 / 14.460 | -0.646 | 17 of 64 |
| 2 | Stable | 8.300 / 11.650 | 7.575 / 10.136 | 0.565 | 110 of 160 |
| 2 | Changed | 7.274 / 11.622 | 8.255 / 11.683 | -0.887 | 14 of 64 |
| 3 | Stable | 8.632 / 13.545 | 7.796 / 12.289 | 0.748 | 124 of 160 |
| 3 | Changed | 7.951 / 11.999 | 9.344 / 14.495 | -1.201 | 9 of 64 |

The [statement count](../adr/0133-mcp-key-comparison.md#why-a-match-is-sufficient) goes from four to three on a hit and to five on a stale comparison followed by success. The changed phase deliberately forces the second case. A negative paired saving means that the ordinary mode was faster. Reproduce the actual mix on the target system before selecting a policy. These are isolated issuer requests. They exclude gateway, policy and product calls.

## Public issuer key comparison

The [guard test](../../apps/accounts/test/mcp-public-key.test.ts) exercises the real primary SQL statement on a disposable issuer. It checks every combination of principal, key id, active status, algorithm, stored curve, public key type, public curve, x, y and field set. Exactly one of 1,024 combinations confirms the proposed public key. Confirmation alone supplies no authority.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/accounts exec vitest run test/mcp-public-key.test.ts --silent=false --reporter=verbose
pnpm mcp:bench:authority
pnpm mcp:bench:issuer
```

An independent finite table analysis found a counterexample for each omitted condition. The `MCP_ISSUER_GUARD` record has SHA-256 `453c6129802a8311a8f4cb9b71a3ba5ddbf79e5520fe2e87d233a1470c52fc46` under `json.dumps(record, sort_keys=True)`. The [authority tests](../../apps/accounts/test/mcp.test.ts) cover ordinary rotation, immediate retirement, live consent, membership change and concurrent subjects against the same instance. Both read and compare modes run the rotation test.

The [paired Worker test](../../e2e/test/mcp-public-load.test.ts) compares two instances against the same local D1 data, each reached through `McpIssuer`. A disposable member has `drive:read` through a key. The test creates the issuer key inside workerd, checks identical authorized names, verifies each signed product grant independently and checks the 336 exchange records. Each case alternates first position, uses eight warmup pairs and records 160 further pairs. A normal rotation permits the previous key. After early retirement both exchanges and both catalog reads refuse it.

### Paired issuer timings

| Pass | Operation | Separate JWKS p50 / p95 ms | Live comparison p50 / p95 ms | Median paired saving, ms | Faster pairs |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | One app | 4.583 / 7.166 | 3.636 / 5.219 | 0.926 | 150 of 160 |
| 1 | Catalog | 4.549 / 7.787 | 3.706 / 5.791 | 0.825 | 145 of 160 |
| 1 | Exchange | 9.258 / 13.721 | 8.281 / 11.970 | 0.889 | 124 of 160 |
| 2 | One app | 5.910 / 8.978 | 4.702 / 6.796 | 1.115 | 146 of 160 |
| 2 | Catalog | 5.540 / 9.092 | 4.663 / 7.108 | 0.859 | 144 of 160 |
| 2 | Exchange | 10.707 / 16.520 | 10.221 / 17.166 | 0.597 | 103 of 160 |
| 3 | One app | 5.914 / 9.453 | 4.938 / 8.721 | 1.008 | 139 of 160 |
| 3 | Catalog | 5.794 / 9.205 | 5.008 / 8.760 | 0.836 | 128 of 160 |
| 3 | Exchange | 10.218 / 16.356 | 9.395 / 14.571 | 0.717 | 121 of 160 |

Each saving is the median of within-pair differences. A difference between two percentile columns estimates a separate quantity. These timings include the local test binding and driver, with one installed Drive product. They exclude product execution, and a real region's database distance can change both the cost and the variance. Keep the [rollout switch](../runbooks/mcp.md#issuer-verification-rollout) available.

## Product command stores

[ADR 0139](../adr/0139-mcp-command-stores.md) defines the common register. [Reproduction steps](mcp.md#product-command-stores) distinguish the local engines, the test library and the optional native binaries. No production store, account or business effect was involved.

| Store | Observed locally | Remaining qualification |
| --- | --- | --- |
| [D1](../../e2e/test/mcp-workers.test.ts) | The Drive D1 binding in workerd and the [separate SQLite harness](../../e2e/test/mcp-products.test.ts) passed both checks. | Test regional failover, a restored primary and sustained contention in the assigned account. |
| [PostgreSQL](../../packages/conformance/test/mcp-postgres.test.ts) | Engines 16.16, 17.12 and 18.7 with node-postgres 8.23.1 passed both checks. Restricted roles could not reopen completed records, backdate a completion, change a digest or delete a pending or recent command. The maintenance job removed 1,001 old completions in batches of 1,000 and 1. | Verify the selected product driver, pool mode, role inheritance, TLS, statement timeouts and failover durability. |
| [Convex](../../packages/conformance/test/mcp-convex-backend.test.ts) | The official 21 December 2026 local backend, CLI 1.52.0 and a generated internal action passed both checks. The [library test](../../packages/conformance/test/mcp-convex.test.ts) separately checked duplicate documents and retirement of a completed row with unresolved rows present. The packed template also compiled and ran against a fresh local deployment. | Confirm index rollout, transaction limits, internal access and provider retry settings on the product deployment. |

`verifyMcpCommands` observed one winner in an eight-way reservation race, a single accepted completion, conflicting inputs, tenant isolation, a second mixed-input race and a fresh reader. Eleven observations agreed. The [SDK driver tests](../../packages/sdk/test/mcp-commands.test.ts) also exercised malformed receipts and lost replies before and after commit. A successful return from the storage driver must mean durable acceptance.

`verifyMcpCommandOrder` ran a separate 14-call sequence overlapping claims for two inputs, completions and reads. An independent replay counted compatible serial orders for each sampled history. In one run it found 72,576 for local D1, 22,248 for SQLite, 5,952 for PostgreSQL, 3,960 for native Convex and 46,656 for the library fixture. The count varies with timing. Only the existence of a legal order matters. These are counts of explanations for observed replies, not extra transactions or evidence of throughput.

[The finite oracle](../../packages/conformance/test/mcp-command-order.test.ts) enumerates all 15 interval shapes for three calls in invocation order and 17 action/reply pairs at each position. The optimized search and a separate brute-force replay agreed on all `15 × 17³ = 73,695` histories. They accepted 3,787. The packed acceptance vector's SHA-256 is `fb13f4d20b16fe394b4dd0df574d2e143d57e9aa2188e21f0b5cc22ca7fdfba6`. A separate Python enumerator generated legal replies from forward executions, recovering exactly this vector. Pro's selection and authority checks found witnesses for each of the three precedence facts, the three input slots and the three responses. With any one of those facts omitted, two observed histories could require different verdicts. The exhaustive analysis covers this three-call domain. The larger live histories are samples.

## Python product reads

[ADR 0140](../adr/0140-mcp-python-products.md) adds a product-side ASGI read profile. The rc2 wheel passed 15 [Python tests](../../integrations/mcp/python/tests/test_product.py) under CPython 3.11.18, 3.12.14 and 3.13.5. Sixteen concurrent test principals used one public-key load and kept independent decisions. A changed grant between list pages took effect without a process restart. The tests cover expiry, key invalidation mid-refresh, header and method checks, cancellation, bounds, strict projections and the example.

The [gateway test](../../e2e/test/mcp-python.test.ts) staged the exported catalog, registered and installed it in local Accounts and issued distinct person and agent grants. On each interpreter there were ten live product permission lookups, three authorized executions including one fixed argument call, two record denials, one subsequent revocation and two rejections before any product ACL lookup for changed parameters or receipt. The product returned two raw definitions for the owner and one for the agent. After an exact selection was applied to the same owner key the raw listing contained only the dotted name `note.get`. Both declarations used `context:read`. Sixty-four input vectors matched TypeScript's call digest on each interpreter, including UTF-16 key ordering, composed and decomposed strings, exponent formatting, the interoperable integer boundary and receipt presence.

These are synthetic ASGI and gateway observations. They exclude deployed TLS, production key publication, a real product repository and provider access. The Python profile carries no approval, mutation or spend capability. [Reproduce the check](mcp.md#python-product-reads).

The [personal credential tests](../adr/0141-mcp-key-redaction.md) cover all-letter key bodies as well as the shared prefix list. Application fields, unknown credentials and transformations outside the tested forms still need a product data review.
## Signed product list selection

[ADR 0142](../adr/0142-mcp-list-selection.md) adds a second name check at the product. The [Accounts test](../../apps/accounts/test/mcp.test.ts) compares the verified single and grouped tokens for a person and an agent. The [TypeScript tests](../../packages/sdk/test/mcp.test.ts) exercise typed handlers and an existing provider. The [Python gateway fixture](../../e2e/test/mcp-python.test.ts) records the reply before gateway filtering.

| Product | Original scope and role cases | Complementary lists | Required refusals | HTTP requests |
| --- | ---: | ---: | ---: | ---: |
| Billing | 3 | 4 | 4 | 11 |
| Candor | 4 | 8 | 8 | 20 |
| Cards | 4 | 6 | 8 | 18 |
| Collab | 6 | 8 | 12 | 26 |
| Connections | 2 | 4 | 4 | 10 |
| Drive | 6 | 12 | 12 | 30 |
| Messaging | 3 | 4 | 6 | 13 |
| Research | 7 | 10 | 14 | 31 |
| **Total** | **35** | **56** | **68** | **159** |

Every complementary view fit on one page here. The [discovery checker](../../packages/conformance/src/mcp-discovery.ts) repeats both partitions for each case with at least two visible names. For every nonempty case it challenges missing and mismatched catalog claims. No tool action runs. The [negative fixtures](../../packages/conformance/test/mcp-discovery.test.ts) also reject stale data, a list returned on an authentication refusal and unrelated errors.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/contracts exec vitest run test/mcp-list-selection.test.ts --reporter=verbose --silent=false
MCP_EVIDENCE=1 pnpm --filter @admetos/e2e exec vitest run test/mcp-discovery.test.ts --reporter=verbose --silent=false
```

The [codec tests](../../packages/contracts/test/mcp-list-selection.test.ts) check each allowed catalog length from 1 through 500, including the final bit. For sizes 1 through 12 they encode and recover all 8,178 nonempty subsets with reversed registration and selection order. A separate Python implementation took the emitted `MCP_SELECTION_GRID`, represented every nonzero mask as a little-endian unsigned integer in `ceil(n/8)` bytes and compared the unpadded Base64url string at each position. The SHA-256 digest of `json.dumps(series, sort_keys=True)` in UTF-8 was `a33cd6119fb778c9de6760590faa185976383a5e6275a114570e8fff28cd2aa9`.

Pro's selection and authority checks confirmed 77 witnesses, one for each position at sizes 2 to 12. The full set and the set missing just that position require different results but become indistinguishable if the position is dropped. For size one only one nonempty set is possible. This finite check addresses name encoding. It cannot establish live user eligibility, prevent catalog drift or prove an implementation correct at every input.

## Grouped discovery at the issuer

The [group tests](../../apps/accounts/test/mcp.test.ts) exercise the production token endpoint, ES256 signatures, a live SQLite authority query and the authenticated private binding context. One agent and one person requested distinct name selections under the same scope. Each JWT was verified against its target audience. The size of the envelope containing the signed tokens was unchanged for matching fixture cases.

| Products requested and approved | Previous prepared statements | Current prepared statements | Signing key reads now | Audit inserts now | Distinct audit events |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 6 | 4 | 1 | 1 | 2 |
| 3 | 8 | 4 | 1 | 1 | 3 |
| 4 | 10 | 4 | 1 | 1 | 4 |
| 5 | 12 | 4 | 1 | 1 | 5 |
| 6 | 14 | 4 | 1 | 1 | 6 |

This is a warm caller comparison with a pre-existing signing key and no provider rotation during a group. The six-product change eliminates ten of fourteen statements, 71.4%. It keeps all signatures and audit events. The [decision](../adr/0143-mcp-discovery-work.md) explains work that still grows with product count. The statement reduction cannot be read as a latency improvement of the same percentage.

```sh
pnpm mcp:bench:batch
MCP_EVIDENCE=1 pnpm --filter @admetos/accounts exec vitest run test/mcp.test.ts \
  -t 'keeps every current subset' --reporter=verbose --silent=false
```

Across all 64 current subsets of the same six requests, each row of `MCP_BATCH_SUBSETS` contains the issued mask, the successful audit mask and the prepared statement count. In order, both masks equal the row index. The empty wave takes three statements and each other wave takes four. Pro's decision check found all six inputs necessary for deciding whether to sign any JWT. A single allowed application and the empty mask witness each difference. The SHA-256 of `json.dumps(rows, sort_keys=True)` encoded as UTF-8 was `fa195c0a6995bfa1ae4dcb2cf9fd427f1cf95bc938235ad3296ca146821ce52d`.

The tests also rotate the active signing key between exchanges, distinguish a failure before subject verification from a failure during signing, abort the middle audit row, detect a missing insertion and expire a reply while waiting on storage. These use injected local failures. Rehearse real D1 and provider conditions in [staging](../runbooks/mcp.md#grouped-discovery-at-the-issuer).

### Group timing by number of products

On Node 24.22.3, eight isolated runs alternated the earlier path (A) and current issuer (B) in the order A B B A B A A B. Each process exercised the same authorized local fixture. It made a checked request, then three warmups and 32 timed requests at each group size per actor. These are nearest-rank percentiles of the pooled 128 observations per version and cell. Each timer covers the private token request through receipt of the envelope. Signature verification by the test, product calls and network transit are outside the interval.

| Subject | Products | Previous p50 / p95 ms | Current p50 / p95 ms | Lower current median in paired runs |
| --- | ---: | ---: | ---: | ---: |
| Person | 2 | 4.718 / 7.698 | 4.083 / 8.818 | 3 of 4 |
| Person | 3 | 5.257 / 11.903 | 4.649 / 11.112 | 4 of 4 |
| Person | 4 | 6.069 / 12.174 | 4.743 / 7.530 | 4 of 4 |
| Person | 5 | 6.603 / 11.987 | 4.708 / 6.350 | 4 of 4 |
| Person | 6 | 7.181 / 12.842 | 5.136 / 7.818 | 4 of 4 |
| Agent | 2 | 6.239 / 11.750 | 5.973 / 10.117 | 2 of 4 |
| Agent | 3 | 6.562 / 15.775 | 6.638 / 11.939 | 2 of 4 |
| Agent | 4 | 6.543 / 11.507 | 4.818 / 6.524 | 4 of 4 |
| Agent | 5 | 7.271 / 12.210 | 4.834 / 6.906 | 4 of 4 |
| Agent | 6 | 6.845 / 13.958 | 4.755 / 9.242 | 4 of 4 |

Pair each run with its neighbor, reversing the version order in the middle two pairs. Run `pnpm mcp:bench:batch` to repeat the current path. The earlier implementation performed a separate library key lookup and SQL audit write per product. Small wall-time differences are sensitive to runtime warmup, CPU sharing and process variation. The SQL counts above are the regression budget. This experiment gives no bound on remote D1 latency.

## Product guide reproduction

The [compiler tests](../../packages/conformance/test/mcp-guide.test.ts) use one reviewed read policy and a human workflow including multibyte text. Each synthetic tool has a distinct name. The last case uses long names. From `platform` run `MCP_EVIDENCE=1 pnpm --filter @admetos/conformance exec vitest run test/mcp-guide.test.ts --silent=false` and inspect the `MCP_GUIDE` lines.

| Declarations | Layout | Total UTF-8 bytes | What is preserved |
| --- | --- | --- | --- |
| 1 | Table | 636 | Complete policy row |
| 202 | Grouped | 4,015 | Every name and shared displayed columns |
| 500 | Summary | 655 | Counts and directions to check live definitions |

The 16,384-byte boundary uses encoded bytes. A different human workflow or number of distinct policy columns changes where each layout fits. Reversing the input and listing order preserved these outputs. A description-only change preserved file bytes and changed the review ID. Two tools with different person roles stayed in different groups.

The new compiler reconstructed all eight checked-in product files without changing a byte. Together with five common guides the Worker has 51,168 bytes of raw Markdown. The files are read on demand. The [client checks](../../integrations/mcp/test/guide-registry.test.mjs) reject an unlisted app, an edited file of the same size, stale authority, a changed listing and an unrecognized layout. The [package check](../../../.github/scripts/consumer-smoke.sh) installs the tarballs in an empty project, prepares and reproduces a Notes guide through the CLI and independently checks the file digest.

The [offline browser test](../../integrations/mcp/test/console.test.mjs) exercised the complete candidate and a one-read pilot in 390 px and 1,440 px Chromium windows in both color schemes. The pilot guide omitted the deferred write. The downloaded file and independent review record matched. A wrong review ID and an edited final byte each failed comparison. Editing the tool selection cleared the prior review. With a local template the test also checked invalid text, oversize, unknown tool, file reset and exclusion of a private extension and a provider description. The builder included all eight review IDs and omitted all 125 definition digests. These checks do not verify the accuracy of human-written instructions. Follow [the release procedure](../specs/mcp-product-guide.md#reproduce-and-publish-instructions).

## Field comparisons in search

The [decision and proof](../adr/0145-mcp-search-filter.md) concern the lexical scorer. No model, remote call, permission change, query cache or alternate discovery path was used. These experiments measure CPU on a local host. The live gateway receives a bounded window of authorized products. The largest generated catalogs are stress inputs to a pure function.

### Measurements independent of a clock

The [fixture check](../../e2e/test/mcp-ranking.test.ts) uses all eight product listings together for a release test. It exercises 40 ordinary examples, three long queries and 16 constructed misses. It compared 7,375 scores over 125 entries against the [literal scoring oracle](../../apps/mcp/test/search-reference.ts), including all 1,059 results on 174 pages of up to eight. The oracle shares the tokenizer. Its boundaries, reference scores and all single, double and triple combinations of ASCII letters and digits after case folding are also covered in [the unit tests](../../apps/mcp/test/search.test.ts). In a separate check the legacy implementation and the selected scorer agreed on ordered scores over 41,600 generated documents.

The table counts calls to literal membership checks on the **first** page of each query. A term repeated within one query contributes once. Calls that subsequently test prefixes do not get a second count. Reconstructing the counts from token sets and instrumenting a separate copy of the scorer gave the same figures on the built-in definitions. There are 90,500 possible probes before any filtering.

| Filter on the 125 definitions | Name | Description and titles | App | Arguments | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Previous initial | 3,971 | 10,111 | 12,817 | 12,817 | 39,716 |
| Per-field prefix bucket | 2,087 | 6,578 | 1,001 | 1,729 | 11,395 |
| Both tests per field | 600 | 3,909 | 731 | 601 | 5,841 |

That is an 85.3% reduction in probes compared with the previous version. The corresponding direct counts on the shared [eight generated queries](../../apps/mcp/bench/catalog.mjs) were 147,183 → 100,651 → 49,086 for 10,000 templated definitions and 208,621 → 148,741 → 78,601 for 10,000 distinct descriptions. For the latter, **description probes alone** went 62,405 → 88,272 → 49,970. This intermediate regression prompted the second comparison below.

### Selection under a regression limit

[All recorded per-process medians](mcp-search-trials.json) use integer nanoseconds. Every row starts with a workload and run number, followed by one measurement per named column. An independent [JavaScript replay](../../integrations/mcp/test/references.test.mjs) reproduces the finite decision made with Pro. For each row use the fastest measurement as denominator and round each ratio times 10,000 to the nearest integer. Subtract 10,000 to obtain regret in basis points. Reject a candidate if the same calculation against the previous implementation exceeds 1,500 on **any** row. Among the remaining candidates choose the smallest worst regret, with a ceiling of 2,500. The reference in the regret calculation includes candidates disqualified on other rows. The oracle and generated comparisons are prerequisites.

| Experiment | Cases | Implementations | Selected | Worst regret |
| --- | ---: | ---: | --- | ---: |
| Prefixes | 6 runs × 5 profiles | 11 | `mix` | 2,438 bp |
| Combined | 4 runs × 7 profiles | 12 | `dualFields` | 2,353 bp |

A bit index always uses the low five bits unless indicated otherwise. Let `a,b,c` be the first code units of the normalized word. A trigram uses just `a` for words shorter than three unless indicated otherwise. An additive trigram uses `a + 7b + 13c` and the mixed trigram uses `31a XOR 7b XOR c`. The bigram uses `a + 7b` when there are at least two characters. Alternatives used the original full comparison after a positive mask.

* In the first trial `initial` is the previous implementation. `fields` gives the app and arguments separate initial masks. `prefix` substitutes the additive trigram for the initial in the original layout. `add`, `two`, `mix` and `short` use per-field masks with the additive trigram, bigram, mixed trigram and zero-padded additive trigram respectively. `dual` uses the initial and additive trigram in two 16-bit halves. `fieldsNoUnion` and `addNoUnion` remove the preliminary document check. `repeat` also tries reusing the most recent identical text field score within a query on top of `add`.
* The follow-up retains `initial` and `mix`. `textBoth`, `nameText` and `dualAll` add an independent initial mask to the text, then text and name, then every field. `textInitial` tests the initial alone for text after the document check. `dualFields` removes the document check from `dualAll`. `leadFirst` and `leadText` try reversing the order of tests in `dualAll` and `textBoth`. `dualAdd` and `dualTwo` use additive trigrams and bigrams in `dualAll`. `lazyText` defers building the initial mask of `textBoth`.

A run rotated and reversed the order of the candidates across batches. A warm sample was the average time per first-page query in one batch. One batch has 12 passes over the 40 ordinary queries on the release fixture, one over them on the 2,000-entry expansion, two over the misses or long queries on that expansion or one over the eight examples on a 10,000-entry catalog. The expansion cycles through actual schemas, varying names, text and app across 67 synthetic owners. Cold samples use a newly parsed copy of the release fixture for each search, excluding JSON parsing. The first trial used eight warm batches per case and 30 cold samples. The second used ten warm batches per case and 42 cold samples and added the two 10,000-entry cases.

### Independent rerun and controls

The second trial and a fresh process comparison on Node 24.22.3 are below. All durations are **microseconds per query**. Trial columns are medians of the four process medians. Trial change is the median of the four within-process percentage changes. Independent columns use eight process medians each. Independent change and the control column use the ratio of those aggregate medians minus one. A negative value means a shorter time.

| Profile | Trial prior | Trial selected | Trial change | Separate prior | Separate selected | Separate change | Same-code control |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| release | 23.32 | 14.54 | -39.3% | 21.20 | 14.43 | -31.9% | -0.9% |
| larger | 413.26 | 266.44 | -35.8% | 319.55 | 203.86 | -36.2% | -1.9% |
| miss | 360.19 | 237.38 | -34.2% | 262.39 | 172.77 | -34.2% | -0.7% |
| long | 4,366.23 | 2,354.28 | -45.0% | 4,149.15 | 2,153.25 | -48.1% | +0.9% |
| templated | 1,363.80 | 1,128.02 | -16.5% | 1,079.03 | 824.57 | -23.6% | -2.3% |
| unique | 2,014.39 | 1,625.47 | -17.0% | 1,625.87 | 1,095.57 | -32.6% | +2.9% |
| cold | 810.46 | 872.81 | +7.5% | 821.96 | 844.31 | +2.7% | -3.9% |

An initial method alternated two modules inside the same process. With the same code in both positions the 10,000-row warm medians could differ by over 50% even after symmetric warmup. We discarded that method for independent confirmation. With fresh processes the measured warm reductions were larger than the corresponding shifts between identical copies in this run. Other exploratory runs on fresh processes showed cold shifts up to 15% between identical copies. Allow for a modest cold penalty. These local samples cannot establish a general bound on latency.

The independent [runner](../../apps/mcp/bench/profile.mjs) loads one implementation per process. It checks the same digest of first-page names, scores, totals and continuation flags plus a count over timed calls. It warms each profile for three batches, requests garbage collection outside timing, then takes 12 warm samples or 42 cold samples. For each pair of commands below, A is the supplied file and B is the current source. The order per command is A B B A B A A B. In [the raw records](mcp-search-trials.json) each independent row starts with comparison kind, series number, run position and implementation slot, followed by medians in the listed profile order. The `control` rows have the selected code in both slots. The SHA-256 of that source identifies the version used for this measurement. Timing does not gate CI.

```sh
# Run from platform. Without a baseline this samples the current scorer four times.
pnpm mcp:bench:ranking
# Use only a trusted local source. Supplying a module executes its code.
base="$(mktemp -d)"
git show 2695975:platform/apps/mcp/src/search.ts > "$base/before.ts"
cp apps/mcp/src/search.ts "$base/control.ts"
for series in 1 2
do
  MCP_RANK_BASELINE="$base/before.ts" pnpm mcp:bench:ranking
  MCP_RANK_BASELINE="$base/control.ts" pnpm mcp:bench:ranking
done
```

Separate six-process heap checks per implementation and corpus measured retained index growth after repeating the first query. Median growth changed from 3.948 to 3.946 MiB for 10,000 templated descriptions and from 8.574 to 8.652 MiB for unique descriptions. See [the retained heap procedure](#retained-search-index). These observations cover the index in isolation. For a deployment decision use the authenticated request and bundled Worker measurements too.

## Offline discovery practice

The [practice builder](../../integrations/mcp/practice/build.mjs) reconstructs the selected first-party service releases from [the listing fixtures](../../e2e/test/mcp-fixtures.ts) and verifies their pins. The [standalone test](../../e2e/test/mcp-practice.test.ts) builds into a fresh directory and checks the release ids and the six file checksums before driving the program over stdio. A change in the registration digest, listing digest, uniqueness of a pin or coverage of the service registry failed admission.

| Sample selection | All effects | Read definitions |
| --- | ---: | ---: |
| Member | 110 | 51 |
| Administrator | 121 | 54 |
| Owner | 121 | 54 |
| Agent | 113 | 51 |

A legacy client opened a one-name selection, searched with schemas and fetched the selected definition. The stateless client negotiated `2026-07-28`, traversed every application for each role in pages of 11 and compared the complete set of names to the generated inventory. All 125 distinct definitions were inspected across the four roles. The server refused live product methods, status fields, role changes in tool arguments and use of an unavailable name. Unknown and duplicate selections failed startup. The two tools have separate practice names. They return sample metadata only.

On Linux, separate frozen checkouts using Node 22.24.0 and 24.22.3 produced identical bytes for all seven files. The standalone program was 752,365 bytes, SHA-256 `4972438ea5c615f76f77543bf977b82fc85045533ebdb9ef576a99847914019d`. The five tests passed in both environments. These values identify this build. Recompute the digest after any release change, including a change to an embedded guide or the build toolchain.

The numbers above assume the maximum declared scopes and recorded service fixtures. The [authenticated path](#authorized-request-path) uses a specific installation, connection, agent and signed grants. It returns fewer names. Neither result predicts a specific hosted workspace. The package contains **all** first-party fixture definitions and must be treated accordingly. See [the build and use instructions](../../integrations/mcp/practice/README.md).

```sh
pnpm --filter @admetos/e2e exec vitest run test/mcp-practice.test.ts
out="$(mktemp -d)"
pnpm mcp:practice --out "$out/practice"
node "$out/practice/admetos-practice.mjs" --role agent --reads --summary
```

## Build reproduction

Local Linux checks on 27 December 2026. See [the commands and boundaries](../runbooks/mcp.md#build-materials) and [the decision record](../adr/0147-mcp-build-materials.md). All hashes in this section use SHA-256. Reproduce them from the same inputs before comparing.

Separate frozen checkouts on Node 22.24.0 and 24.22.3, pnpm 10.28.0 and Wrangler 4.171.0 produced the same bytes for the three packaged projects and the Worker inventory. Each Node version passed the [empty consumer installation](../../../.github/scripts/consumer-smoke.sh) and the [local Worker test](../../e2e/test/mcp-workers.test.ts). The second Worker run required the first digest. The [inventory builder](../../e2e/workerd/components.mjs) measured each bundle before and after execution.

| Artifact | Digest |
| --- | --- |
| Worker inventory, CycloneDX 1.6 | `8c0573362f1316ac324f3f0073323c26044737b619ee49a5bc18609c399d3455` |
| `admetos-contracts-0.9.0-rc.1.tgz` | `99727323686ca06460e5301a48d0a495dd59277fcaea8116317543d017547157` |
| `admetos-sdk-0.9.0-rc.1.tgz` | `b057b41178dbdc27f58205703dcc630c4ee1dd12c6ff2caace31ff90abf4b051` |
| `admetos-conformance-0.9.0-rc.1.tgz` | `4f5b438dbf199394aca1dd14f13806ac7a124c26c3c94d5349f35619536ff166` |
| `admetos_mcp-0.9.0rc1-py3-none-any.whl` | `caae8107ae5178d9ee04756826c43dad10b3d8eeae1e913c9e0785665f10736f` |

The [workspace launcher checks](mcp.md#package-testing) cover a distinct path. A clean install originally changed the mode of the TypeScript bin. Running the compiled entry directly inside a workspace also failed because the SDK still exported TypeScript. An executable workspace launcher now loads the CLI from the trusted source tree. Both Node versions checked it from a separate working directory. In the conformance tarball only the development dependency metadata changed. The compiled bin and runtime dependencies are unchanged.

The frozen lockfile change also changed two pnpm directory identifiers embedded in the Accounts bundle, across 247 lines. Comparing the two files after substituting those identifiers gave identical bytes. All other Worker file digests, contributor edges and byte counts stayed the same. The inventory still records the exact new digest of Accounts and the lockfile.

The graph has 11 JavaScript files and 39 contributing packages, 14 from the workspace and 25 installed dependencies. Each file lists the packages with positive output bytes. Counts per Worker overlap. The remainder of 236,407 bytes includes bundler overhead. Sizes are uncompressed.

| Worker | File bytes | Bytes attributed by esbuild | Contributors |
| --- | ---: | ---: | ---: |
| Accounts | 4,424,200 | 4,326,260 | 21 |
| Billing | 1,154,292 | 1,142,340 | 6 |
| Candor | 2,335,144 | 2,304,467 | 11 |
| Cards | 1,113,589 | 1,101,797 | 6 |
| Collab | 1,276,247 | 1,263,916 | 8 |
| Connections | 1,222,378 | 1,210,325 | 6 |
| Drive | 1,288,311 | 1,276,322 | 6 |
| Events | 1,207,808 | 1,195,526 | 6 |
| MCP | 1,348,090 | 1,336,612 | 6 |
| Messaging | 1,209,518 | 1,197,561 | 6 |
| Research | 1,109,905 | 1,097,949 | 6 |
| **Total** | **17,689,482** | **17,453,075** | **39 distinct** |

Both reports passed local Draft 7 validation against the [CycloneDX schema](https://cyclonedx.org/schema/bom-1.6.schema.json) (`1ebcb88a2c845ecb6ff7bee7aeabdff9422cb0347f3d6875b241bd444b7e098f`), [SPDX dependency](https://cyclonedx.org/schema/spdx.schema.json) (`33863a360fc4d348e183d89c1ca7aa0877f481e7eb55be2d4102a30386188a10`) and [signature schema](https://cyclonedx.org/schema/jsf-0.82.schema.json) (`2faf5eb3651f2ae5f46091a131770d8d847bbd121139d19c85fc7051bfa58c46`). This was an independent schema check. [The repository tests](../../integrations/mcp/test/components.test.mjs) use local fixtures to check attribution, physical paths, output coverage, ordering, file digest changes, lock changes and write protection without loading a remote schema.

Flit Core 3.12.0 generated the same 21,454-byte wheel on CPython 3.11.18, 3.12.14 and 3.13.5 using `SOURCE_DATE_EPOCH=1451606400`. The Python runner also repeated its build from a separate minimal directory on 3.12.14. Each interpreter passed 14 installed Python tests and the TypeScript test with 64 shared vectors and two signed reads. The [release verifier tests](../../integrations/mcp/test/wheel_test.py) rejected 13 independently altered copies on each version. These local measurements share a machine and dependency cache. They establish repeatability for these inputs. They do not establish the identity of a publisher, byte stability on other systems or the state of any hosted service.

## Fixed sample verification

Local release checks on 27 December 2026. See [trial design and proof](../adr/0148-mcp-fixed-sample.md) and [the operating procedure](../runbooks/mcp-health.md#plan-a-fixed-trial). These checks concern the decisions of the planner. They do not assert that any of the load tests used independent Bernoulli requests.

```sh
node --test integrations/mcp/test/health.test.mjs integrations/mcp/test/sample.test.mjs
python3 -I -B integrations/mcp/test/sample_grid.py
```

[The reference grid](../../integrations/mcp/test/sample_grid.py) measures the JavaScript planner from standard input. It uses 29 thresholds, 6 failure allowances, 7 risk choices and 4 comparison counts. An additional 1,000 seeded integer tuples exercise other inputs, including three comparisons. For each feasible case the reference checks the reported minimum and its predecessor. It checks infeasible cases at 1,000,000 observations.

| Comparison | Result |
| --- | ---: |
| Planned input tuples | 5,872 |
| Feasible minimum counts | 4,835 |
| Beyond the record limit | 1,037 |
| Probabilities compared | 10,707 |
| Exact rational comparisons through 1,000 trials | 5,888 |
| Larger comparisons with 90-digit arithmetic | 4,819 |
| Exact ties on the risk boundary | 12 |
| Unresolved intervals or disagreements | 0 |

The compact sorted JSON representation of the ordered inputs and returned minima had SHA-256 `074c74b7c8b40ac073373a8c7099c5e5322f85aa06b4f2225c65d83c75407065`. The Python reference counts sequences with enough **good** outcomes for the small cases. For larger counts it sums the direct binomial terms and refuses a numerical conclusion within `10⁻⁶⁰` of a boundary. Repeat the grid and review the individual changed decisions before replacing a digest.

Two independent local calculations supplemented the public reference. Pro's exact Bernoulli upper tail counted at least `n−k` good observations for all 5,888 comparisons in its supported range. A separate GNU MP rational implementation checked **all 10,707** boundaries exactly. With the failure rate reduced to `a/b`, it computed the rational sum of `C(n,i) × (a/(b−a))^i` for `i = 0…k`, multiplied by `((b−a)/b)^n`, then compared integers by cross multiplication. It matched every decision including all 12 equalities. Neither Pro nor GNU MP is a runtime dependency.

With a 1,000 ppm ceiling, a 50,000 ppm risk and one rate, the computed minimum is 2,995 observations with no failures or 4,742 with at most one. With a single rate of 100 ppm, 64 allowed failures and the same risk it is 788,043. The latter requires independent checking of export size limits.

The [file tests](../../integrations/mcp/test/sample.test.mjs) and [browser fixture](../../integrations/mcp/test/console.test.mjs) include a changed approval digest, too few or too many records, excessive bad counts that still meet the empirical rates, missing pages and an infeasible plan. Browser tests in both themes at 390 and 1,440 pixels verified the downloaded plan, the 880-request passing export, the 879-request refusal and clearing the selected targets. Both desktop and CLI reports use the exact target bytes. The file name and raw log are absent from the plan.

## Compiled deployment targets

28 December 2026. The [target compiler](../runbooks/mcp-targets.md) was exercised with synthetic deployment identifiers and no deployment credentials. The [13 offline tests](../../integrations/mcp/test/target_test.py) include all 256 product suspension sets and all 128 optional Events and Billing link sets, tested as separate families. They check changes to every generated file, duplicate and malformed inputs, origin isolation, symlinks and hard links, independent review IDs, cross-owner resource collisions and rollout differences. A locally edited overlay still fails against the prior ID even when the file hash and review ID inside the edited tree are both recomputed.

The [Worker rehearsal](../../e2e/workerd/targets.mjs) parses 13 rendered Wrangler configurations. A pair of reviews with every optional service link present differed only in the gateway's Wrangler file among the 24 output files. The other difference was the review itself. It compiled 11 local Workers, then ran [the same bundle bytes](../../e2e/test/mcp-target-workers.test.ts) with fresh storage, an extra gateway mount path and the same eight product installations in each run. The second configuration suspends Drive at the gateway. The test compares exact tool names against the inventory and actor, including a synthetic Linear grant for the agent. Counts below include ten gateway tools.

| Local gateway configuration | Owner | Agent | Owner after personal access was switched off |
| --- | --- | --- | --- |
| Eight active products | 65 | 58 | 10 |
| Drive suspended | 44 | 39 | 10 |

The application inventory contains 125 tools. An individual session sees a subset. Ranked Drive search and a Drive read followed the suspension. A Billing wallet read worked before the user's cutoff and failed after it with the same key. The agent retained the same tool set after each personal change. The harness recorded zero unexpected outbound requests. This covers local behavior with an ephemeral Accounts registration, local policy and provider substitutes. It does not establish the deployed identities, test Edge ingress, run Web, send provider events, process actual payments or measure multi-region latency.

## Scope preview verification

28 December 2026. The [solver oracle](../../apps/accounts/test/mcp-scope-plan.test.ts) enumerated three tools with seven possible nonempty requirements each, all eight tool subsets, eight available scope ceilings and eight candidate scope sets. It checked 175,616 candidate sets across 21,952 inputs with the authorization predicate. Of those inputs, 7,623 had a solution. For each of them the computed set was the unique least solution, and removing each permission denied the displayed witness and the stated number of tools. The remaining 14,329 inputs had no legal choice. A separate 1,000-tool case checked witness counts at page size.

The [installation check](../../e2e/test/mcp-scope-plan.test.ts) registered all eight first-party products in local Accounts. It compared each of 125 actual tool declarations for four audiences against the release inventory. Eligible totals were 121 for an owner, 121 for an admin, 110 for a member and 113 for an agent. For all 465 eligible pairs, the ordinary parser accepted exactly the required scopes, omitting any one of them failed, and the authorization evaluator returned only the selected tool. All 35 other pairs failed to produce a draft. The test also checked each actor's combined choices and confirmed zero saved revisions. Provider connection grants and live product policy can further reduce these counts.

The [script-free Chromium test](../../e2e/test/mcp-permissions-browser.test.ts) covered the paid Cards read, manual checking, removal of an unused Drive write permission, graph choices, deadline, current access, receipt and stale tab. The initial scope test observed 23 same-origin submissions, no external requests and no asset referrers. See [the expanded run](#fixed-read-key-verification). [Accounts tests](../../apps/accounts/test/mcp.test.ts) also check organization changes, hidden tools, off-page state, stale and duplicate fields, graph flags, the read preset and the absence of edits or audit entries on a preview.

## Fixed read key verification

28 December 2026. The [Accounts tests](../../apps/accounts/test/mcp-fixed-read.test.ts) cover exact reads on multiple products, a mixed action scope, a differently privileged tool, two confirmations of one review, deletion followed by replay and the shared 25-key limit. Four contenders for the last slot produced one success. Simulated sign-out, role, membership and parent changes after validation each stopped the statement. Aborting either audit insert rolled back every issuance record. A failed post-commit page returned no credential, left one auditable key and allowed revocation. The same review could not issue another. These are synthetic cases with a local database and a real issuer handler.

- Run `pnpm --filter @admetos/accounts exec vitest run test/mcp-fixed-read.test.ts`. The 14 tests passed. The broader Accounts selection, agent gateway, access key and rights run passed 148 tests across 17 files.
- Run `pnpm --filter @admetos/e2e exec vitest run test/mcp-migrations.test.ts`. Eleven [migration cases](../../e2e/test/mcp-migrations.test.ts) passed, including both existing key modes, invalid inserts, selector replacement, transaction rollback, and user and organization deletion. `pnpm mcp:schema:local` compared all 11 local D1 databases, 81 migrations and 436 objects through Accounts 0028. The combined contract was `sha256:ba611f80f37f415525121fc09ea538bb160a54eca42f29c0de85d296cfaf3baa`.
- Run `pnpm mcp:check:browser` with the browser dependencies. The [script-free Accounts journey](../../e2e/test/mcp-permissions-browser.test.ts) now includes a 15-minute Drive key, editable and fixed credentials, a private receipt download for each, copying the reviewed list, checking current access and applying a client restriction to earlier tokens. The extended run observed 26 same-origin form submissions, no external requests and no asset referrers. Layout assertions included 375 and 1,280 pixel widths.
- Run `pnpm mcp:target:rehearse`. In both rendered [Worker scenarios](../../e2e/test/mcp-target-workers.test.ts), the new key saw the ten core methods plus `billing_wallet_summary`, read a synthetic summary, and was refused `billing_org_budgets` despite the same `billing:summary` scope. After the owner selected **Turn off**, the key saw ten core entries and the summary read failed. The separately authorized agent’s set was unchanged. The target, identities, state and provider fixtures were isolated locally. This did not exercise a live host or a deployed issuer.

## Exact read checks

28 December 2026. Original checkpoint `2e08b83b8632`. See [selected discovery](#selected-discovery) for the later scope restriction and provider freshness measurements. At the original checkpoint compare one [exact read check](../specs/mcp-gateway.md#check-exact-product-reads) against six parallel `admetos_describe` calls with `pnpm mcp:bench:checks`. The [fixture](../../e2e/test/mcp-products.test.ts) uses an agent with six installed products and a synthetic Linear grant. The requests cover Cards, Drive, Candor, Connections, Messaging and Collab. Both paths must return identical input and output schemas, required scopes, eligible audiences, trust, credential flag and sensitive areas. The exact check omits descriptive prose. These are inspection results from real local handlers, without business operations, network transit or remote D1.

| Metadata | Requests | Median (ms) | p95 (ms) | Directory / exchange calls | Product lists |
| --- | ---: | ---: | ---: | ---: | ---: |
| Disabled, parallel descriptions | 6 | 61.82 | 113.18 | 6 / 6 | 6 |
| Disabled, grouped | 1 | 31.16 | 54.86 | 1 / 1 | 6 |
| Warm, parallel descriptions | 6 | 15.10 | 21.67 | 6 / 0 | 0 |
| Warm, grouped | 1 | 6.00 | 9.12 | 1 / 0 | 0 |

Each mode used four cohorts of 13 pairs, alternating first path and dropping the first three pairs per cohort. Each path had a separate gateway instance. The 40 retained pairs per mode used nearest-rank percentiles. The grouped path finished first in 38 of 40 uncached pairs and 40 of 40 warm pairs. In the first untimed pair the request and response bodies totaled 13,202 bytes for separate descriptions and 7,284 bytes for one check (44.8% less). Headers, TLS, runtime startup and host inference are outside this count. These results do not set a production SLO.

[Accounts](../../apps/accounts/test/mcp.test.ts) verified a single identity, rule and selected product statement for one to six products and both caller types. [Gateway tests](../../apps/mcp/test/read-check.test.ts) rechecked all 64 visibility subsets after cache fills, blocked non-reads before loading a product and returned explicit gaps for incomplete discovery. [Directory checks](../../apps/mcp/test/issuer-directory.test.ts) and [SDK tests](../../packages/sdk/test/mcp-reads.test.ts) refused inconsistent envelopes, unknown versions, out-of-order slots and unsafe projections. The product test also applied a new personal denial with warm metadata. Proof-bound OAuth, practice stdio and an [opaque browser sandbox](../../e2e/test/mcp-app.test.ts) exercised the same version and status fields.

## Read workflow verification

On 28 December 2026 the release fixture exercised six comparisons containing 13 step occurrences in eight apps. The [typed compiler check](../../e2e/test/mcp-workflows.test.ts) rebuilt every expected projection from service fixtures and verified one assessment per role. The planned names and all accepted and blocked outcomes were checked individually. All 24 assessments agreed. This used only local product listings.

| Case | Observations |
| --- | ---: |
| Matches the static projections | 15 |
| Requires inspection of live provider input | 4 |
| Blocked by at least one missing read | 5 |
| Comparisons eligible for complete portable lists | 4 of 6 |

The [role test](../../packages/contracts/test/mcp-workflow.test.ts) varied two nonempty subsets of the four actors and all 16 candidate intersections. It accepted 175 of 3,600, exactly those with a nonempty intersection equal to the proposed audience. The union, ordered names, distinct product, spending scope, secret area and authoring tests are independent of the rendered prose.

The [signed handler check](../../e2e/test/mcp-products.test.ts) used actual local Accounts grants and product handlers. With metadata caching off, each of the six comparisons issued exactly one listing per participating app, including the two Billing reads that shared one listing. Refusing Billing to an agent and removing the Linear account grant blocked the corresponding comparisons. There were no product calls, business policy requests or deliveries. A repeated file-discussion check under credential caching refreshed the directory once with no extra product listing or exchange.

The [SDK tests](../../packages/sdk/test/mcp-workflows.test.ts) cover edited approvals, alternate servers, changed wording, scope and schema drift, untrusted provider inputs, aborts and omissions. The [browser check](../../integrations/mcp/test/console.test.mjs) exercised all role choices, kept drafts separate and produced the exact expected multi-product request at 390 and 1,440 pixels in both color schemes. The CLI and offline packages contained the same files and the official HTTP and stdio clients read the sixth shared skill and fourth prompt menu entry. These tests cannot establish acceptance in a marketplace or authorize a live workspace.

```sh
pnpm --filter @admetos/contracts exec vitest run test/mcp-workflow.test.ts
pnpm --filter @admetos/sdk exec vitest run test/mcp-workflows.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-workflows.test.ts test/mcp-sdk.test.ts test/mcp-oauth-client.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-products.test.ts -t 'checks every reviewed workflow'
pnpm mcp:clients:test
pnpm mcp:check:browser
```

## Selected discovery

28 December 2026. The updated [gateway](../specs/mcp-gateway.md#limit-a-product-listing-to-selected-reads) and [issuer](../../apps/accounts/src/mcp.ts) restricted the list grant to each exact read. `pnpm mcp:bench:checks` uses six real product handlers with a synthetic agent, an active Linear link and no business actions. In the first comparison six ordinary application searches requested a complete live listing of the same products. An exact check used only its six selected names. Both paths started with a miss for every listing they requested.

| Quantity summed across products | Full lists | Selected lists |
| --- | ---: | ---: |
| Signed names | 108 | 6 |
| Names returned by products | 44 | 6 |
| Scope entries | 9 | 6 |
| Product response bodies in bytes | 32,369 | 4,667 |

The 85.6% reduction concerns the internal list response bodies. It excludes token exchange, the directory, headers and host messages. Some names in full grants were unavailable at the product. In the [Connections fixture](../../apps/connections/test/mcp-schemas.test.ts), narrowing one request reduced toolkit lookups from seven to one. A provider-shaped product checked its link again even with warm gateway metadata. After removing and restoring the grant, an otherwise identical check followed the change. A complete static listing could answer a subset. The reverse direction forced a fresh listing.

- [Contract tests](../../packages/contracts/test/mcp-selected-discovery.test.ts) distinguish all 63 nonempty subsets of six reads from one another and from a full listing. They exercise changed declarations, invalid order, missing access, mixed groups and worst-case message sizes. The [selection codec](../../packages/contracts/test/mcp-list-selection.test.ts) independently checks position and cardinality.
- The [gateway grid](../../apps/mcp/test/issuer-selection.test.ts) crossed 64 requested sets with 64 returned sets over the same six names. Exactly 63 pairs matched. All 860 distinct pairs with equal cardinality were refused. For each nonempty set, toggling any one returned position changes acceptance of a matching pair. There are 378 such witnesses. The all-empty request must always fail. The issuer response test changed one property at a time on single and grouped responses using ephemeral test keys.
- [Signed product tests](../../e2e/test/mcp-products.test.ts) verify the actual scope union and signed names per workflow. The [adapter](../../packages/sdk/test/mcp.test.ts) verifies the original selection even after the product edits its hint. The [rendered Worker rehearsal](../../e2e/test/mcp-target-workers.test.ts) exercised both Drive configurations and the fixed key.
- The [rollout procedure](../runbooks/mcp.md#rolling-out-selected-discovery) covers unsupported issuers, partial deployment and incident handling. These observations establish neither general implementation correctness nor a production latency guarantee.

### Five paired discovery runs

Implementation `2a5cec8908b1`, 28 December 2026, Linux x64, Node 24.22.3. The [raw timing file](mcp-read-trials.json) and [replay](../../apps/mcp/bench/read-checks.mjs) cover **all five** local test processes after the complete selection check was added. For each setting, each process used four fresh cohorts, two isolated gateway caches per cohort and 13 paired rounds. The fixture alternated the first strategy and discarded only the three warm-up rounds per cohort. It retained 200 pairs per setting. One path inspected six descriptions in parallel. The other checked the same six read projections in one host request. A repeated provider check refreshed the account link on both paths. The static fixture used `research_get_task` in place of the Linear read.

| Product mix | Gateway cache | Separate p50 / p95 / p99 in ms | Grouped p50 / p95 / p99 in ms | Faster grouped pairs | Faster grouped when first / second |
| --- | --- | ---: | ---: | ---: | ---: |
| Includes provider | Off | 68.51 / 130.05 / 283.78 | 32.85 / 56.96 / 85.97 | 197/200 | 100/100 and 97/100 |
| Includes provider | Warm | 28.15 / 52.88 / 98.89 | 18.07 / 31.34 / 44.15 | 181/200 | 92/100 and 89/100 |
| Static | Off | 63.16 / 141.22 / 210.91 | 28.26 / 61.07 / 218.37 | 192/200 | 98/100 and 94/100 |
| Static | Warm | 13.89 / 36.09 / 53.09 | 4.98 / 13.12 / 42.67 | 194/200 | 98/100 and 96/100 |

The grouped path was faster in 764 of 800 pairs. It had a lower median in 20 of 20 process and setting combinations, a lower p95 in 18 and a lower maximum in 17. In the first warm static run its p95 was 42.67 ms versus 27.81 ms. Its pooled static p99 with caching off was also higher. No pointwise or tail guarantee follows from these results. A p99 from 200 observations depends on just the third highest value. Samples share process state, scheduling and fixture caches. This is descriptive evidence over a finite workload. No confidence interval assuming independent requests or claim about global production latency is warranted.

Both fixtures required six directory calls for separate descriptions and one for the grouped path. With cache disabled, the exchange counts were six and one respectively, both paths issuing six product listings. With a warm provider each path still needed one exchange and one product listing. With warm static data both needed zero. The total host request and response bodies for the first untimed pair were 13,202 and 7,284 bytes with the provider, 13,462 and 7,388 with static products. This excludes transport headers and any model processing.

Run `pnpm mcp:bench:checks:report` to replay the checked-in data. For a new measurement run the following from a clean platform checkout with an isolated CPU budget. Keep all five runs. The collector checks the rows, counts, paired wins, percentiles, body sizes and duplicates. It cannot authenticate logs or the operator-provided revision. Pinned raw values are measured milliseconds rounded to integer nanoseconds for deterministic arithmetic. Clock precision can be coarser. Percentiles use nearest rank, with the 100th, 190th and 198th sorted observations out of 200.

```sh
set -e
trial_dir="$(mktemp -d)"
revision="$(git rev-parse HEAD)"
for run in 1 2 3 4 5
do
  pnpm mcp:bench:checks > "$trial_dir/$run.log" 2>&1
done
node apps/mcp/bench/read-checks.mjs --collect "$revision" \
  "$trial_dir/1.log" "$trial_dir/2.log" "$trial_dir/3.log" "$trial_dir/4.log" "$trial_dir/5.log" \
  > "$trial_dir/trials.json"
node apps/mcp/bench/read-checks.mjs "$trial_dir/trials.json"
```

## Conditional read verification

The [equality condition](../adr/0156-mcp-conditional-reads.md) compares observed metadata and connection context before asking policy to authorize a read. Exercise it with synthetic principals. Do not save checks, live connection values or schemas to a shared log.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/mcp exec vitest run test/conditional-reads.test.ts
pnpm --filter @admetos/sdk exec vitest run test/mcp-prepared.test.ts
MCP_BROWSER_TEST=1 pnpm --filter @admetos/e2e exec vitest run test/mcp-oauth-client.test.ts test/mcp-products.test.ts test/mcp-app.test.ts --maxWorkers=2
pnpm mcp:target:rehearse
```

The browser lane needs Chromium and Playwright as in the [test guide](mcp.md). The final command uses [local targets](../runbooks/mcp-targets.md).

| Exercise | Observed outcome |
| --- | --- |
| Vary person, workspace, role, membership version, key, provider schema, declaration, current listing, supplied condition and policy independently | Of 1,024 cases, 1,022 stopped before policy, one reached policy and stopped, and one reached the product call. In each case the test reads both policy and product counters. |
| Ordinary retained metadata, fresh conditional metadata, malformed inputs and alternate origins | A warm hit could not confirm a later read. Invalid conditions and unsupported aliases made no listing request. Changing a reviewed route or issuer stopped the call. |
| Five independent signed product reads | Each used an exact selected listing for preparation and a new one for confirmation. A removed provider access stopped the first attempt and the client left the next unsent with concurrency one. |
| Native public client with proof-bound credentials | A refreshed session could use its own Drive check. A new authorization to the same client could not. Invalid groups were rejected before refreshing. |
| Browser and SDK | The embedded view displayed status without the private comparison value. The SDK rejected downgrades, incomplete, duplicate or reordered groups and preserved the initial inputs across asynchronous work. |
| Rendered deployment, Drive installed and then suspended | With either target, a fixed Billing read prepared through the replica worked through the primary. A wider key and a subsequent personal disable both prevented reuse. |

`MCP_GUARDED_READ` encodes a dash before a policy query, zero after policy refusal and one for dispatch, indexed by the bit mask of the field order, least significant first. This finite decision table checks those ten predicates on one dynamic fixture. Different workspace contents, hidden provider state, cancellation and later state changes remain separate concerns. These local exercises cannot establish a data snapshot, production uptime or host certification.

## Read plan verification

Read the [proof and assumptions](../adr/0157-mcp-read-plans.md#objective-and-proof) before using the figures. A listing here means one app in one check request. For an empty cache, all names available and one signed response per app that is the actual listing count. Rejected or missing apps, overlapping requests, faults, caching and live changes alter physical work.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/contracts exec vitest run test/mcp-read-plan.test.ts
pnpm --filter @admetos/sdk exec vitest run test/mcp-read-list.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-products.test.ts test/mcp-oauth-client.test.ts -t 'five-app list|prepared read through refresh'
pnpm mcp:inventory:plans
pnpm mcp:bench:plans
pnpm mcp:verify:plans
```

### Correctness

The [independent solver](../../packages/contracts/test/read-plan-oracle.ts) assigns individual reads to a request. It explores all first requests consistent with the minimum host count, modulo permutations of equal-size apps and the choice to start with a request containing the largest app. Both preserve feasibility and cost. It recurses on the remaining counts with memoization. It prunes a branch only when the current appearances plus the individual minimum future appearances cannot improve the best answer. It makes no connected-component or modular grouping assumption.

The normal contract tests matched minimum costs for all 6,187 nonempty multisets of up to 12 sizes in 1 through 5, plus explicit full-width and 64-name cases. The opt-in `mcp:verify:plans` release check runs that solver on all permitted app-count distributions without reducing the sizes modulo six. Allow extra CPU time and memory. It checks the exact name multiset, group widths, conditional arguments, listing count and request count. Its digest uses UTF-8 decimal sizes in non-increasing order separated by commas, followed by `=`, the exact listing count and LF. The [test](../../packages/contracts/test/mcp-read-plan.exhaustive.test.ts) emits each prefix before its children and visits children in ascending order.

Independent assignment runs on Node 22 and 24 matched **4,636,058** capacity distributions, including 539,672 at 64 names. Their shared cost digest was `3c465b8aa4f445c5987f6675b14c7694e25f13f9caaa3e6bc3ed634153ea95ae`. Exactly 1,503 distributions required 20 app appearances. The [budget](../adr/0157-mcp-read-plans.md#a-tight-budget-from-the-two-counts) has an attaining example for each of the 702 valid pairs of selected name and product counts.

The signed five-app fixture checked 15 names from Candor, Collab, Connections, Drive and Messaging. Alphabetical chunks of six and the planned grouping each made three directory requests. The planned grouping used five signed product listings and alphabetical chunks used seven. Every listing contained just the expected tools, with zero policy or business requests. Removing the Connections grant prevented a subsequent complete preparation. OAuth and client tests also cover the wrong principal, scope drift in both directions, guard reuse, interrupted checks, cancellation and missing schemas. On an incomplete list, all comparison values were withheld.

### Maximum signed plan

Reproduce the [64-read fixture](../../e2e/test/mcp-fleet.test.ts) with `pnpm --filter @admetos/e2e exec vitest run test/mcp-fleet.test.ts`. It is also part of `pnpm mcp:check`.

The run on 28 December 2026 passed on Node 22.24.0 and 24.22.3. The [test](../../e2e/test/mcp-read-fleet.ts) registers 12 synthetic services with real manifests and reviews a 15-minute fixed read key as a member. One product has 53 selected reads. The others each have one. Every product has one more read under the same scope. Across the fleet the selection uses all 11 ordinary pilot scopes. The SDK, Accounts routes, local migrated SQL store, token signatures, reviewed service bindings, gateway and identity checks run in-process. The product handlers, membership data, policy decision point and network are fixtures.

| Phase | Host requests | Key redemptions | Directory lookups | Exchanges | Product lists | Product calls | Policy receipts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Prepare the list | 11 | 11 | 11 | 11 | 20 | 0 | 0 |
| Execute on another gateway | 64 | 64 | 64 | 128 | 64 | 64 | 64 |
| First request after revocation | 1 | 1 refused | 0 | 0 | 0 | 0 | 0 |

The fixture compares every requested selection against the signed grant and product listing. A new gateway instance executes the reviewed reads with three independent slots and fresh single-tool checks. Every response must identify the expected record, tool and workspace and carry a distinct receipt. Separate checks for the 12 excluded names must return unavailable without another product listing. Revocation through Accounts must give HTTP 401 on the next request and leave later reads in that group unsent. Setup, exclusion checks and revocation itself are outside the table. These counts measure this execution path with metadata caches off. They make no deployment latency prediction.

### Catalog calculations

For each caller and set, enumerate the possible selected counts per product, including zero. Ignore the all-zero vector. With `m` eligible names in an app and `n` selected, there are exactly `choose(m,n)` choices. Multiply those counts across products with integer arithmetic. Membership in an app is the only fact about an individual name that affects either count, since alphabetic sorting keeps each product contiguous. Sum the costs using the resulting multiplicities. The baseline sorts canonical names and fills each six-name request in order.

| Caller | Set | Names | Count vectors | Lists saving a listing | Fewer listings in total | Most saved in a list |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Owner or admin, each | Accounts read list | 49 | 23,435 | 70.33% | 12.71% | 3 |
| Member | Accounts read list | 47 | 7,811 | 64.88% | 12.43% | 3 |
| Agent | Accounts read list | 48 | 15,623 | 67.06% | 11.90% | 3 |
| Owner or admin, each | All declared reads | 54 | 281,231 | 76.60% | 12.04% | 4 |
| Member | All declared reads | 51 | 62,495 | 71.49% | 11.69% | 3 |
| Agent | All declared reads | 51 | 93,743 | 69.35% | 10.60% | 3 |

These are exact finite counts reported as rounded percentages. For example, the owner read-list calculation covers `562,949,953,421,311` nonempty subsets. The first percentage uses the number of subsets as denominator. The second uses the sum of baseline listings over those subsets. Every subset counts equally. The all-reads set includes Cards and Research reads that require separate spending-scope review. A count never expands eligibility for a permission list. A real installation can be missing an app, a grant or even most provider registrations. None of these numbers forecasts workload frequencies or latency.

### Timing method

`mcp:bench:plans` runs the built contract offline. It includes validation, grouping, ordering and result allocation for already decoded names. The five cases rotate through the timing order, with 500 warmups and 5,000 timed calls each. Percentiles use the nearest rank. Retained bytes are the median of five heap differences after forced collection, each divided by 1,024 simultaneously held plans sharing the original input strings. The metric can move with GC and excludes the original input and temporary allocations. No network, token verification, product service, tool execution or user confirmation is timed.

Reference run, 28 December 2026, Linux x64 and Node 24.22.3. After building once, run `node --expose-gc packages/contracts/bench/mcp-read-plan.mjs` five times in new processes. Each cell below is the median of the five corresponding process statistics except the range, which shows the minimum and maximum p99.

| Case | Requests | App appearances | p50 µs | p95 µs | p99 µs | p99 range µs | Retained bytes |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| One name | 1 | 1 | 1.40 | 2.05 | 3.83 | 3.50–5.41 | 336 |
| Six names in six apps | 1 | 6 | 4.42 | 5.94 | 28.24 | 26.04–59.71 | 376 |
| 64 names distributed round-robin over 12 apps | 11 | 16 | 35.13 | 93.16 | 259.29 | 211.96–413.38 | 1,720 |
| All 49 owner read-list names | 9 | 10 | 31.24 | 84.68 | 230.12 | 183.77–496.26 | 1,424 |
| All 48 agent read-list names | 8 | 10 | 30.16 | 71.02 | 197.10 | 162.01–515.10 | 1,328 |

The largest synthetic case in this timing sample exercises the name and app limits. Its distribution is below the worst-case appearance count. Wall time varied with local load. Budget using measurements on your chosen host.

## Pilot isolation

The [conformance check](../specs/mcp-product-guide.md#check-two-workspaces-on-one-handler) uses local credentials, grants and workspace data. It never tests a deployed service. For the packed starter, use the [consumer check](../../../.github/scripts/consumer-smoke.sh) with the release tarballs.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/conformance exec vitest run test/mcp-reads.test.ts test/mcp-isolation.test.ts
pnpm --filter @admetos/collab-worker exec vitest run test/mcp-isolation.test.ts
```

The coverage grid crosses the 15 nonempty subsets of member, admin, owner and agent with all 16 test subsets. `MCP_PILOT_ISOLATION` emits 240 bits in that order, member least significant, declared mask outermost and supplied mask innermost. The 15 exact matches ran. The remaining 225 combinations stopped before fixture setup. Extra examples of an eligible role are allowed. They cannot replace a missing role.

- A mixed test of both SDK authorization APIs exercised 28 distinct grants with 17 handler entries and 11 authorization denials. The two workspaces share one synthetic subject ID per case. The authorization decision and results remain separate.
- The harness rejected a shared record, wrong tag, stale result after switching workspaces, loss of both memberships, ignored revocation, wrong-object access and failure inside a handler. The failure reports omitted private values.
- The Collab fixture used the actual catalog and queries against migrated local D1-compatible tables. Both workspaces allocated the same room, thread and comment IDs, with distinct contents and timestamps. Across all three reads and four audiences, the run covered 24 pairs of concurrent requests, 60 successful handler entries, 12 denials and zero database changes during inspection. Membership was a fixture in front of the real read projections.

These are bounded schedules. Verify live identity sources, tenant routing, store behavior, approval and revocation separately on each actual installation.

## Target build materials

28 December 2026. [Target procedure](../runbooks/mcp-targets.md#measure-the-target-build) · [Build decisions](../adr/0159-mcp-target-materials.md)

```sh
pnpm mcp:target:test
node --test integrations/mcp/test/components.test.mjs
pnpm mcp:target:rehearse --store "$(pnpm store path)"
```

- The target suite includes construction from pinned source, an empty Web asset directory, rejection of aliases and unexpected files, changed digests, wrong output paths and refused overwrites. The component suite changes the target ID while holding code constant. It requires a different inventory with the same JavaScript hashes.
- Two clean builds of one `--template` snapshot in different workspaces with Node 22.24.0 and 24.22.3 and pnpm 10.28.0 produced byte-identical subjects and inventories. The snapshot contained 13 JavaScript entries, 19,548,910 bytes and 42 contributing libraries. The first attempt at isolation exposed a missing build input, `packages/site-kit/ecosystem.json`. The target review and copied tree now pin it. These counts describe that run. Compute fresh IDs on the release under review.
- The measured rehearsal enables the synthetic service links, uses a path prefix and also tests a Drive suspension. The two overlays differ only in gateway deployment configuration. The harness measured the 13 entries for the active configuration, executed 11 of them in both configurations with fresh databases and recomputed the inventory afterwards. Web and Edge were compiled only. The active owner and agent lists contained 65 and 58 names, including ten core tools. The suspended lists contained 44 and 39. A fixed read key exposed 11 names and disabling it left ten.
- These runs cover synthetic environments. Test actual Workers, compiled static assets, release identities, binding configuration, storage, migration state and production access controls independently.

## Signed release evidence

[Reviewer instructions](../runbooks/mcp-release-evidence.md) · [Decision and expiry proof](../adr/0160-mcp-release-evidence.md)

```sh
MCP_EVIDENCE=1 MCP_EVIDENCE_CAPACITY=1 pnpm --filter @admetos/conformance exec vitest run test/mcp-evidence --reporter=verbose
```

The [signed tests](../../packages/conformance/test/mcp-evidence.test.ts) exercise role and key separation, reordering, a conflicting branch, replay, missing records, a changed target and build, same-second updates, hold resolution, supersession, duplicate copies, expiry at the exact boundary and the CLI with local-only inputs. The [measured rehearsal](../../e2e/test/mcp-target-evidence.test.ts) ties ten fixture observations to eight actual product release IDs, security, platform and the exact inventory bytes. A further independent key seals each checkpoint. Retracting Drive support blocks that release. Reusing the older journal under the new checkpoint fails.

### Finite quorum calculation

The [model check](../../packages/conformance/test/mcp-evidence-model.test.ts) enumerates all `7^6 = 117,649` assignments. The states are missing, withdrawn, expired, hold and support expiring in one, two or three seconds. Each six-seat assignment tests every quorum and a separate policy with two reviewers per group. The latter requires one platform vote, both security votes and one product vote, with a two-second checkpoint lifetime. A reference scans each future second until the first loss of coverage. It also recomputes the grouped outcome after removing each current vote in turn.

| Observation | Count |
| --- | ---: |
| Single-group decisions and horizons | 705,894 |
| Three-group decisions and horizons | 117,649 |
| Withdrawals from an individual current supporter | 302,526 |
| Previously covered, now missing support | 21,870 |
| Previously covered, still covered | 8,748 |
| Of those still covered, earlier deadline | 640 |

The remaining withdrawals started from incomplete or held releases. Rows visit states in base seven with signer zero least significant. A row contains one character per quorum, the grouped result, then the result after each eligible withdrawal in reviewer order and a final LF. `H` means an open hold and digits give whole seconds to loss of coverage, including zero for insufficient support. The digest was `7f4447053f1ddb76b52b133fc1a9f526f9e28f1e923ce91cf45c8353041c60b6`.

The optional [capacity run](../../packages/conformance/test/mcp-evidence-capacity.test.ts) uses a separate JOSE producer. It fills the 2,048 product, 4,096 reviewer, 16,384 observation and 4,096 checkpoint limits with ephemeral keys and checks the resulting 11,247,576-byte compact JSON journal. Counts and wall time appear under `MCP_EVIDENCE_CAPACITY`. Verification includes 20,480 signatures. This is an offline release task. It measures no serving path and cannot attest to actual reviewer independence or live receipt availability.

## Persistent quota

28 December 2026. Run `pnpm mcp:verify:quota`. The [counter tests](../../apps/mcp/test/rate-counter.test.ts) compare the [integer accounting](../specs/mcp-gateway.md#persistent-balances) with a second implementation using absolute `BigInt` epoch ticks and integer ceiling division. Node 22 and 24 agreed on all 1,048,576 steps in 8,192 deterministic histories. There were 447,486 admissions and 601,090 refusals. Each admission checked both balances, each refusal the limiting key and retry delay. The histories mix simultaneous arrivals, changing rates, different window lengths, long idle periods, weights one through eight and epochs near the safe-integer limit.

An additional 2,000,000 decisions test one boundary at each of the 1,000,000 supported rates. For a rotating choice of valid charge and window, a balance exactly sufficient for that charge admitted it and one tick less refused it. Nine successive calls at 12:00 UTC on 25 December 2026 with a nine-per-minute budget illustrate the need for the fractional representation. Adding `60000 / 9` to the floating epoch nine times drifts 0.000732421875 ms past the window. The new plan admits nine at that instant and advises seven seconds before another unit.

The SQLite fixture recreated the object while reusing the database, verified a mid-upsert fault rolled back both balances and preserved the remaining unit after eighty simultaneous three-unit requests at cap seven. The compiled [workerd check](../../e2e/test/mcp-workers.test.ts) sent forty contenders to two independent gateway bindings on the same namespace. Two charges fit, the remaining unit was shared, a second principal consumed the last four workspace units and both bindings agreed on the depleted workspace. These checks cover local execution and a finite input space. Measure storage latency and monitor eviction, overload and cleanup in the intended deployment.

## Guarded read groups

28 December 2026. The [group contract](../specs/mcp-gateway.md#run-a-guarded-read-group) adds an opt-in, three-member maximum to the gateway. The default SDK schedule still makes separate calls.

**Admission.** Run `pnpm mcp:verify:groups`. The [gateway and SDK fixture](../../apps/mcp/test/read-group.test.ts) enumerates 4,096 combinations of three visibility, three policy, three late grant and three response bits. Exactly 512 reached policy, making 1,536 decision requests. Exactly 64 reached exchange, making 192 action requests. The fixture counted 96 dispatched members, 48 successful outcomes and one fully successful group. Each group checked exact membership of every wave, uniqueness, refusal reason, outcome position and success. This verifies a finite model with synthetic authorities. Targeted cases include missing receipts, label failure, changed definitions, unavailable quotas, unsupported content and mixed product results.

**Worker comparison.** Run `pnpm mcp:bench:groups` in the pinned workspace. This builds the local Workers and requires both the integration suite and [paired comparison](../../e2e/test/mcp-group-load.test.ts) to pass. The comparison executes three independent actions against real local product handlers through the gateway and Accounts. All data, users and installations are fixtures. Both modes prepare once per principal. The baseline uses `readPrepared` at concurrency three. The candidate sends `readGroup` with version 1 summary text. Timers include host SDK serialization, local transport, execution and response validation. Bytes count the uncompressed MCP request and response bodies at the host boundary. Headers, setup, preparation, product traffic, rendering and Internet latency are outside these measurements.

- Five workspaces per process, each with a fixed person key and a separate delegated agent. Both read Drive files and Candor evidence. The third read is a Billing summary for the person or a Cards listing for the agent.
- Every combination discards two warm-up pairs, then retains sixteen paired trials. The first mode alternates within each workspace. The starting mode and principal alternate by workspace. Each run checks equal text, structured data and label sources, distinct receipts, the correct workspace marker and zero command rows.
- Each process checks 1,080 policy decisions, 1,080 action exchanges and 1,110 listing exchanges including preparation and warm-up. Both paths charge the same action count. The fixture also checks that reusing an enrolled agent ID in another workspace fails.

Replay the [three retained runs](mcp-group-trials.json) with `pnpm mcp:bench:groups:report`. To collect new results on one runtime, redirect three complete `pnpm mcp:bench:groups` runs to separate files and run `node apps/mcp/bench/read-group.mjs run1.log run2.log run3.log`. Keep fresh measurements separate. The report uses nearest-rank quantiles, in microseconds, with total bytes below. Each row includes 240 observations on Node 24.22.3.

| Caller | Path | p50 µs | p95 µs | p99 µs | Maximum µs | Request bytes | Response bytes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Fixed | Separate | 122,594 | 192,736 | 212,482 | 340,755 | 324,960 | 327,234 |
| Fixed | Group | 87,246 | 135,659 | 169,677 | 198,624 | 186,480 | 340,185 |
| Agent | Separate | 99,361 | 162,052 | 225,652 | 376,229 | 323,520 | 311,646 |
| Agent | Group | 73,928 | 148,749 | 211,570 | 400,156 | 185,040 | 320,037 |

Grouping was faster in 229/240 fixed pairs (115 when first, 114 when second) and 220/240 agent pairs (110 in each order). Median paired savings were 37,184 and 24,586 µs. Response bytes alone increased. Combined body bytes fell in every pair, by 19.25% and 20.48% in total respectively. These measurements describe hosts that opt into structured delivery. Text mirrors can erase the saving.

The second agent run had a slower grouped p95 (172,976 vs 158,258 µs). The worst agent time also increased overall. The trials share processes and caches and use small deterministic data. They establish neither independence nor a universal speedup. Test actual data sizes, provider costs, concurrency and upper percentiles on each deployment before selecting a path.

## Local record access

28 December 2026. Run `pnpm mcp:verify:local` under Node 22.13+ and `pnpm --filter @admetos/sdk exec vitest run test/mcp-local.test.ts`. The [product example](../specs/mcp-local.md) uses an in-memory SQLite database and generated signing keys. Both the workspace and the packed consumer execute the generated code. No product account or remote database is required.

**Signed paths.** The [generated tests](../../packages/conformance/templates/local-read/checks.mjs) cover two principal kinds in discovery and the three person roles plus an agent in the isolation test. Each uses the same record ID across two workspaces. Twenty permitted calls and eight denials cover object refusal, concurrent reads and revocation. A separately ordered withdrawal and restoration invalidates the earlier revision. The [SDK tests](../../packages/sdk/test/mcp-local.test.ts) also run 16 simultaneous calls, revoke only one workspace, then present the same signed requests again. Eight continue. Eight receive a refusal. The tests also cover an interrupted request, a changed grant, missing link, mismatched tenant, stale membership, reduced role, unexpected fields, missing preparation callback and wrong catalog.

**SQLite access matrix.** Enumerate 16 combinations of active state, tool permission, ACL presence and person role ceiling. For each, select one of four links, then two workspaces, two local actors, two principal kinds, two revision choices, two tools, four effective roles and four record IDs. The authorization and data queries both matched the independent predicate in all 32,768 cases. Sixteen returned a record. Each source and title matched. The four IDs represent a visible record, an administrator-only record, a hidden record and an absent record. One can find two outcomes that differ in just one of the 15 input bits for every bit in this encoding. Changing that bit can change the result. The conclusion is limited to this encoded model.

**Access paths.** SQLite reported one indexed search for identity and three each for the object and data queries. The test checks the plan via `EXPLAIN QUERY PLAN`. Foreign keys, immutable ownership and revision triggers refused inconsistent writes. This is a functional test with small tables. Verify data distribution, plans, write contention, identity freshness, replication and storage limits independently on the target backend.

### Adapter withdrawal

28 December 2026. Run `pnpm mcp:verify:adapters` and `pnpm --filter @admetos/sdk exec vitest run test/mcp-read-list.test.ts`. The [test harness](../../e2e/test/mcp-adapter-fixture.ts) obtains a fixed person key through the local Accounts form. A complete review runs on one gateway replica. A second replica checks every selected condition before dispatch. Each test uses one signed, linked read per product. Policy, storage, routes and data are local fixtures.

| Products | Initial groups | Mid-query withdrawals | Refusals on stale groups | Unique receipts | Delivered | Listings with repeated preparation | Listings with local selection |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 1 | 1 | 1 | 5 | 4 | 14 | 9 |
| 4 | 2 | 3 | 3 | 11 | 8 | 32 | 21 |
| 12 | 4 | 11 | 11 | 35 | 24 | 104 | 69 |

For N products, initial review and group execution use 2N listings. For each of N−1 pairs, withdraw one local link inside the query, retain only the unaffected result and test the stale group once. Both requests list both products. The stale one stops before policy, even for its healthy peer. A final conditional read of the survivor uses one listing. After issuer revocation a request stops before directory lookup. Total listings equal 6N−3. The comparison run prepared names again before each new group, each new pair and the survivor. Its additional N + 2(N−1) + 1 listings bring the total to 9N−4. Both paths retained 3N−1 policy decisions. This counts signed product listings, with no implied latency savings.

The SDK tests reject a copied report, a different review's name, duplicate or excess names and an apparently successful prefix of a blocked review. Changes to a selected copy cannot affect later selections. The [OAuth test](../../e2e/test/mcp-oauth-client.test.ts) accepts a selection under its reviewed consent and refuses it under another grant of the same client. Use withdrawn groups only as negative tests. Operators should stop after any change or gap.

## Group plan verification

28 December 2026. See [the proof, constraints and exact budget](../adr/0165-mcp-group-plans.md). Run from `platform`.

```sh
pnpm --filter @admetos/contracts exec vitest run test/mcp-read-group-plan.test.ts
pnpm mcp:verify:group-fleet
pnpm mcp:inventory:group-plans
pnpm mcp:bench:group-plans
pnpm mcp:verify:group-plans
```

### Independent assignment

The [test solver](../../packages/contracts/test/read-group-oracle.ts) enumerates every first pair or triple containing a name of the largest remaining app. Any partition can put such a group first. Apps of the same remaining size are interchangeable within each role. Subtract the chosen counts, recurse on the sorted remainder and add one request plus the actual listings and mixing to every surviving suffix. Dominated suffixes cannot help under additive costs. The empty remainder has one zero-cost solution. One name has none. No bound or reduction from the production solver enters the recurrence.

The memo key ranks the complete descending tuple. For each possible first size, the block of following keys has exactly as many elements as the number of suffixes with that maximum, remaining sum budget and app count budget. Include the empty suffix first. Compute these block sizes bottom up and sum the lengths of preceding blocks to rank a tuple. Equal result arrays share storage.

The ordinary suite compares complete frontiers for all **6,186** multisets with 1–5 names per app, at most 12 apps and at least two reads. These yielded **16,726** different choices counted across multisets. It checks the size-only API against every realized plan, 490 combinations of hard limits for twelve apps with two reads each and sharpness at all 701 valid pairs of total size and number of apps. The release-only [full test](../../packages/contracts/test/mcp-read-group-plan.exhaustive.test.ts) enumerates every permitted multiset through 64 reads. Allow additional CPU time. It verifies each name once, cardinality, pair and triple sizes, measured costs, every nondominated choice and the exact condition for zero mixed groups.

The direct planner and an earlier independent construction matched **4,636,057 distributions** and **11,365,216 cost choices**. Of these distributions, 539,672 used 64 names. Exactly 1,364,640 could avoid mixing altogether. The number with one through five choices respectively was 597,496, 1,911,616, 1,610,078, 470,081 and 46,786. The first choice used at most 29 listings and eight mixed requests. The worst-case bound was attained at all 701 size and app-count pairs.

The digest is `8c99129373dce7670e4584ee85dc26cfe188697c89d72c4dca2ecdc83dce73be`. Enumerate descending positive tuples in prefix order, visiting each child in order of increasing next size. Skip the empty tuple and the single read. Hash UTF-8 lines formed by the comma-separated sizes, `=`, comma-separated decimal scores in ascending order and LF. Each score is `10000 × requests + 100 × listings + mixed`. All counts are below 100.

### Signed delivery

The [fleet fixture](../../e2e/test/mcp-read-fleet.ts) uses the same Accounts form, signed checks and synthetic services as the [maximum discovery plan](#maximum-signed-plan). It confirms every request’s exact app set, names and scopes in the product listing. Review runs on one gateway. Delivery runs on a second replica with the original conditions. Counts below cover successful delivery after review. Each row uses a separate key. Revocation stops the next attempted group with HTTP 401 before directory lookup.

| Reads | Mixed groups | Requests and directory lookups | Exchanges | Product listings | Product calls and unique receipts |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 64 | 4 | 22 | 86 | 29 | 64 |
| 24 | 0 | 12 | 36 | 12 | 24 |
| 24 | 2 | 11 | 35 | 13 | 24 |
| 24 | 4 | 10 | 34 | 14 | 24 |
| 24 | 6 | 9 | 33 | 15 | 24 |
| 24 | 8 | 8 | 32 | 16 | 24 |

The first row attains both sharp worst-case listing budgets in the same run. Initial inspection of 53 reads from one app and one each from eleven others used 11 requests and 20 listings. The 24-read case uses two reads each from twelve apps. Initial inspection used four requests and twelve listings. Each app also had a read outside the fixed grant which stayed unavailable.

### Inventory calculation

The [catalog calculation](../../packages/contracts/bench/mcp-read-group-plan.mjs) counts every subset of two or more eligible names in the checked-in inventory. It uses the product of the per-app binomial coefficients as an exact integer weight for each size vector. A separate count verifies the number of subsets that can avoid mixing. For an app with `n` eligible names there are `2ⁿ − n` ways to select zero or at least two names. Multiply over apps and subtract one for the empty selection.

**Comparison.** The first option minimizes requests. Compare the total requests to separate single reads. For listings and mixed requests compare to canonical name order, taking triples except when four names remain, which uses two pairs. Both grouped strategies send the same number of gateway requests for each subset. Percent improvements are differences of totals divided by the comparison total. The last two columns are fractions of all subsets. Owners and admins have identical inputs and counts here.

| Caller and selection | Names | Size vectors | Fewer requests | Fewer listings | Fewer mixed groups | Multiple choices | Can avoid mixing |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Owner or admin · read list | 49 | 23,430 | 65.31% | 9.66% | 48.85% | 42.77% | 27.44% |
| Member · read list | 47 | 7,807 | 65.25% | 7.39% | 42.34% | 45.33% | 54.87% |
| Agent · read list | 48 | 15,618 | 65.28% | 8.83% | 48.28% | 37.09% | 27.44% |
| Owner or admin · all declared reads | 54 | 281,224 | 65.43% | 10.58% | 45.14% | 63.91% | 8.57% |
| Member · all declared reads | 51 | 62,489 | 65.36% | 8.56% | 42.65% | 48.31% | 17.15% |
| Agent · all declared reads | 51 | 93,736 | 65.36% | 8.81% | 43.99% | 48.09% | 6.86% |

For example, the owner read list represents 562,949,953,421,262 subsets. Canonical grouping uses 6,252,510,308,317,796 listings in aggregate. The first planned option uses 5,648,440,339,923,993. Choosing minimum listings first instead takes 5,609,020,414,264,890 listings with 39,419,925,659,103 additional gateway requests.

This is a calculation on name counts. The broader set includes declared reads that are ineligible for list-based grants or guarded execution. Even among eligible names a particular group may be unsafe, too large, disallowed or inappropriate to run. Never derive authorization or combine unrelated inputs from these totals. No traffic, latency or availability distribution was assumed.

### Local planner timing

One run each on Node 22.24.0 and 24.22.3, in that order in the table. Each case had 500 warmups and 5,000 samples in rotating order. Times include validation, planning and constructing every alternative. Quantiles use nearest rank. Heap estimates use the median of five changes in post-GC heap size while retaining 1,024 full sets of options over the same input strings. Timings and memory depend on the machine, runtime and garbage collection. No network, approval, schema investigation, token exchange or data read is included.

| Input | Options | Median µs | p95 µs | p99 µs | Retained bytes per set |
| --- | ---: | ---: | ---: | ---: | ---: |
| One pair | 1 | 2.01 / 1.83 | 3.32 / 3.10 | 6.36 / 7.40 | 432 / 432 |
| Twelve apps with two reads each | 5 | 18.04 / 16.19 | 47.47 / 38.65 | 210.95 / 187.12 | 9,153 / 9,143 |
| 53 plus eleven singles | 1 | 37.62 / 32.91 | 117.93 / 100.58 | 305.80 / 284.26 | 2,822 / 2,813 |
| Four apps with six and eight with five | 3 | 38.22 / 33.75 | 115.28 / 102.18 | 316.81 / 308.70 | 9,392 / 9,383 |
| Owner read list · 49 | 1 | 34.76 / 29.79 | 102.10 / 90.88 | 271.67 / 243.70 | 2,095 / 2,086 |
| Agent read list · 48 | 1 | 33.61 / 28.70 | 95.91 / 81.32 | 236.93 / 264.26 | 2,143 / 2,134 |

## Private read resolution

See [D563–D575](../adr/0166-mcp-private-resolution.md), [the private exchange](../specs/mcp-gateway.md#private-read-resolution) and [configuration](../runbooks/mcp.md#rolling-out-private-read-resolution). All results here use synthetic local identities, product data and vendor services. They make no claim about service-level objectives or capacity on a deployed edge.

### Correctness and size

Run `pnpm --filter @admetos/sdk exec vitest run test/mcp-resolution.test.ts` and `pnpm --filter @admetos/e2e exec vitest run test/mcp-resolution.test.ts`. These cover six products and 3,000 declarations, per-product dictionaries, independent reconstructed values, Unicode, malformed and out-of-range references, duplicate names, extra or missing tokens, the exact expanded byte boundary and one byte over it. Real local handlers exercise ordinary and private discovery, key redemption, agent delivery, proof-bound OAuth grant replacement, live access changes, mixed routes, metadata retention, same-scope name reduction and one-use listing grants.

A separate negative suite presents 22 malformed responses or transport failures. Each makes one attempt, no ordinary retry, no downstream listing and no policy request. This includes wrong workspace on an empty result, a previous request digest, a swapped token, changed unselected declarations, a wrong destination, oversized response, redirect and issuer outage. The gateway independently checks the selection and current product identity. Signature verification remains mandatory at the product.

### Accounts work

`pnpm mcp:bench:resolution:cost` counts calls to Accounts and SQLite statement preparations on the in-memory issuer. It measures URL query plus request body and response body separately. It excludes headers, TLS, key redemption and subsequent record delivery. The workload warms each method once. Each measured row used **two requests and five statements** with a separate directory, **one request and four statements** with a combined lookup. All five pairs produced identical guarded check results. A statement count is not a D1 row read count or a cost estimate.

| Caller | Private products | Separate query and body | Combined query and body | Separate reply | Combined reply | Total byte change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Fixed key | 1 | 1,268 | 1,440 | 1,724 | 1,959 | +407 |
| Fixed key | 3 | 2,125 | 1,796 | 6,011 | 5,126 | −1,214 |
| Agent | 1 | 1,439 | 1,611 | 6,308 | 6,909 | +773 |
| Agent | 3 | 2,288 | 1,961 | 13,759 | 13,279 | −807 |
| Agent | 6 | 3,382 | 2,510 | 32,700 | 26,268 | −7,304 |

These are fixture observations on Node 24.22.3. Sizes can vary with identifiers, grants and signatures. For comparison, the initial representation encoded the entire grant and credentials together. Its six-product reply used 40,107 bytes. The final format uses direct references to prior identical policy bodies and transmits each compact JWT once. The first occurrence of a policy body must be literal. With fixed row order, every duplicate can reference that first index. It has the fewest decimal digits of all eligible prior positions and fits in three characters, less than any valid full declaration body. This minimizes payload length within this specific table format.

### Local Worker measurements

Run `pnpm mcp:bench:resolution` with no other local workload. Both gateways use the same compiled code, dispatch mechanism, named Accounts entrypoint, D1 and Durable Object namespaces, policy floor and product Workers. Disable listing retention for both. Compare `on` with `private-reads`. Six isolated workspaces each use a fixed person key and a delegated agent. Each pair checks the same three schemas, delivers one guarded Drive read, or delivers a guarded group of three. The two other products are Candor and either Billing or Cards. Rotate task order, alternate which gateway goes first, discard two warm-up rounds and keep eight rounds. Each timed call uses one SDK request. Compare product content, actor-specific workspace data, names and provenance. Check each untrusted-output timestamp inside its own delivery interval. Distinct receipts and timestamps can differ across requests.

One run checks 744 host operations including initial preparations and warm-up, 960 policy decisions, 960 action grants and 1,728 listing grants. Neither path combines action grants. Three measured processes retain 864 pairs, 1,728 durations in total. Replay [the observations](mcp-resolution-trials.json) with `pnpm mcp:bench:resolution:report`. To capture a separate dataset, redirect three completed commands to different logs on one runtime and run `node apps/mcp/bench/read-resolution.mjs run1.log run2.log run3.log` with that runtime. The importer requires complete runs and rejects repeated sequences, bad order, unknown fields and out-of-range measurements.

The table uses nearest-rank microseconds per method, with 144 pairs per row. Positive paired savings mean the combined request finished sooner. The last column counts the workspace and process blocks with positive median paired savings out of 18. Calls within a block share state.

| Caller and task | Separate p50 / p95 / p99 / max | Combined p50 / p95 / p99 / max | Faster | Median paired saving | Positive blocks |
| --- | --- | --- | ---: | ---: | ---: |
| Fixed key · check three | 40,197 / 63,030 / 83,617 / 101,683 | 37,065 / 55,361 / 66,384 / 72,872 | 105 | 3,239 | 15 |
| Fixed key · single | 49,771 / 81,676 / 145,504 / 150,395 | 47,736 / 94,116 / 109,826 / 115,734 | 87 | 1,893 | 9 |
| Fixed key · group | 85,235 / 147,930 / 171,169 / 177,069 | 85,414 / 123,567 / 185,348 / 230,384 | 82 | 2,052 | 10 |
| Agent · check three | 32,733 / 53,334 / 72,722 / 342,530 | 29,533 / 64,819 / 122,810 / 349,936 | 98 | 2,655 | 13 |
| Agent · single | 42,348 / 66,437 / 85,502 / 129,833 | 42,398 / 78,500 / 122,311 / 167,499 | 66 | −638 | 6 |
| Agent · group | 77,300 / 115,983 / 132,610 / 206,520 | 77,387 / 115,933 / 158,767 / 176,681 | 77 | 520 | 10 |

In these three Node 24.22.3 runs, combined resolution finished sooner in 515 of 864 pairs, 251 when it ran first and 264 when second. The strongest paired result was checking three tools, 203 of 288. Median paired savings were positive in 63 of 108 blocks. The median of differences and the difference of medians measure different things. High-percentile latencies sometimes increased, particularly for agent checks and single-agent reads. The local sample does not justify switching every deployment.

An independent replay split each task and principal by process and which version ran first. In these 36 cells of 24 pairs, the combined method had the better or tied median in 27 and p95 in 19. Neither mode minimized the median, p95 or maximum in every cell. Each of 108 single-omission checks halted the comparison and identified the missing cell. This is a finite comparison of the observed samples. Production planning needs latency, service call costs, CPU, memory and tail requirements for the intended workload.

## Read grant verification

28 December 2026. [Design and counting invariant](../adr/0167-mcp-read-grants.md). Run on a local frozen install. The large history test is opt-in. The normal suite keeps all predicate combinations and a smaller prefix set.

```sh
pnpm mcp:verify:read-grants
pnpm --filter @admetos/accounts exec vitest run test/mcp-fixed-read.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-migrations.test.ts
pnpm mcp:check:browser
pnpm mcp:schema:local
pnpm mcp:workerd
```

- [History test](../../apps/accounts/test/mcp-read-grants.test.ts). Use the actual authorization write and SQLite triggers. For limits 1, 3 and 5, branch on normal authorization, lost response, audit failure, wrong owner, wrong workspace, wrong key, expired grant deadline, wrong limit and revocation. Compare each stored count, revocation flag and ordered audit with the model at every nonempty prefix through length five. The 199,287 prefixes produced 10,701 acknowledged grants, 10,701 committed with lost acknowledgements, 10,701 aborted audits, 145,041 refusals and 22,143 revocation attempts. The transcript SHA-256 was `d6dfbf39403096a70aeca7ab80d0eab7b2e570d19dc4aec613d5ab31b4f2093d`. This is a deterministic fixture, so those counts do not estimate production failure rates.
- Independent check. For a path, count acknowledged and lost attempts in the substring before its first revocation. Clamp the sum at the cap. Use the strict prefix to determine eligibility for the final operation. This formula reproduced the full transcript. On the 256 combinations of owner, workspace, key, limit, remaining capacity, active state, valid time and audit, exactly one committed, one aborted and 254 were refused. A projection omitting any one condition merges two different decisions. A separate real ledger admitted 10,000 distinct consecutive ordinals and refused 10,001.
- [Issuer tests](../../apps/accounts/test/mcp-fixed-read.test.ts). A burst of 24 requests for the remaining six grants across two audiences admitted exactly six. Discovery, pre-authorization refusals and a rolled-back audit spent none. An interrupted response after commit spent one. A silent audit skip failed closed. Two keys for the same person with equal ceilings retained disjoint private references and separate sequences. The original receipt remained available after exhaustion. Confirmation refused every tested malformed or changed limit.
- [Browser](../../e2e/test/mcp-permissions-browser.test.ts) and [Worker](../../e2e/test/mcp-workers.test.ts) checks. The 375 and 1,280 pixel screens exercised explicit limits and receipt download. Two compiled gateway replicas requested two independent groups of two with only three total grants available. Exactly three reads returned successfully, one group completed, exactly three numbered authorizations shared the creation reference and subsequent discovery returned 401. No assumption about the winning member.
- [Migration regression](../../e2e/test/mcp-migrations.test.ts). Twelve cases passed with existing installations, clean installs and rollback. The earlier uncapped view still worked. The local D1 rehearsal covered all 11 databases, 82 migrations and 444 objects through Accounts 0029. Contract `sha256:c1fb38785df6757dc3d8e0da93a29368aa56858d764036f02b5ebfa27309cf6f`. Recompute for any later source.

These checks leave production failover, real D1 contention, credential handling by each client and operator restore procedures to the [target exercise](../runbooks/mcp.md#read-grant-rollout).

## One receipt

28 December 2026. [Scope and assumptions](../adr/0168-mcp-exact-receipts.md). All tested material is synthetic.

```sh
MCP_EVIDENCE=1 pnpm --filter @admetos/conformance exec vitest run test/mcp-receipts.test.ts --silent=false
pnpm --filter @admetos/accounts exec vitest run test/mcp-fixed-read.test.ts
pnpm mcp:check:browser
```

- The [receipt tests](../../packages/conformance/test/mcp-receipts.test.ts) verify canonical byte equality, target, revision, nonce, freshness of the original deadline at issue, graph state, expected count, all apps, names, scope unions and the fixed per-tool assignment. The tests include editing caller inputs during verification, a swapped scope assignment, a changed pin under an earlier fingerprint, files with links, oversize data, duplicate fields, byte-order marks, altered targets and 64 reads across 12 apps. The CLI tests block network access and check that output omits private contents and paths.
- The grid enumerates all 343 assignments of nonempty subsets of three scopes to three tools. One matches both checks, 264 more match only grouped scope evidence and 78 fail both. The recorded [inclusion-exclusion calculation](../adr/0168-mcp-exact-receipts.md#reproduction) matches the observed counts. When all nine memberships are expected, removing any one membership leaves a second valid assignment with the same union. All nine are necessary to distinguish that approval in this finite model.
- [Accounts in Chromium](../../e2e/test/mcp-permissions-browser.test.ts) downloads a new fixed receipt with scripts off and verifies it with the separately displayed audit fingerprint. A grant mismatch or substituted tool fails. The [toolkit](../../integrations/mcp/test/console.test.mjs) exercises exact, grouped and audit-only checks including failures and a deliberately delayed file read. It clears the form on close and navigation and makes no external requests. The tested viewports were 390 and 1,440 pixels in light and dark modes. Client-specific file pickers and native host verification remain separate rollout checks.

## Fixed argument verification

[ADR 0169](../adr/0169-mcp-fixed-inputs.md) adds a stricter, optional person key. Reproduce the checks on a frozen checkout.

```sh
pnpm --filter @admetos/contracts exec vitest run test/mcp-{read-inputs,comparison}.test.ts
pnpm --filter @admetos/accounts exec vitest run test/{access-keys,mcp-key-recheck,mcp-fixed-read}.test.ts
MCP_EVIDENCE=1 pnpm --filter @admetos/sdk exec vitest run test/mcp-inputs.test.ts --silent=false
pnpm --filter @admetos/conformance exec vitest run test/mcp-receipts.test.ts
pnpm mcp:check:python
pnpm mcp:check:browser
pnpm mcp:bench:keys
```

The [contract cases](../../packages/contracts/test/mcp-read-inputs.test.ts) check all widths through one beyond the maximum, the UTF-8 limit, numeric round trips, credential exclusions, nested shape, argument order, product and name substitutions, incomparable salts and slot alignment for subsets. The [issuer cases](../../apps/accounts/test/mcp-fixed-read.test.ts) check a changing confirmation, replay, other user, missing or exchanged slot, ordinary comparison candidate against an input-bound row, grant accounting and both capped and uncapped keys. The marker from a synthetic file name occurs once in the escaped preview and nowhere in the serialized Accounts database.

The [product matrix](../../packages/sdk/test/mcp-inputs.test.ts) enumerates all 4,096 combinations of 12 binary choices. Every current request digest is formed independently of the approval. An input must agree with the original object, the presented receipt with the signed receipt, and eight other predicates must be sound. Four combinations meet all conditions, 4,092 fail. Each of the twelve signals separates at least one admitted row from a denied row with the same remaining inputs. This is a finite decision test with synthetic verified claims. The separate [compiled Worker test](../../e2e/test/mcp-workers.test.ts) issues a real local credential and checks exact Drive access to two records visible to the same principal. Group mismatch, changed bytes, omitted limit and changed file stop before consuming a grant. The signed [Python fixture](../../e2e/test/mcp-python.test.ts) verifies a one-use approval with the ASGI adapter.

Chromium exercises a script-free form and downloads a private receipt from Accounts. The offline toolkit tests include phone and desktop, light and dark, clearing, argument mismatch and independent audit-only checks. A locally prepared read list download excludes the values.

### Cost of argument commitments

Three [compiled issuer comparisons](../../e2e/test/mcp-key-load.test.ts) on 28 December 2026, Node 24.22.3 with local workerd. In each cell both keys restricted the same person to the same fixed list with one read grant. Only the restricted variant pinned its arguments. Width 12 used three products and an 8 KiB setup form padded with JSON whitespace. Each cell used eight warm-up pairs then 80 measured pairs in alternating order. Verification after each timed token request checked a distinct signed identity and exactly the expected commitments. Across the three passes all 2,112 redemptions generated matching use audits and none spent an action grant.

Positive paired differences mean longer redemption with arguments pinned. Timings are milliseconds. Each triple is in pass order. Signed sizes are maximum gateway-token bytes without HTTP framing.

| Reads | Recheck | Median paired difference | Plain p95 | Restricted p95 | Slower of 240 | Token bytes |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1 | read | -0.104 / 0.095 / -0.110 | 15.636 / 19.824 / 28.448 | 18.154 / 18.267 / 24.035 | 121 | 705 → 921 |
| 1 | compare | 0.669 / 1.329 / 1.002 | 15.017 / 13.702 / 19.440 | 15.625 / 19.112 / 19.367 | 175 | 705 → 921 |
| 12 | read | 0.487 / 0.345 / -0.742 | 16.111 / 17.772 / 29.739 | 17.778 / 18.474 / 23.580 | 133 | 751 → 2053 |
| 12 | compare | 1.269 / 0.834 / 0.532 | 17.824 / 16.972 / 31.477 | 18.386 / 18.289 / 23.549 | 154 | 751 → 2053 |

Restricted redemption was slower in 583 of 960 measured pairs. In `compare` mode all six median differences were positive. The ordinary fixed key can use a previous scalar comparison, while the restricted path deliberately reads the table anew. Tail measurements varied. These samples cover key redemption, exclude downstream work, and carry no deployment latency guarantee.

A separate local development comparison placed Accounts from `2117dad29a0f` and the revised compiled Accounts against the same D1, holding the recheck mode constant and swapping the two code slots. Two passes per mode used 24 warm-ups, 256 stable pairs and 128 pairs with a workspace rename between pairs. For ordinary keys the median paired differences were +0.109 ms stable and −0.042 ms renamed in `read`, −0.034 ms stable and +0.062 ms renamed in `compare`. Stable `compare` p95 increased from 17.353 to 18.418 ms. There was no consistent speedup. Remeasure before inferring production capacity.

## First OAuth read selection

[ADR 0170](../adr/0170-mcp-consent-reads.md) covers an optional first connection without a scope-only interval. Local checks on 28 December 2026 used the pinned provider and synthetic tenants.

- Run `pnpm --filter @admetos/accounts exec vitest run test/mcp-consent.test.ts test/mcp-consent-reads.test.ts`. The [read selection tests](../../apps/accounts/test/mcp-consent-reads.test.ts) include malformed, repeated and missing fields, wrong origin, preview replacement, unchanged-looking parent edits, changed membership, deadline, two concurrent tabs, stale ordinary review, same-scope sibling, short parent, optional refresh, grant rotation and replay. All ten ignored or aborted writes across selection, consent, original approval and each audit left none of the five rows. Explicit fresh attempts after rollback succeeded.
- One test captures the exact final SQLite statement and bindings from the provider, substitutes zero returned rows and checks for no code. It then replays the statement in local savepoints for all `2^15 = 32,768` combinations of changes to role, membership version, verification, team, duplicate membership, workspace, session, proof mode, registration revision, parent revision, prior selection, prior consent, two audit faults and a missing immutable approval. Only the unchanged case returned an id and inserted all five rows. No partial result occurred. `MCP_EVIDENCE=1` reports only the axis labels and six-bit outcome per case. An independent finite information check matched all cases and found that losing any one axis creates two indistinguishable inputs with different decisions. This tests the enumerated cases on one schema and provider version.
- The [script-free browser test](../../e2e/test/mcp-permissions-browser.test.ts) ran in Chromium with `MCP_BROWSER_TEST=1`, intercepted synthetic Accounts requests, 375 and 1,280 pixel widths, choice and paste, a previously checked write permission, a restart, seven same-origin form submissions, no asset referrers and no external destinations. The first token had `openid context:read`, one visible read and no refresh. A wider client edit, another review with the default retained and a separate explicit release changed only new grants. The existing editor also passed its 26 form submissions.
- The [migration tests](../../e2e/test/mcp-migrations.test.ts) passed 13 cases. The new view preserves prior consent, rejects inconsistent scope unions in either direction, checks time, type, shape and audit, and remains empty. `pnpm mcp:schema:local` matched all 11 local D1 databases, 83 migrations and 451 objects with [schema version 2](#schema-query-version-2). Accounts had 30 migrations and 134 objects.
- `pnpm mcp:workerd` exercised all 11 compiled Workers. The [proof-bound host](../../e2e/workerd/oauth.ts) requested Drive read and app permissions, write, events, sign-in and refresh. After a two-product selection, refresh and wider editable settings, [the gateway](../../e2e/test/mcp-workers.test.ts) listed `drive_list_files` and `candor_evidence_list` and reported `drive_search_files` unavailable. Both approved calls returned successfully in a guarded group. Blocking the last of 32 teams refused the next use of the same prepared group. Health totals reflected both groups and the separate key controls.

- The tests cover pending codes, silent authorization, explicit release for subsequent sign-ins, retained grants after refresh, the original deadline, setting a client to off, withdrawal, revocation, a concurrent change between persistence and code delivery, a missing release audit and seven incomplete or inconsistent database states. A changed callback, sender mode or disabled registration stopped earlier access and refresh even if changed back. Genuine and stale grants are checked by the live issuer. The [SDK test](../../e2e/test/mcp-oauth-client.test.ts) accepts the narrowed grant and a refreshed token through DPoP, preserving an earlier guarded check.
- Owner export includes the first selection. A different member receives no such row. The exported approval omits the nonce, grant id, consent id and tokens. Provider revocation cascades through the approval and grant table. This check uses two active grants from the same client.

None of these checks registers a live client, establishes a cloud-origin trust relationship or proves a particular vendor accepts a narrower scope set. Verify each host in a staged tenant before release.

## Schema query version 2

On 28 December 2026, [the source verifier](../../integrations/mcp/schema_check.py) and `pnpm mcp:schema:local` matched 11 local Wrangler D1 databases with 83 migrations and 451 explicit objects. The version 2 contract was `sha256:84b904555f2b444c77a8068d44dc9cf528e26ece272448c12d4573af4e636a28`. The Accounts contract alone was `sha256:dacb76dc459f0e99c233f2691986451b9d42c31e172a8eada7355fa81493c506`. These are rehearsal values. Recompute from a trusted release and verify the intended targets.

The generated statements ranged from 3,577 to 62,367 bytes, each with one terminating semicolon. Comparing the same set of 134 Accounts objects and 30 migrations, version 1 required 101,746 bytes. The smaller version 2 statement uses 39,379 fewer bytes, a 38.7% reduction for this input. The upper bound remains 98,304 bytes per individual query, plan index and result.

Run `pnpm mcp:schema:test`. Seven [checks](../../integrations/mcp/test/schema_test.py) cover read-only authorization, drift, wrong migration order, mixed targets, modified statements, oversized and malformed responses, SQL separators, quoting, control characters, multi-byte characters and exact hexadecimal reconstruction. [ADR 0171](../adr/0171-mcp-schema-v2.md) explains the version change. Historical reports below or above this section can refer to earlier inputs.

## OAuth approval work

[ADR 0172](../adr/0172-mcp-approval-work.md) keeps a single SQLite statement. `pnpm mcp:bench:consent` runs the [current Accounts fixture](../../apps/accounts/test/mcp-consent-load.test.ts) with 24 warm-up pairs and 160 measured pairs in each case. The first OAuth grant retains an original read approval. A separate, later consent explicitly follows the current client settings. The changed case edits those settings to inherit and therefore offers an additional tool to the later grant. Compare the **same kind of grant** across revisions.

For the 28 December 2026 comparison, run `pnpm mcp:bench:consent:report` to validate the [paired observations](mcp-consent-trials.json) and reproduce every count, byte size and nearest-rank quantile. The [report code](../../apps/accounts/bench/consent.mjs) requires all 32 cells. Four fresh Node 24.22.3 processes used SQLite in memory. Each process loaded both Accounts implementations against the very same identities, clock and database. The two [source checkpoints](#source-checkpoints) are `6069f148ba03` for the baseline and `5b91fbba5029` for the revised implementation. For each implementation the file records SHA-256 over concatenated bytes of `apps/accounts/src/{mcp.ts,mcp-identity.ts,mcp-boundaries.ts}` in that order, without separators.

Each cell rotates four sequences, offset by the process index. Read each four-digit order from left to right. `0` and `1` denote ordinary before and after, `2` and `3` limited before and after. The orders `0132`, `1203`, `2310` and `3021` balance positions and immediate predecessors within each block. Discard 48 blocks per cell and time 240 more. Each saved row is in numeric treatment order regardless of execution order. Measure `resolveAuthority` through product filtering, excluding token verification, login, instrumentation, network, D1 transport and product execution.

| Grant | Pairs | Faster | Tied | Lower p50 / p95 / p99 out of 8 cases |
| --- | ---: | ---: | ---: | --- |
| Ordinary | 7,680 | 5,760 | 9 | 8 / 7 / 6 |
| Original read approval | 7,680 | 4,714 | 16 | 8 / 6 / 7 |

The largest fixture uses 64 reads, 12 products, 32 teams and six requested products. With unchanged rules, the limited lookup's result rows went from 81,489 to 71,152 UTF-8 bytes serialized as JSON objects. Median time went from 1,985 to 1,852 μs. The p99 grew from 4,672 to 5,698 μs. A one-read lookup with one requested product transferred 253 fewer bytes. Edited documents and ordinary grants have no byte savings. The small transfer reduction alone gave mixed times in a preliminary process-by-process comparison. The paired comparison includes skipping unused callback fingerprints.

The paired timing fixture has no workspace client policy. A separate test instruments fingerprint calculation through policy enrollment, changes and removal, proof requirements, deliberately mismatched pins and invalid stored rules. A policy always incurs the full registration work. No result is a production latency objective. The compiled Worker exercise also passed with the limited two-product host and later revocation.

As a cross-check, split the 16 cases by process and within-block order. Each of the 256 resulting comparisons contains 60 pairs. The revised median is lower in 234, and its p95 is lower in 181. For each version calculate its largest loss to the faster version at that point. These worst observed median losses are 247 μs before and 210 μs after. For p95 the corresponding losses are 2,705 μs and 1,897 μs. Neither implementation wins every comparison. The experiment does not justify choosing different authorization logic based on host timing or accepting a particular tail delay.

## Safety limits

[ADR 0173](../adr/0173-mcp-safety.md) covers four active levels, including the ordinary setting. On 28 December 2026, local synthetic identities, local issuers and the reviewed eight-product declarations produced these checks.

- `pnpm mcp:verify:safety` exercises [16,384 evaluator combinations](../../packages/contracts/test/mcp-safety.test.ts). The fixture uses four layers with four possible levels and six independent switches. Direct set intersection reproduces every observed result. In this fixture a basic product read was visible in 324 combinations, the mixed-use read in 128, the write in eight and the graph in 12. These are exhaustive counts of the fixture. They say nothing about real usage frequency.
- `MCP_SAFETY_AUDIT=1 pnpm --filter @admetos/accounts exec vitest run test/mcp-safety.test.ts --silent=false` captures the exact final prepared release statement and bound values on synthetic data. Varying 13 conditions across 8,192 states gave one authorized release with its revision and audit event, 8,191 refusals and zero partial transitions. Separate tests include same-session consent, another login of the same actor, origin, closed fields, missing acknowledgment, actor substitution, an earlier saved byte change, concurrent writers, key revocation, team deletion and agent retirement. Both 64 KiB and 512 KiB documents can pause and resume at their exact reserved size. Pre-upgrade choices one byte into the reserve require explicit handling.
- The [inventory check](../../e2e/test/mcp-safety.test.ts) ran 125 declarations × four roles × two selection forms × four levels. The union of eligible tools by level is 0 paused, 12 basic, 50 product reads and 125 with no extra limit. No single role is promised that union. The assertion checks exact names and the surviving scope union.
- `pnpm mcp:workerd` ran all 11 compiled Workers. The proof-bound OAuth token had a retained Drive and Candor approval. Basic reads left Drive visible. A pause removed both. Product reads and later restoration returned both without exposing `drive_search_files`. Two previously prepared groups stopped before any new policy request. A later team restriction still worked.
- [Chromium](../../e2e/test/mcp-permissions-browser.test.ts) with scripts disabled exercised controls at 375 and 1280 CSS pixels, including two competing forms, three unchecked release acknowledgments and activity details. All ten submissions used the expected origin, with no external requests or asset referrers. The [offline console](../../integrations/mcp/test/console.test.mjs) verified one paused receipt and two paused revisions with different hidden installation fingerprints.
- The migration check passed 14 cases. The local schema comparison matched all 11 databases, 84 migrations and 452 explicit objects. The contract after 0031 is `sha256:3d325c75dfd0968cd5df6c021e08ea4f1d77ac84baeaaf1b0eb02a979edaec36`.

This evidence establishes behavior on the tested builds and local stores. It makes no claim of instantaneous revocation of previously signed actions or product credentials.

### Repeated installation bindings

[ADR 0174](../adr/0174-mcp-binding.md) retains only the ordered JSON for an immutable, byte-matched public declaration array. The [contract tests](../../packages/contracts/test/mcp-binding.test.ts) compare 16,384 field subsets in forward and reverse insertion order with the earlier encoder, one pre-change fingerprint and 64 combinations of installation edits. They also count encodings and digests at the exact retention threshold. Two warm readers with different grants are exercised in [Accounts](../../apps/accounts/test/mcp-declarations.test.ts). The [end-to-end fixture](../../e2e/test/mcp-binding.test.ts) checks all 125 tools, four products of 500 tools and a fifth that forces eviction. The owner sees seven products. Messaging requires an agent.

Run `pnpm mcp:bench:bindings:report` to replay [the measurements](mcp-binding-trials.json). For a new local series use `for i in 0 1 2 3; do MCP_BINDING_OFFSET=$i pnpm mcp:bench:bindings; done`. Each process rotates both fixture and phase order. Each cell discards 12 warmups and records 96 pairs in alternating order. The ordinary path runs the same canonical encoder and previous declaration reader with preparation disabled. The prepared path allows the new fragment. The table gives nearest ranks on 384 pairs per row in integer microseconds on Node 24.22.3.

| After registration parsing and binding on a previous request | Extra text bytes charged | p50 ordinary / prepared | p95 ordinary / prepared | p99 ordinary / prepared | Prepared faster |
| --- | ---: | ---: | ---: | ---: | ---: |
| All eight apps | 47,196 | 1,135 / 728 | 2,173 / 1,511 | 4,234 / 3,655 | 364 |
| Connections | 25,060 | 286 / 117 | 524 / 197 | 773 / 393 | 375 |
| Research | 3,660 | 124 / 88 | 233 / 173 | 763 / 697 | 342 |
| 2,000 tools | 503,144 | 5,128 / 735 | 10,220 / 1,574 | 16,156 / 2,796 | 383 |

The `warm` phase repeats registration equality, assembly of the live installation and owner policy checks for up to 32 named tools per app. `policy` uses assembled products, `cold` uses a new reader, and `parse` omits the binding on that first request. No SQL, inter-service RPC, token signing, network or product query is timed. Cold p50 rose from 2,610 to 2,661 µs for all eight and cold p99 rose from 53,387 to 64,313 µs in the large case. Total parse time increased in all four fixtures.

Let `S` be summed warm savings and `C` the larger of the two summed cold penalties with and without a binding. For the same sample count, the smallest nonnegative integer `h` with `h × S > C` was one in each pooled fixture. A separate finite decision replay split costs by fixture, first operation, process and pair order. Across these 64 positions the new path used less summed time in 30 with zero repeats, 60 with one, 62 with two, 62 with four, 63 with 16 and 64 with 64. These are measured costs under a chosen mix. There is no guaranteed break-even count on production traffic.

### Single-use read evidence

For [ADR 0175](../adr/0175-mcp-redemptions.md) on 28 December 2026, `pnpm mcp:schema:local` matched all 11 databases, 92 migrations and 476 explicit objects. The schema fingerprint was `sha256:76a480bc978fe9918a8e20b2ded91d7478a52095c2a5eb965010325c34c87b68`. [Migration tests](../../e2e/test/mcp-migrations.test.ts) passed 22 cases including rollback, both new columns, uniqueness, cleanup limits and marker retention.

- `pnpm mcp:verify:redemptions` on Node 22 and 24 ran the [actual SQLite driver and dispatch guard](../../e2e/test/mcp-redemptions.test.ts) through every nonempty prefix of length up to five on a ten-event alphabet. Two handles, a statement abort, lost acknowledgment, cancellation, late acknowledgment, two clock offsets, expiry and cleanup produced 111,110 prefixes. The final step admitted 242, consumed without dispatch in 363 and stopped without a new consumption in 110,505. Cleanup removed an old marker in 6,050. No history dispatched twice. A separate prefix formula reproduced the transcript `64969d0594629be3fdf4a2bbdc330dd7e30f141df2959c3ceaaa528551912cd2`.
- `pnpm mcp:workerd` ran 11 local Worker bundles. The two gateway replicas exhausted three grants during competing groups. Three product redemptions were present. Four exact-input reads added four. Other reads added none. `verifyMcpReadRedemptions` then ran the shared store check on the local primary. The same check passed the generated SQLite starter, disposable PostgreSQL and an isolated Convex backend. Each run uses 32 contenders, 34 unique commitments, 65 refused repeats, expiry bounds and a new handle.
- [TypeScript](../../packages/sdk/test/mcp.test.ts) split one signed credential across two implementations. One handler ran in 32 attempts. [Python](../../integrations/mcp/python/tests/test_product.py) used separate SQLite connections and also admitted one in 32. With wheel `0.9.0rc3` on Python 3.11, 3.12 and 3.13, all 17 unit tests and the [signed gateway test](../../e2e/test/mcp-python.test.ts) passed. A new process confirmed the actual issuer ticket using the TypeScript schema. A second delivery and a missing primary both denied dispatch.

These fixtures do not exercise regional failover, network partitions against a deployed primary, malicious product code, compromised keys or a clock rollback beyond the retention margin. The [rollout procedure](../runbooks/mcp.md#single-use-read-rollout) includes independent checks before opening a route.

### Read wave schedules

Run `pnpm mcp:verify:waves`. [The test](../../packages/contracts/test/mcp-read-schedule.test.ts) computes minimum depth by consuming all legal single-wave shapes on a grid of pair and triple counts. It tightens both caps and checks the full output permutation at the optimum. The closed-form [calculator](../adr/0176-mcp-waves.md) uses balanced counts.

On 28 December 2026 Node 22 and Node 24 reproduced all 8,952 count and limit combinations. There were 1,023 impossible cases and 7,929 feasible cases checked in three input orderings each. In 1,716 cases the simple lower bound from total groups and total reads was too optimistic. An independent enumeration using sums of reachable wave compositions reproduced `f46d917cb9c83bfc3181aa18dfa2f9fcaa3edd0f2da9d6fdd838a31488e52e0a`. With eight groups, a width of two requests and a five-read limit, every group's size can affect whether four waves suffice. The independent check varied all 256 shapes.

### Read plan execution

Run `pnpm mcp:verify:runs` for the [wire tests and finite runner model](../../packages/sdk/test/mcp-read-plan.test.ts). Run `pnpm --filter @admetos/e2e exec vitest run test/mcp-fleet.test.ts test/mcp-oauth-client.test.ts` for signed fixtures and `pnpm mcp:workerd` for local compiled Workers.

On 28 December 2026 Node 22 and Node 24 agreed on all 84,035 histories. The runner receives five already-validated group outcomes in three waves of one, two and two triples. Each group has seven possible observations. These are success, refusal, rejection of the send, one omitted member, one tool error, one unconfirmed member or success with a receipt shared by any other instance of the same observation. Vary cancellation before starting, during each wave and never. Only the observable prefix up to a stop is needed. Exercise each of the 701 distinct prefixes in both settlement orders within paired waves. The separate wire tests cover response validation and plan identity.

The reference calculation uses reachability of the three wave boundaries from prefix predicates. It reconstructs the final receipt attribution across every started group. Both approaches measured 96,824 local group starts, 38,606 cancelled reports and 12 complete reports, including cancellation with every result already confirmed. The remaining 45,417 stopped. These proportions come from exhaustive input enumeration, with no claim about production mix. The ordered state and receipt digest was `4ee420e865f8a9daddef6b5d960da8575c2335a8a8ac27ff3cbefc84ac678c58`. In the shared-receipt submodel each of the prior three receipt observations and the cancellation state can independently decide whether the final wave can start.

The maximum signed fixture checked 64 reads across 12 synthetic apps, then used 22 requests in ten waves of at most three groups and eight reads. It saw 29 fresh product listings and 64 unique receipts. A second serial preview after revocation stopped on the first attempted request with zero further product calls. The OAuth test exercised refresh, session separation and disconnect. Local workerd allowed one reviewed Drive and Candor group and stopped another after a client pause. No live accounts, production keys or external client certifications are involved.

### Combined read planning

Use `pnpm mcp:verify:joint` for the regular comparison and `pnpm mcp:verify:joint:all` for the extended [assignment check](../../packages/contracts/test/mcp-read-run.exhaustive.test.ts). The regular tests compare the [planner](../adr/0178-mcp-joint.md) to a recurrence enumerating possible first requests. They preserve all efficient choices **at each request count** before comparing waves. They also verify stable membership, all indexes, peak limits, output order, infeasible settings and a same-request tie with competing listing and mixing costs.

On 29 December 2026 Node 22 and Node 24 matched the independent fragment enumeration and wave solver across 6,186 small app distributions cycling through all 24 cap pairs. Of 16,014 choices, 2,880 reduced the wave count relative to the fewest-request choice for the same distribution and caps. The ordered digest was `39dd98a721de541b852d5aa5b7f2907ca82654ca6212d725590826df15dd7eb0`. A separate example with one six-read app and six singletons retained two competing five-request assignments. Under a two-request, four-read cap and zero mixing, whether eight apps with two or three reads each can finish in five waves depends on all eight sizes. The independent check varied all 256 cases.

The extended check on Node 22 and Node 24 matched **4,636,057** distributions, **46,789,944** efficient assignments at fixed request counts and **785,695** additional choices tied on requests. Every realization was checked for exact membership, width and cost. The ordered size and cost table digest was `50e94f816da265bbf546c1a93a1c7a8a5d46ecf9052af9de3baf34db24055e94`. The two local checks took about 372 and 320 seconds respectively.

A schedule at a fixed request count depends only on that count, total reads and the concurrency limits. The extended test therefore compared every one of the 17,217 distinct combinations of total reads and verified cost tables with an independent shortest-path solver under all 24 concurrency settings. Restoring distribution multiplicity gives 111,265,368 settings. Of those 6,525,804 had no assignment, including odd totals at a two-read limit. There were 309,052,269 efficient alternatives in total. Of these 94,111,445 had fewer waves than the first choice. The 1,603,861 additional entries tied with a preceding entry on requests are evidence that a host needs both listing and mixing controls. Counts here weight each distribution and cap pair equally. They cannot predict the traffic mix or latency at any site.

### Read wave timings

Run `pnpm mcp:bench:waves` in a quiet checkout three times, saving each log separately. Use `node apps/mcp/bench/read-waves.mjs first.log second.log third.log` to import the matched runs. Use `pnpm mcp:bench:waves:report` to replay [the retained observations](mcp-wave-trials.json). These measurements use local workerd and the [three-arm fixture](../../e2e/test/mcp-wave-load.test.ts). See [the concurrency decision](../adr/0179-mcp-parallel.md).

Each of three processes created six disposable workspaces and tested one fixed person key and one agent per workspace. Each actor checked a six-read list. The fixed key read two tools each from Billing, Candor and Drive. The agent read four from Candor and two from Drive. Each plan had three same-app pairs. Each actor started with one warm-up round then ran five measured rounds. Each round used all three concurrency settings. Each of six possible orderings occurred five times per actor type per process among the timed rounds.

Each process checked 216 previews and executions including warm-ups. The three settings required three, two and one waves respectively. The fixture required 648 successful group requests, 1,296 policy decisions and signed call exchanges, 678 listing exchanges including initial review, matching results and label sources, correct workspace markers and zero Drive command entries. The separately operated policy service used a local decision fixture. No external credentials or live data were involved.

**Local results on Node 24.22.3, 29 December 2026.** Times in ms include private preview and execution. The common initial inspection is excluded. For each row there are 90 timed plans. The p99 equals the observed maximum with this sample count.

| Caller | Concurrent groups | Peak reads | Median preview | Median total | p95 total | Max total | Faster than serial |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fixed | 1 | 2 | 0.812 | 163.593 | 248.064 | 408.983 | — |
| Fixed | 2 | 4 | 0.806 | 157.818 | 239.625 | 402.557 | 54 |
| Fixed | 3 | 6 | 0.778 | 144.242 | 198.316 | 376.455 | 78 |
| Agent | 1 | 2 | 0.720 | 144.243 | 209.168 | 356.903 | — |
| Agent | 2 | 4 | 0.691 | 134.997 | 174.727 | 235.356 | 60 |
| Agent | 3 | 6 | 0.692 | 126.438 | 179.663 | 279.287 | 74 |

Three groups beat serial in 152 of 180 matched comparisons, 76 when the three-group treatment came earlier and 76 when it came later. Two groups beat serial 114 times. Three beat two 129 times. The three-group median saving relative to the matching serial plan was 20.210 ms for fixed keys and 19.874 ms for agents. Request body sizes were identical within every round.

An independent analysis split each actor type and process by order into 36 cells of five rounds each. Three simultaneous groups had the lowest median in 30 cells and the lowest maximum in 23. Its largest observed median gap to the best choice for the same cell was 24.392 ms. Comparing maxima instead, two groups had the smallest worst gap at 94.340 ms. No fixed choice tied or won all cells on the median, sum or maximum. Removing a cell stopped the comparison in each of 108 coverage checks. These are summaries of a finite workload. Production network delay, quotas, contention, mixed groups, incomplete results and record sizes can all change the ranking.

## Product definition checks

Run `pnpm mcp:verify:change-port` on Node 22 and 24. The [port test](../../packages/sdk/test/mcp-change-definition.test.ts) injects a verified identity in a fixture and crosses sixteen Boolean inputs. Ten describe authority, delivery and lookup availability. One controls cancellation. Five describe the listing response. Of 65,536 cases, exactly 32 invoke the local inspection callback and one reaches a recorder that deliberately stops before execution. All other cases must reach neither a command reservation nor the handler. The expected ordered decision digest is `sha256:6fc99d75e361f8c5165fa45d96040e9a503d156fbde6ff7ad16bfc364b515ae4`. This finite test covers the stated inputs with one fixture per alternative.

Separately run `pnpm --filter @admetos/sdk exec vitest run test/mcp.test.ts -t 'exact definition'` and `pnpm --filter @admetos/accounts exec vitest run test/mcp.test.ts -t 'reviewed change definition'`. These exercise signed traffic, the typed handler, a missing or malformed inspection port, a changed delivery, conflicting metadata, issuer decisions for a person and an agent and a successful synthetic command. The earlier packaged contract accepted ordinary calls and rejected the new field for each of the three effect classes in a local compatibility check. Repeat that check for every deployed version, including independent SDKs, before routing actions.

## Reviewed change admission

Run `pnpm mcp:verify:changes` in `platform`. On Node 22 and 24 the [isolated gateway test](../../apps/mcp/test/change.test.ts) checked every assignment of sixteen facts with a test-only allowance for one preview and 65,536 submissions. The output records the furthest stage reached. A change in an early fact must prevent all later stages.

| Furthest stage | Cases | Cumulative properties required to enter this stage |
| --- | ---: | --- |
| Request only | 49,152 | None |
| Directory | 12,288 | Shape and time window |
| Live listing | 4,088 | Also a bound connection and eligible effect |
| Gateway status | 4 | Also current visibility, membership, delegation, provider definition, key, arguments, mandate, provenance and nonce |
| Policy | 2 | Also no previous gateway submission |
| Reservation | 1 | Also a policy allow |
| Synthetic handler | 1 | Also winning the command reservation |

The ordered digest is `sha256:414b0aa55994d20c3867e0f52cb7118a0bde9540f0ca37bf447b23baa4ae4a3e`. The matrix uses a fixture and memory dependencies. Further scenarios include 16 concurrent submissions with one delivery, expiry on the boundary, mismatched review modes, held authorization, an unavailable listing, provider changes, lost review state and an old untrusted input used again. The [product port matrix](#product-definition-checks) checks a different set of sixteen conditions.

The [catalog projection](../../e2e/test/mcp-changes.test.ts) tests every manifest tool across owner, admin, member and agent with applicable granted scopes. It covers all 500 pairs. Of 70 non-reads, 69 are eligible for at least one role. `cards_pay` issues a credential. For 254 eligible pairs the projected union uses 309 rows, including 55 separate inverses. `drive_apply_bulk_plan` can be its own inverse. UTF-8 serialized tool arrays total 188,890 bytes versus 5,932,981 bytes for full per-role listings, a reduction of 96.82%. These are sums over fixture arrays. Dynamic availability, service overhead, token size and latency vary by installation. Digest `sha256:5f64b12f333264e530381623c86a69bcc4ccc7c3a16c99878305a637bd7ceb6a` covers the ordered observations.

Separate signed requests use real Accounts and private gateway transport with disposable databases. A Drive key previews one folder creation. Another key and changed fields are refused. The original request succeeds once despite a duplicate service delivery and a compatibility-path replay. Both operation records complete. A newly onboarded Notes product rejects lost ACLs and later simulates a lost reply. The gateway stays submitted, the product reports completion, and no second command runs. No live customer or external provider action is performed.

### Private change replies

Use `pnpm mcp:verify:change-replies` under `platform`. The [SDK fixture](../../packages/sdk/test/mcp-change.test.ts) observes 65,536 requests for 32,768 fresh private proposals across two complete 14-bit tables. Both require the right request and response identities, a determinate outcome, no credential marker and valid content. The first varies pending status, header, receipt, label, source, unknown controls, structured output and the value and type of the error flag. The second varies required hold markers, header absence, tool, argument and approval hashes, receipt, handle and route. One returned result, one tool error, one approval hold and 32,765 unconfirmed outcomes on Node 22 and 24 gave the same ordered digest `sha256:cd09e7d67c8bf7f8a6f53926812287af7b6f62f437b8d2dd01eee9904be9b609`. The finite model covers those observations only. The test checks withholding of unconfirmed payloads. An unconfirmed result cannot establish whether anything ran.

Other tests check cancellation and expiry, accessor rejection, mutation during asynchronous work, metadata ambiguity, timestamps, lost responses, disposal, both mount paths and a product whose arguments include an inserted operation key. The [OAuth fixture](../../e2e/test/mcp-oauth-client.test.ts) exercises the real issuer, DPoP rotation within a session, another session on the same client and concurrent use of the exact object.

Run `pnpm mcp:workerd` for the [compiled replicas](../../e2e/test/mcp-workers.test.ts). Two distinct mount paths preview the same unused Drive key without creating a folder. They receive different commitments. Racing the two submissions adds one product row and one completed command. Only one returns a receipt. A repeat attempt from each host fails locally and both independent status checks report acknowledged completion. These are disposable local Workers and databases.

### Preview requirement

Run `pnpm mcp:verify:review-limit`. The [contract model](../../packages/contracts/test/mcp-review-required.test.ts) checks 65,536 combinations of four independent preview settings, four safety levels, graph selection, role, scopes, chosen tools, credentials, definition evidence, the presented requirement, installation identity, expiration and client permission. Each output digit records graph, read, action visibility and action credential eligibility with weights 1, 2, 4 and 8. There are 36 rows with an eligible action credential. The ordered digest on Node 22 and 24 was `sha256:a617eea0cbe1471a7c0ceef39fbaa615e3edf6a92eaadb43c68ecff43ea6c48c`. The fixture deliberately includes many incompatible settings. Counts are coverage, with no probability interpretation.

The [installed catalog](../../e2e/test/mcp-safety.test.ts) covers 125 declarations across four roles. Of 500 pairs, 210 permit reads, 254 require matching changes, one issues a credential and is removed, and 35 are unavailable. The ordered digest was `sha256:6bf51c36290d9953273763154012c35e8d64693d9c1fea33c60d29c13f03f8ef`. The projection checks declarations. A provider or record permission can narrow it.

The [issuer](../../apps/accounts/test/mcp.test.ts) rejects old authority, a removed requirement, a missing definition and an unsupported action on person and agent grants. The [gateway](../../apps/mcp/test/change.test.ts) verifies both discovery surfaces, aliases, cached listings, prior previews, unreviewed holds and execution of an approved review. The [settings tests](../../apps/accounts/test/mcp-safety.test.ts) cover the two independent controls, exact capacity for team and workspace rules, older rows, replays and missing audit commits. A [browser fixture](../../e2e/test/mcp-permissions-browser.test.ts) applies and releases the requirement during a pause and after resumption with JavaScript disabled. The compiled local Workers confirm a previously issued key loses the direct route, search still finds the action, three reads remain eligible, the credential tool disappears from the agent listing and two fresh proposals create one product command. See [private change replies](#private-change-replies).

The local schema comparison with migration 0032 matched all 11 databases, 93 migrations and 477 explicit objects. Its contract was `sha256:7c8381de921114d93156ac0d8db961ca88e3e3e15b2c6a9d3be51924be4cfc50`. Match the current deployment separately. No production schema or client was changed.

### Approval evidence

Run `pnpm mcp:verify:votes`. The [vote model](../../apps/mcp/test/approval-evidence.test.ts) checks all 65,536 subsets of 16 recorded ballots in forward and reverse order. The three concurrent requirements are two people, an administrator or owner on one named team, and four principals with distinct roles among agents. The fixture includes two people in the requester chain and a delegated agent, repeated roles, role changes, conflicting memberships and earlier denials.

| First decisive check | Subsets |
| --- | ---: |
| Conflicting answers for one principal and instant | 16,384 |
| Eligible denial | 36,864 |
| Insufficient positive credit | 5,056 |
| All original requirements met | 7,232 |

The complete outcome digest was `sha256:78744df398e609d7eee10678dea399b0aa894590ffe5514d04f7c06da600dbd2` on Node 22 and 24. These are fixture counts. The checks assume an authenticated, complete service response. Additional [gateway tests](../../apps/mcp/test/change.test.ts) reject a mismatched opening and nine inconsistent replies before a second policy decision. A valid original approval remains required when the fresh decision allows. The existing gateway and undo suites exercise expiration, re-check, replay and claim contention.

### Approval minimums

[ADR 0185](../adr/0185-mcp-approval-minimums.md) and [rollout](../runbooks/mcp.md#independent-approval-rollout). Use the repository's locked pnpm version. The two finite checks were run on Node 22 and 24 on December 29, 2026.

| Command | Domain | Local result |
| --- | --- | --- |
| `pnpm mcp:verify:approval-levels` | 196 canonical rules including absence, every ordered pair, both action classes and all 21 count pairs | 1,613,472 decisions, 499,590 satisfying both rules. Of 38,416 ordered edits, 27,220 could lower a requirement. All 7,529,536 ordered triples matched both association orders. |
| `pnpm mcp:verify:approval-members` | The actual SQLite statement for all 20 positive minimums. Each selected slot can be a verified member, admin, owner, unknown role, unverified admin, missing member, another workspace's admin or a duplicated identity. Test normal, spent, expired and audit-suppressed cases. | 37,448 ordered rosters. Exactly 965 of 877,376 attempts committed. All other attempts returned no grant and added no row. |
| `pnpm mcp:workerd` | A real Drive change on two local gateway instances using disposable credentials, D1 and Durable Objects. The test authenticates an in-process stand-in for the external policy and approval services. | A requester vote earned no credit. A demoted admin stopped execution. Role restoration left that hold closed. Fresh votes for a different reviewed intent and two execution requests produced one approval grant, one new folder and one executed report. |

The pair table fingerprint is `sha256:25addf5f2108932fe9911759d01f034ead919f23f8d274cdc317e179df795ac0`. The ordered roster mask fingerprint is `sha256:b2b334660a1cf27bd008b2f6d20b454bc70cfe7649207c534df6e405c9db2ec3`. A separate model intersected accepted ballot sets and counted possible successful rosters with `sum(2^a × 3^(p−a))` over `1 ≤ p ≤ 5` and `0 ≤ a ≤ p`. All four counts can affect a decision. The claim concerns these finite models.

The issuer test in `apps/accounts/test/mcp.test.ts` races four requests per subject for a person and an agent. Each yielded one signed token and three refusals. It checks public-path refusal, binding changes, revocation, role loss, the approval deadline, suppressed audit, the exact claim and absence of reviewer ids from the signed token and audit. Gateway tests race eight followers on the same approved hold. Three script-free Accounts browser scenarios include desktop and phone edits, required acknowledgments and audit checks. Receipt tests include a weaker minimum under a pause. These tests do not exercise hosted approvals, inbox delivery or real provider effects.

The local D1 comparison through migration 0033 matched 11 databases, 94 migrations and 478 explicit objects. Its contract was `sha256:3e32529e5d3a102962b9d3d994ef2db96ebf8a7195da3cfec9050b279fc8e4e2`. Verify in the deployment environment before rollout.

## Private approval replies

[Protocol](../specs/mcp-gateway.md#private-approval-checks) · [Scope](../adr/0186-mcp-approval-checks.md#assurance-boundary) · [SDK examples](../../packages/sdk/README.md#resume-a-private-hold)

Run `pnpm mcp:verify:approval-replies` from `platform`. On December 29, 2026 the [SDK fixture](../../packages/sdk/test/mcp-change.test.ts) observed the same outcome on Node 22 and 24. Of 65,536 responses to separate inspections of the same hold, exactly one enabled local execution. The other 65,535 disclosed no verified state. There were zero resume requests in the table. The canonical outcome digest was `sha256:00990128c6034c25a9cb59df943bf3cfdf79525eee2aad35ce6cf8a0711b6a7a`. The private engineering replay independently computed the Cartesian product of these four blocks.

| Bits | Required observations |
| --- | --- |
| 0 through 3 | Correct RPC id, inspection digest, absence of pending marker, absence of a delivery receipt |
| 4 through 7 | Matching text, success flag, original handle, original tool |
| 8 through 11 | Original expiry, correct approver category, enough credits, coherent participant count |
| 12 through 15 | Current comparison, approved state, original role requirement, no extra voter field |

The same suite separately checks marker agreement at preview and hold, changed protocol metadata, product errors, original labels, receipt pairing and expiry while awaiting a proof. The [gateway tests](../../apps/mcp/test/change.test.ts) use both listing surfaces. Reordered votes succeed. Another eligible voter, an extra ballot, changed dates, the exact deadline or an expiry during policy stop delivery. Twelve simultaneous valid wire attempts yielded one product reply and one report in the fixture. A lost product response left status available without a second attempt or a replay copy.

`pnpm mcp:workerd` signs in through a disposable SDK OAuth session. It exercises discovery, registration, consent, PKCE, DPoP, refresh and revocation against local Workers. Alternate requests reach two gateway instances. A direct execute on the same authorized session was refused. After refresh, two concurrent local resume attempts yielded one Drive folder, one additional witnessed issuance and one execution report. Disconnect disabled the original pending object. This uses the real local D1, Durable Object and product bindings with a separately authenticated in-process substitute for Govern. It does not verify hosted Operate task delivery or marketplace clients.

## Private grouped read grants

[Protocol](../specs/mcp-gateway.md#private-grouped-read-grants) · [Decisions](../adr/0187-mcp-group-grants.md) · [Rollout](../runbooks/mcp.md#rolling-out-private-grouped-read-grants)

Run `pnpm mcp:verify:group-grants`. The [Accounts fixture](../../apps/accounts/test/mcp-read-grants.test.ts) runs real migration triggers on SQLite. The state search includes every nonempty word up to length four on ten operations at limits 1 through 6 and 10,000. It mixes single and grouped reservations, lost pair and triple responses, failures at each audit position, revocation and expiry. Include only the final transition of each word in the counters. Its earlier transitions occur separately as shorter words.

Node 22 and 24 and an independent Python reconstruction using `/pro` agreed on all 77,770 prefixes. The final transitions committed 26,997 grants, including 11,334 with lost responses. There were 3,870 partial allocations, 6,543 interrupted statements and 56,882 successful statements returning zero rows. The ordered trace digest was `sha256:66dbf9b7a4995e1899fb98b40415dff77f56b71a6edd1e3e0ba02b7848ad2760`. In the four-input marginal decision table, key validity, time validity, capacity for that row and atomic audit all affect the result. Test database ordering, migrations and durability on each real target too.

The [gateway tests](../../e2e/test/mcp-group-grants.test.ts) cover a fresh policy barrier, one removed installation after policy, mixed public and service routes, same-product scopes, fixed arguments, two competing hosts, a lost issuer response with the last two grants, refreshed sender-bound consent, invalid requests and 25 failed responses or transports. The latter release no action and never attempt a second action exchange. The [wire tests](../../packages/sdk/test/mcp-group-grants.test.ts) check every refusal layout, duplicate tickets, metadata ambiguity, maximum scopes and token sizes.

### Issuer work per admitted group

`pnpm mcp:bench:grants:cost` counts calls to the Accounts SQLite fixture's `prepare` during one warmed host request, including discovery and key exchange when applicable. This is a statement count proxy. D1 work, rows touched, trigger costs and CPU time can differ. The byte columns include only the uncompressed action exchange forms and response bodies. Each compact result avoids re-encoding its tickets, saving 811 to 1,281 bytes relative to wrapping the same complete JSON envelope in base64url. A pair's **response alone** grew by 110 bytes. The smaller request still reduced total bytes in these fixtures.

| Credential | Reads | Preparations separate → combined | Total bytes separate → combined | Fewer bytes |
| --- | --- | ---: | ---: | ---: |
| Fixed key | Same product | 15 → 11 | 5,253 → 4,834 | 8.0% |
| Fixed key | Pair | 15 → 11 | 5,255 → 4,836 | 8.0% |
| Fixed key | Triple | 19 → 11 | 7,909 → 6,447 | 18.5% |
| Agent | Same product | 12 → 8 | 5,720 → 5,126 | 10.4% |
| Agent | Pair | 12 → 8 | 5,723 → 5,129 | 10.4% |
| Agent | Triple | 16 → 8 | 8,611 → 6,799 | 21.0% |
| Capped key | Same product | 15 → 11 | 5,372 → 4,916 | 8.5% |
| Capped key | Pair | 15 → 11 | 5,375 → 4,919 | 8.5% |
| Capped key | Triple | 19 → 11 | 8,089 → 6,553 | 19.0% |

With private discovery a three-product agent group falls from four private issuer requests to two, including listing. All six product requests, three decisions, three signed actions and three product access checks remain. A key trade still costs another request. No performance mode combines product authorization.

### Private action timing

Run `pnpm mcp:bench:grants` three times in separate processes on a quiet machine, keeping the full local logs private. Pass those three files to `node apps/mcp/bench/group-grants.mjs` to extract validated numeric observations. Review that output separately. `pnpm mcp:bench:grants:report` replays the [stored observations](mcp-grant-trials.json). Use [the load fixture](../../e2e/test/mcp-grants-load.test.ts) to inspect the order, labels, actor rotation, counters and response comparisons.

Each local workerd run uses six disposable workspaces, fixed owner and capped member keys, and delegated agents. Both gateways use private read resolution with listing retention off. Same-product pairs list and search Drive. The second pair lists Drive files and Candor evidence. Triples add recent Collab notifications. The initial attempt to use Cards was ineligible for this fixed key. We retained its scope restriction and chose an eligible third read before collecting this series.

Each actor first prepares three read sets and runs two warm-up cycles followed by six measured cycles. Each cycle exercises both paths on all three read sets. This uses 112 read units per actor. The fixture checks all 864 group calls and 54 preparations per process, 2,016 policy decisions and action grants, 1,836 listing grants and 112 debits per capped key. It checks receipts, label source and timing, workspace markers, exact response agreement apart from volatile fields and zero unexpected outbound requests. The policy service and product providers are fixtures.

The timer surrounds the SDK `readGroup` call. Values are milliseconds, separate → combined, with nearest-rank percentiles. Savings are the median of the paired differences. A positive block has a positive median saving in its six pairs for that workspace and process.

| Credential | Reads | Faster | Positive blocks | Median saved | Median | p95 | p99 | Worst |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Fixed key | Same product | 67/108 | 11/18 | 3.07 | 54.01 → 50.34 | 73.57 → 72.76 | 125.37 → 83.89 | 141.32 → 90.41 |
| Fixed key | Pair | 70/108 | 11/18 | 2.83 | 58.04 → 54.73 | 90.63 → 81.85 | 115.26 → 101.18 | 116.70 → 106.86 |
| Fixed key | Triple | 84/108 | 16/18 | 6.22 | 72.65 → 65.52 | 100.63 → 100.84 | 131.82 → 121.54 | 137.68 → 172.87 |
| Agent | Same product | 79/108 | 15/18 | 3.38 | 48.08 → 43.52 | 72.57 → 70.65 | 109.36 → 87.58 | 127.46 → 184.30 |
| Agent | Pair | 81/108 | 15/18 | 4.26 | 51.82 → 48.52 | 79.56 → 68.31 | 172.44 → 77.46 | 190.48 → 84.90 |
| Agent | Triple | 85/108 | 14/18 | 8.62 | 64.12 → 56.67 | 102.45 → 89.23 | 226.99 → 108.99 | 229.28 → 231.26 |
| Capped key | Same product | 68/108 | 11/18 | 2.34 | 57.76 → 55.23 | 96.86 → 90.02 | 141.09 → 105.29 | 164.32 → 119.37 |
| Capped key | Pair | 73/108 | 13/18 | 4.46 | 64.03 → 58.48 | 103.77 → 98.24 | 131.18 → 154.28 | 336.01 → 253.17 |
| Capped key | Triple | 87/108 | 16/18 | 8.36 | 79.70 → 68.54 | 128.18 → 118.48 | 162.61 → 131.76 | 345.07 → 142.00 |

Grouping was faster in 694 of 972 pairs, 355 of 486 when first and 339 of 486 when second. The three processes contributed 224, 245 and 225 faster pairs. All 27 process and workload combinations had positive paired medians. Only 122 of 162 individual blocks did. Aggregate median latency improved on all nine workloads, p95 and p99 on eight each and maximum on six. The fixed triple p95 and capped pair p99 are examples of regressions. Do not infer regional tails or service objectives from these local results.

A separate `/pro` analysis reconstructed order and positions from array indices. It reproduced all 1,944 timings in the paired summaries, then split the 54 cells by actor, workload, process and first path. Each cell has 18 observations. Combined issuance won 49 cells at the median, 35 at p90 and 39 at maximum. With 18 observations nearest-rank p95 equals maximum. The greatest extra time over each cell's fastest option was 1.080, 21.158 and 163.509 ms for combined issuance, compared with 19.699, 66.216 and 228.203 ms for separate issuance. Neither path minimizes every cell at any of those three levels. All 162 single-cell omissions kept the review on hold. Keep the mode opt-in and test on the intended topology.

## Independent policy check

For separate testing of the decision, grant and ballot services, use the [isolated service profile](mcp-policy-service.md).

Run both suites from `platform`.

```sh
pnpm mcp:verify:policy-floor
pnpm mcp:verify:approval-coverage
```

The [policy matrix](../../packages/contracts/test/mcp-policy-floor.test.ts) generates 112,000 requests from five callers including delegated and direct agents, five effect and reversibility cases, four environments, eight sensitive-area subsets, five undo cases, two mandate claims, seven label ages and initial or approval mode. It invokes the reference rules in 605,808 possible situations under [ADR 0189](../adr/0189-mcp-mandate-evidence.md), including both sides of the 60-second and 24-hour boundaries. With 92,314 requests all modeled situations agreed. In every row the gateway's common rule was attained by a possible situation, and every reference answer passed the consistency check.

There were 36,736 mandatory denials, 54,858 rows requiring at least approval and 20,406 rows in which an allow was possible. Of those, 20,280 could qualify without a mandate and 126 needed evidence of application. The reference considered 1,008 actual applications across the modeled situations. A real service can deny any row. The digest of the ordered rule masks was `sha256:7afd971c1f4e574f3ac16e9f3ae85479f54812bb49d1eac66520d3b1218777fe` on Node 22, Node 24 and an independent Python evaluator. The `/pro` decision test found that each of direct agent status, external contact, production, auth area, mandate claim, recent untrusted input and approval recheck can change the result on a 128-case subspace. In 74 of those cases an allow was possible. Delaying any one of the seven observations lost a necessary distinction.

[Agent change tests](../../apps/mcp/test/change.test.ts) exercise missing, cacheable and valid application evidence. Separate cases check rejection before policy for a mandatory Accounts vote and resumption without a second mandate request. The [SDK tests](../../packages/sdk/test/mcp-change.test.ts) cover private previews and [the cache tests](../../apps/mcp/test/policy.property.test.ts) cover a service asking to reuse a mandate answer. None of these local fixtures can attest to a downstream ledger debit.

The [approval test](../../packages/contracts/test/mcp-approval-coverage.test.ts) asks the real ballot counter how many people or roles qualified in each category, then computes the least support over all ballots satisfying each possible conjunction. It tests vetoes independently. A separate calculation in `/pro` compares sets of eligible vote counts and eligible dissenters. The [reasoning](../adr/0188-mcp-policy-floor.md#why-the-approval-comparison-works) gives the assumptions behind the runtime formula.

| Teams | Largest count per requirement | Ballot profiles | Rule sets | Comparisons | Implied | Enough positive votes but missing a veto |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 5 | 20,736 | 46,656 | 1,399,680 | 1,050,089 | 12,037 |
| 2 | 2 | 26,244 | 6,561 | 104,976 | 77,758 | 3,518 |

For each grid include every person count from zero to the largest count **per role and membership category**, and every agent count with every possible number of distinct agent roles. Collapsing all people to one capped count would miss cases with administrators outside a team. A rule set specifies the largest required head count, distinct credit, people, admins, team members and team admins, including zero for an absent rule. Compare against every possible single requirement. The Node and Python tables agree byte for byte on their SHA-256 digests, `78c6cd96f60deee47e1637929325573a9f898b2d40420812b0a894c970194190` and `43e447d25a40ee1d757100a183d1519b5067cb394ffa8c5080949f08d08c4733` in table order. The independent populations contained 371 and 90 distinct support vectors respectively.

The integration fixtures check stale and cross-call traces, a missing policy requirement, a team-only veto, an unusable receipt, recovery from a temporarily inconsistent approval recheck, sufficient existing obligations at the ten-row limit and failure when the full rule cannot fit. The workerd fixture checks trace uniqueness and the corresponding HTTP headers. The sample health budget stops on a mismatch even when ordinary latency passes. These checks use simulated policy and vote services. Run the [staging verification](../runbooks/mcp.md#verify-the-policy-service) before admitting real traffic.

## Change input limits

29 December 2026. Run these checks from `platform`. See the [decision model](../adr/0192-mcp-input-limits.md), [editor](../adr/0193-mcp-input-editor.md) and [rollout](../runbooks/mcp.md#change-input-rollout).

```sh
pnpm mcp:verify:input-limits
pnpm mcp:verify:input-writes
pnpm --filter @admetos/e2e exec vitest run test/mcp-input-limits.test.ts
pnpm mcp:bench:inputs
```

The [contract grid](../../packages/contracts/test/mcp-input-limits.test.ts) has four coordinates. Each numeric coordinate is unrestricted or capped at 0, 1 or 2. Each choice coordinate is unrestricted or a nonempty subset of two choices. Include an outsider on every coordinate. All 256 × 256 ordered rule pairs agreed with direct conjunction over 144 input tuples each. Of 9,437,184 cells, 324,900 allowed the action. There were 15,360 pairs with a tool removed and 57,436 ordered pairs permitting some expansion. Both groupings agreed over all 16,777,216 triples. Node 22 and 24 reproduced `sha256:509996a25dab7065af368e29a4dfe6974072816ce911d0d67ae6c5fad09db2df` for the result table.

The [writer grid](../../apps/accounts/test/mcp-inputs.test.ts) replays the actual statement with sixteen independent changes to actor role and verification, session, epoch, revision, source, installation status, scopes, tools, grant, registration revocation, name, registered scopes, metadata, audit and expiry. Only the unchanged case advanced the setting and audit together in 65,536 combinations. Both runtimes reproduced `sha256:f7de3b241bf39d6334a197384f9f37ba993e097a639059dab50d71e691598623`. A separate test exercises a successor revision before the confirmation read. The browser test reviews five simultaneous caps at 360 and 1280 CSS pixels, checks a stale second tab and verifies long domain wrapping, private audit counts and removal on the phone. Local D1 matched 11 databases, 95 migrations and 478 explicit objects through Accounts 0034. Its schema contract was `sha256:b7a44238d29c67f7b52a30f09042b55ece131fa231dd4dd10919e7ee773fe02a`.

[Product checks](../../e2e/test/mcp-input-limits.test.ts) enumerate every eligible field in the pinned eight-product declarations. Four Candor and six Research pairs qualify. Tests include a refused publication, a committed evidence restriction, an administrator vote followed by one simulated 5,000 micro-dollar capture, and three prepared reads across both apps with the private key, resolution and grant exchanges. The latter path keeps three individual product tickets. No live charges, deliveries or real users were involved. The compiled local Worker check includes a Candor restriction with 32 teams. These experiments test the indicated paths, finite inputs and injected changes. They do not establish correctness for every product implementation or production schedule.

### Listing projection cost

The [compiled benchmark](../../packages/contracts/bench/mcp-inputs.mjs) checks exact equality of each output before measuring. Each row uses a synthetic permissioned product, 32 warmups and 120 alternating pairs. Batches contain `max(1, floor(800 / tools))` projections. Numbers are median / p95 microseconds per projection. Scan filters the full rule set once per tool. The new path includes constructing the per-request lookup or small-set function. The last time column measures a separate full `mcpAccess(...).apply(...)` over decoded rows, including one product binding, without an encoding cache. These measurements exclude parsing, network, database, signing, policy service and actual product work.

| Node | Tools | Rules | Scan µs | New µs | Authority µs | New faster out of 120 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v24.22.3 | 8 | 6 | 0.78 / 3.28 | 0.72 / 4.29 | 235.59 / 1130.06 | 78 |
| v24.22.3 | 66 | 1 | 0.99 / 3.09 | 1.30 / 4.36 | 435.31 / 1230.02 | 9 |
| v24.22.3 | 66 | 32 | 11.67 / 33.61 | 6.30 / 20.72 | 446.14 / 991.73 | 103 |
| v24.22.3 | 500 | 1 | 9.66 / 15.08 | 10.16 / 48.96 | 3180.62 / 8370.28 | 33 |
| v24.22.3 | 500 | 32 | 46.83 / 170.51 | 22.53 / 90.60 | 3073.45 / 7245.17 | 109 |
| v24.22.3 | 500 | 1120 | 3343.20 / 6043.57 | 198.19 / 815.23 | 6240.86 / 12783.80 | 120 |
| v22.24.0 | 8 | 6 | 0.63 / 2.79 | 0.63 / 2.82 | 170.56 / 905.71 | 56 |
| v22.24.0 | 66 | 1 | 1.36 / 3.63 | 1.29 / 3.07 | 330.81 / 750.85 | 91 |
| v22.24.0 | 66 | 32 | 11.09 / 37.44 | 5.28 / 12.20 | 375.25 / 1297.59 | 114 |
| v22.24.0 | 500 | 1 | 8.43 / 12.84 | 7.63 / 10.60 | 2453.71 / 5318.57 | 86 |
| v22.24.0 | 500 | 32 | 51.86 / 158.82 | 20.17 / 98.35 | 2764.09 / 5628.68 | 110 |
| v22.24.0 | 500 | 1120 | 2753.11 / 5798.98 | 180.85 / 500.78 | 5268.97 / 11876.69 | 119 |

The largest case uses 35 levels, including 32 teams, with 32 distinct rules per level. The new path won 239 of 240 pairs there. A few-rule projection has small, mixed changes, including a regression for one rule on Node 24. Treat the timings as local capacity inputs, never a production latency guarantee.

## Review requirements in search

The [official bridge fixture](../../e2e/test/mcp-app.test.ts) loads the [isolated MCP App](#ticket-display) under an opaque origin. It exercises filtering, keyboard expansion, admin counts, all three requirement filters, hidden field values and invalid shapes. A mixed page with malformed requirements is discarded as a whole. Viewport checks include 240, 320 and 640 CSS pixels and both color themes. Only initialization, resize notifications and an empty teardown reply leave the iframe. This checks the local host fixture, without validating a hosted client's rendering or install policy.

The [product test](../../e2e/test/mcp-input-limits.test.ts) additionally checks Research’s `start_task`. Its product-level `processor` stays optional in the original schema. A permission that limits it makes the summary and preview require an explicit value. Run `pnpm mcp:view` after an intentional view edit, review the generated artifact, then run `MCP_BROWSER_TEST=1 pnpm --filter @admetos/e2e exec vitest run test/mcp-app.test.ts test/mcp-input-limits.test.ts` with the local browser prerequisites.

## Agent read grants

[ADR 0195](../adr/0195-mcp-agent-reads.md) adds a profile for a trusted Govern backend. Run from `platform` using the pinned toolchain. The following are local tests with synthetic identities.

```sh
pnpm mcp:verify:agent-reads
MCP_EVIDENCE=1 pnpm --filter @admetos/sdk exec vitest run test/mcp-inputs.test.ts --silent=false
pnpm --filter @admetos/accounts exec vitest run test/mcp-agent-reads.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-agent-reads.test.ts
pnpm mcp:workerd
```

| Check | Observed result | Scope of the conclusion |
| --- | --- | --- |
| Effective permissions | 120 orders × 31 nonempty requests × 32 live subsets × 4 scope choices = 476,160 cells. 274,920 empty sets and 276,480 admitted tool occurrences. | On the finite five-read catalog, sorted positions agree with direct set intersection. The independent replay matched digest `sha256:0cbba6e0e9fded5cfd00aacc9099c80fbcf5095263df5a8885714e0322ddb191`. |
| Information available at dispatch | Seven binary checks, 128 assignments. | In the modeled conjunction, hiding selection, live limits, scopes, version, active status, arguments or time leaves an allow and deny pair indistinguishable. This does not prove correctness on every deployment. |
| Body, proof and principal | 4,096 agent combinations, one exact grant. 4,096 personal key combinations, four matching cases. | The exact grant needs a signed marker, current agent identity and matching app, receipt and body. Key-only quotas stay separate. This tests product admission after signature verification. |
| Size and structure | 64 maximum names, twelve 500-tool apps, selected positions up to 499. A dense 13-scope form with a 200-character Unicode name fits the 16 KiB cap. | Contracts test the largest shapes. A separate real Accounts fixture signs 64 reads in twelve apps. The fixtures do not model remote transport latency. |
| Issuer and SDK | Disabled registration, wrong client, expired or malformed request, public replay, changed installation, required selection and suppressed audit. | No broad fallback. Only hashes for approved inputs enter the mint. An old guard cannot authorize another run. |
| Product path | Three input-pinned reads, two Drive and one Connections. Two private exchanges and five product requests with both optimizations enabled. | Two list operations and three product calls. Each read has its own decision and product credential. Cold local fixture counts do not predict service time. |
| Compiled stack | One gateway prepared two Drive reads. Another submitted them, then repeated after revocation. | Eleven bundled Workers with local D1 and synthetic data accepted the first group and refused the second. Eight personal and two agent group requests were counted before the later quota cases. No live Govern or vendor account was exercised. |

## Agent client policy

Run `pnpm mcp:verify:agent-reads`, `pnpm mcp:verify:client-writes` and the [account policy](../../apps/accounts/test/mcp-agent-reads.test.ts) and [script-free browser](../../e2e/test/mcp-permissions-browser.test.ts) cases. See [ADR 0196](../adr/0196-mcp-agent-policy.md) and the [administrator steps](../specs/mcp-permissions.md#choose-which-agent-runs-to-allow).

The [contract grid](../../packages/contracts/test/mcp-agent-reads.test.ts) covers all 16 ordered mode transitions and 4 modes × 3 credentials × 256 combinations of enrollment, expiry, pause, custom selection, different tool, stale registration, disabled access and missing scope. Of 3,072 attempts, 36 admitted the selected product read and 24 admitted graph access. Only ordinary agents qualified for graph access. A separate Python set model reproduced the outcomes and checked that omitting any of the eight inputs can leave two cases with different answers indistinguishable.

The [client writer](../../apps/accounts/test/mcp-clients.test.ts) replays each real SQL statement across 16,384 combinations. Nine shared changes cover role, verified state, session, membership epoch, slug, revision, exact source bytes and two omitted audit records. Four operation-specific changes cover agent and registration counts for settings, or registration state, sender proof, resource and consent for approvals and removals. The last bit expires the review. The test records the revision delta, both audit counts and the returning row. The independent count and set model predicted the full result digest for each action.

| Action | Successful writes | Denied with no partial change | Explanation |
| --- | ---: | ---: | --- |
| Settings | 2 | 16,382 | A balanced replacement of two agent statuses preserves the count shown in the preview. |
| Approve registration | 1 | 16,383 | Only an unchanged valid registration qualifies. |
| Remove review | 16 | 16,368 | All sixteen registration states allow retiring a stale approval. |

Separate tests cover the 256 to 257 identity transition, reuse by a different session of the same administrator, proof tampering, expiry at the exact second, older forms and older writers, session deletion before save, and removal of a requirement while an old token remains valid. The mobile flow edits the policy alongside OAuth and sender proof with scripts disabled. These finite checks cannot establish behavior of a live deployment or of arbitrary SQL writers with database administration privileges.

The compiled Worker rehearsal kept an ordinary token, a variable list and an exact list live across selected, fixed, off and general modes. Discovery returned the test read for two, one, zero and three credentials respectively. A group prepared on a separate replica still worked under the exact rule, failed under the block and failed again after revoking the principal. All four client audit records matched the saved setting. The isolated local D1 migration comparison through 0035 matched 11 databases, 96 migrations and 478 explicit objects.

## Offline decision browser

Run `pnpm mcp:bench:console` with the Chromium and Playwright settings used by the browser suite. The [profile](../../integrations/mcp/console/profile.mjs) serves the built console entirely in memory. Each round searches for an exact early ID, a product name, a common letter, the last ID, a keyword and an absent term, then clears the filters. It measures synchronous input handling and layout, excluding startup, network, automation and paint. There is one warm-up and the table gives the median of nine subsequent rounds in local Chromium 156.0.8078.79. Both builds used the same 1,036 decisions from the workspace rules release.

| Viewport | All rows rendered, ms | 24 per page, ms |
| --- | ---: | ---: |
| 390 × 844 | 332.1 | 19.2 |
| 1440 × 900 | 325.2 | 29.5 |

These separate local runs indicate the scale of the change. They do not isolate machine load, cover other browsers or measure remote MCP traffic. Later builds add decisions. The paged version initially materializes zero decision rows, then at most 24 per result page. It retains the full data and a lowercase search index after opening the section. A text search still scans the index. The page picker needs one option per page.

For a filtered sequence of length `n`, page `i` owns positions `24i ≤ j < min(n, 24(i+1))` with zero-based indexes. Each result belongs to exactly one page, `floor(j/24)`. The [test](../../integrations/mcp/test/console.test.mjs) compares the full ordered traversal to the source, repeats for a text filter and area, and checks empty results, first and last IDs, focus, reopening and the storage boundary. Run the browser suite for desktop and mobile in light and dark modes.

## One-time agent reads

[ADR 0198](../adr/0198-mcp-agent-spend.md) separates a successful **reservation**, the delivery of a signed ticket, product redemption and delivery of a result. The issuer can commit a reservation even if every later step fails. A success audit entry records the first step. The safety property is at most one reservation per token and selected tool plus at most one successful redemption per ticket. This gives an upper bound of one dispatch per selected name under the stated assumptions. No result delivery is guaranteed.

For one token let `U` be the positions of its `n` selected names, with `n ≤ 12`. Let `S ⊆ U` be spent slots and `R ⊆ U` the distinct authorized positions in a request of size at most three. The issuer grants `R ∖ S` and commits `S ∪ R`. A failed check at the write grants nothing and leaves `S` unchanged. Induction over serialized writes gives monotone usage. A repeated position already in `S` cannot enter a new grant. Expiry closes the run before the ledger permits deletion. A signing error after commit can only reduce the number of delivered tickets. This argument assumes unique run and ticket identities, trusted clocks and services, complete policy revisions, a common Accounts primary and a common durable redemption store per product, without rollback to a stale snapshot.

There are `2ⁿ` reachable spent sets. For any two different sets, choose a position in their symmetric difference. Its eligible singleton request must give a different answer. An exact history must therefore distinguish all `2ⁿ` states, requiring at least `n` bits. The twelve-slot mask meets this logical bound. It excludes run identity, SQL encoding, indexes, audit, expiry and product state. It says nothing about globally optimal storage or runtime.

| Exercise | Local observation |
| --- | --- |
| `pnpm mcp:verify:agent-spend` on Node 22 and 24 | [Actual SQL](../../apps/accounts/test/mcp-agent-spend-grid.test.ts) with a frozen clock. All 4,096 masks × 298 nonempty subsets of size at most three yielded the expected 1,220,608 transitions, 1,646,592 grants and corresponding audit rows. |
| Same statement, non-sorted positions 11, 0 and 5 | All 65,536 combinations of sixteen changes to identity, workspace, authority, policies, installation, registration, storage, audit or time. Only the unchanged case admitted all three. No partial commit on the other cases. |
| [SDK product checks](../../packages/sdk/test/mcp-inputs.test.ts) | Of 8,192 one-time input and endpoint combinations, only the fully matching one passed. Independent Python comparisons agreed with these observations and both SQL grids. |
| [Accounts](../../apps/accounts/test/mcp-agent-spend.test.ts) | Eight concurrent issuances for one slot gave one grant. A later group could fill the remaining slot. A failed audit rolled back spending. A lost acknowledgement after commit left the slots spent. |
| [Gateway](../../e2e/test/mcp-agent-reads.test.ts) and [Workers](../../e2e/test/mcp-workers.test.ts) | Competing single and grouped exchanges, product ticket replay, two local gateway replicas and durable D1 storage. The agent instructions for both protocol paths identify one-time runs. |

The SQL histories cover every eligible subset of size one through three in canonical order at the maximum list length. The second grid, concurrent paths and product tests exercise additional orderings and fault cases. They do not enumerate every interleaving, provider implementation or regional failure. Repeat the [staging checks](../runbooks/mcp.md#one-ticket-rollout) before turning on issuance.

## Named agent requirements

[ADR 0199](../adr/0199-mcp-agent-requirements.md) adds a fifth workspace choice and an independent credential rule for a named agent. [Accounts editors](../specs/mcp-permissions.md#require-a-credential-for-one-agent) use the same underlying check as the issuer for active credentials. Candidate tool lists on the settings page serve only as a projection of possible reads.

Let `W` and `A` be the credential classes admitted by the workspace and the agent respectively. General access admits ordinary tokens, variable lists, fixed lists and one-time fixed lists. Selected reads remove ordinary tokens. Fixed reads also remove variable lists. One-time reads keep only one-time fixed lists. A workspace block admits none. The credential rule is `W ∩ A`. Since the sets are nested this is exactly the smaller set. Reversing their evaluation order cannot change the answer and adding a restriction can only remove authority. Product scope, selection, installation binding, expiry, safety and enrollment remain additional checks.

- `pnpm mcp:verify:agent-reads` runs the [contract tests](../../packages/contracts/test/mcp-agent-reads.test.ts). All five workspace choices × four named choices × four credential classes × 256 combinations of eight controls agreed with an independent Python set model on Node 22 and 24. The fixture admitted the selected read in 180 of 20,480 cases and graph access in 24. The graph cases all used an ordinary credential. The 25 workspace and 16 named transitions matched the expected comparison direction.
- `pnpm mcp:verify:agent-requirements` captures the actual [named-agent release statement](../../apps/accounts/test/mcp-agent-requirements.test.ts). Only the unchanged case among 32,768 combinations committed. Changes included reviewer role, membership version, verification, session, slug, workspace policy, principal identity, name, app, update time, agent status, saved revision, exact document, audit insertion and expiry. For each observation the single-change case and clean case require different answers at commit. An independent information model confirmed that postponing any one makes those two cases indistinguishable under this contract.
- Stale saves, a new login, a second agent, direct replacement with SQLite recursive triggers off, a suppressed audit and workspace deletion have separate tests. The script-free 375 px browser exercised the new setting, review and confirmed relaxation. The compiled Workers exercised all five workspace choices and named restrictions with four previously issued credentials across two distinct agents. Local D1 matched all 11 stores after migration 0037.
- These tests cover the finite admission rule and specified changes. They cannot establish clock correctness or database durability in a live region. Follow the [rollout](../runbooks/mcp.md#workspace-agent-rules) with real bindings before relying on them.

## Agent receipt pairs

Run `pnpm mcp:verify:agent-receipts` for [ADR 0200](../adr/0200-mcp-agent-receipts.md). The [receipt verifier](../../packages/conformance/test/mcp-receipts.test.ts) accepted exactly 20 of 100 expected credential rules across all five workspace and four individual choices. An independent Python model computed the same intersections on Node 22 and 24 observations.

A second replay changed any subset of fourteen fields or conditions. Of 16,384 combinations, the clean pair alone passed. The verifier reported the first applicable reason in the following order. These counts overlap in the underlying changes and depend on the order of the checks.

| First reason | Cases |
| --- | ---: |
| Workspace fingerprint or target | 12,288 |
| Agent fingerprint, target or id | 3,584 |
| Different organization or reused nonce | 384 |
| Unexpected combined credential rule | 64 |
| Graph enabled or wrong agent list | 48 |
| Workspace missing an app, matching version, tool or scope | 15 |

Local CLI tests exercised links, argument errors, credential changes underneath disabled selections and output privacy. [Browser checks](../../integrations/mcp/test/console.test.mjs) ran offline at 390 and 1,440 px in both themes, including a change while file reads were pending. An [end-to-end test](../../e2e/test/mcp-agent-reads.test.ts) used Accounts drafts, audit entries, private exports and an actual grant in the local application fixture. After a workspace block, the previous files continued to match and the live tool disappeared. A new workspace receipt no longer matched the old requirement.

## Product ticket minimum

29 December 2026. Run these from `platform` with local test storage only. The protocol and deployment rules are in [the guide](../specs/mcp-product-guide.md#require-read-tickets) and [D1089–D1105](../adr/0201-mcp-product-tickets.md).

```sh
pnpm mcp:verify:read-tickets
pnpm mcp:verify:adapters
pnpm --filter @admetos/accounts exec vitest run test/mcp-fixed-read.test.ts test/mcp-consent-reads.test.ts test/mcp-agent-spend.test.ts
pnpm --filter @admetos/sdk exec vitest run test/mcp-read-tickets.test.ts
pnpm --filter @admetos/mcp exec vitest run test/issuer-selection.test.ts
pnpm --filter @admetos/conformance exec vitest run test/mcp-pilot.test.ts test/mcp-reads.test.ts
```

The [contract grid](../../packages/contracts/test/mcp-read-tickets.test.ts) varies the installed and current declaration (three levels each), eleven connection profiles and 128 combinations of parent tools, binding, individual selection requirement, pause, person role, scope and a second ceiling. The first bit denotes the guarded read and the second its ordinary neighbor. Each hexadecimal digit records the two-bit live result plus four times the two-bit future choice. There were 12,672 rows, 592 individual live tool admissions and 488 additional eligible choices removed for insufficient credentials. The SHA-256 of the canonical JSON string of digits was `d5961c500c137f5824d83f0491e166d7a9d39f79f3959f36eacc271bb8fb94d2`. An independent set-intersection model reproduced the counts and digest. All 81 possible four-tool policies had distinct listing identities, stable under reversal of declaration order. These finite checks do not establish arbitrary program correctness.

The [replica exercise](../../e2e/test/mcp-ticket-fixture.ts) uses a local issuer and two gateway instances. Each ticket faces two separately opened product instances on a shared SQLite file. Both reach the storage boundary before either can commit. A third fresh instance attempts the original request with a new connection and a current local permission.

| Products | Changed inputs refused before policy | Issued | Competing claims | Results delivered | Lost acknowledgments | Withdrawals in query | Fresh-handle denials |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 | 2 | 6 | 12 | 2 | 2 | 2 | 6 |
| 4 | 4 | 12 | 24 | 4 | 4 | 4 | 12 |
| 12 | 12 | 36 | 72 | 12 | 12 | 12 | 36 |

All keys refused a subsequent request with HTTP 401 after exhaustion. The test also refused three weaker key proposals and an invalid input name before dispatch. Each issued ticket produced one committed row. Query entry counts were twice the product count, since delivery and late withdrawal reach the query while a lost acknowledgment does not. This uses independent connections in the same local process. Validate production failover, replica consistency, permissions, alarms and disaster recovery with the actual provider.

## Python ticket checks

[ADR 0202](../adr/0202-mcp-python-tickets.md) extends the [ASGI profile](../../integrations/mcp/python/README.md#ticket-requirements). The rc4 wheel's two clean builds produced the same SHA-256, `687429e34540154401af59d9562fde5db665d36f474314abbac77d38f384b04d`. Twenty [Python tests](../../integrations/mcp/python/tests/test_product.py) and four [cross-runtime tests](../../e2e/test/mcp-python.test.ts) per pairing passed with CPython 3.11.18 and Node 22.24.0, CPython 3.12.14 and Node 24.22.3, and CPython 3.13.5 and Node 24.22.3. Rebuild and check the exact wheel using [these steps](mcp.md#python-product-reads).

The synthetic Accounts fixture signed delegations for a two-read Notes service. Only one read required `fixed-single-use`. An ordinary person key saw its unguarded sibling. A general agent saw neither. Accounts refused to issue the exact agent run without a ticket. A reviewed person key and Govern run each returned the approved title once. Changing the argument, changing the receipt, retrying in a new interpreter or retrying after exhaustion never returned a second title. The test checks list namespace v2 and both bits for this mixed service. The unguarded fixture retained its original behavior.

### Signed approval cases

The two product verifiers processed identical ephemeral ES256 credentials. Vary nine binary fields in ascending bit order, from the least significant bit. The fields are agent, key client, Govern, fixed input, single use, compact ticket id, different argument with a matching current digest, changed receipt and misplaced raw grant. Repeat for an absent marker, `true`, `"once"`, the number `1` and `null`. For these 2,560 cases the ordered bit string of verifier decisions had `mcpDigest` value `sha256:4315f2e75ddef71d69c803dd73291db7d7dbf432006b41aca0b1a8b048e7461a`. Only 45 combinations passed credential verification. They still require product authorization.

| Accepted class with a matching receipt and no raw grant | Cases |
| --- | ---: |
| Ordinary caller with neither proof nor ticket | 32 |
| Person key, fixed input only | 4 |
| Person key, single use only | 4 |
| Person key, both | 2 |
| Govern agent, exact input with the Boolean marker | 2 |
| Govern agent, exact input and ticket with the once marker | 1 |

The classes are disjoint. For example, the last row fixes every field. The previous row leaves only the compact id bit free. An independent finite enumeration over these classes matched every decision. Each of the ten fields distinguishes at least one allowed case from a refusal. This result is specific to the stated variations.

### Shared primary

[Both store fixtures](../specs/mcp-product-guide.md#require-read-tickets) checked the same SQLite schema on a disposable primary. Each admitted one of 32 commitments to a common ticket, admitted 32 distinct tickets, then wrote a final ticket on a fresh handle. Every one of the 65 duplicate attempts per check failed. Python refused all 34 prior Node claims. A new Node handle refused all 34 Python claims. All 68 records were still live. The Python fixture separately detected bad handle creation, incorrect deadline handling, duplicate acceptance, lost independence and forgotten history. These tests exercise local commit visibility. They do not establish production durability, crash recovery or authorization for a real tenant.

## Per-tool key tickets

29 December 2026, local synthetic identities and data. See [ADR 0203](../adr/0203-mcp-key-slots.md) and [rollout](../runbooks/mcp.md#per-tool-key-rollout).

```sh
pnpm mcp:verify:key-slots
pnpm mcp:verify:agent-spend
pnpm --filter @admetos/accounts exec vitest run test/mcp-fixed-read.test.ts test/access-keys.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-group-grants.test.ts test/mcp-agent-reads.test.ts test/mcp-migrations.test.ts
pnpm mcp:workerd
```

- Node 22 and 24 ran [the SQLite grid](../../apps/accounts/test/mcp-key-slots.test.ts). For widths 1 through 12, savepoints walk every set of spent slots by adding positions in increasing order. From each set try every possible next tool, including repeats. Check the returned ID and slot, usage, membership and successful exchange count. Width `n` has `2^n` sets and `n × 2^n` attempts. Summed over the supported widths this gives **8,190 states and 90,114 attempts**. Exactly 45,057 issued and 45,057 refused repeats. An independent set enumeration gave the same ordered outcome digest, `42abacb4f51d54e4a331596ee256a7ef4e19970bd480aeaa78051fb1af70ca66`. The default unit run stops at width five. CI runs all twelve.
- At width 12, picking any two unobserved positions and swapping which was used gives identical observations for every other position and the total, yet opposite results for the next request at one of those two. The independent check tried every pair through width 12. Eleven direct bit observations plus the count suffice to derive the last bit. The deployed code stores all twelve for direct lookup.
- The grid also rejects legacy pooled writers, invalid positions, rewinds, multiple bits per update and replacement using an existing ID, key hash or audit reference. It exercises the database guard in isolation. [The issuer](../../apps/accounts/test/mcp-fixed-read.test.ts) additionally tests exact approval, seven contenders for one actual read and seven late changes covering role, teams, membership version, verification, parent permission, product and key. None of those late changes debits the key.
- Both grouped paths left the second slot available after the first was spent. The grouped statement rolled back on a forced second debit or audit failure. The agent regression repeated 298 request groups across 4,096 prior usage states and 1,646,592 accepted grants. These are finite local checks of the shared mapping and independent owner rules.
- Eleven compiled Workers and local D1 ran the [replica test](../../e2e/test/mcp-workers.test.ts). Two gateways raced the same Drive metadata read. Only one succeeded. A later group could still spend the content ticket. Both spent, the key stopped trading. The [script-free browser](../../e2e/test/mcp-permissions-browser.test.ts) tested 375 and 1,280 pixel layouts, unchecked defaults, independent selection, review, usage, receipt download and separate audit lookup. Demanding a shared count of one for a single per-tool ticket failed the allocation check as intended.

This covers all single-slot transitions for the supported size. It does not cover every interleaving, HTTP response, clock change or storage failover. Check a representative restored primary, independent product redemption stores and live client behavior before rollout.

## One-time OAuth tickets

29 December 2026. [ADR 0204](../adr/0204-mcp-oauth-tickets.md) adds a consent-level rule to the [personal setup](../specs/mcp-permissions.md#choose-one-time-oauth-reads). These results use disposable identities, local storage and synthetic product data. They establish no vendor certification or production latency.

```sh
pnpm mcp:verify:oauth-tickets
pnpm --filter @admetos/accounts exec vitest run test/mcp-oauth-tickets.test.ts test/mcp-consent-reads.test.ts
pnpm --filter @admetos/conformance exec vitest run test/mcp-receipts.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-migrations.test.ts test/mcp-group-grants.test.ts
pnpm mcp:workerd
```

Follow [Python and browser verification](mcp.md#python-product-reads) with the **installed** wheel and Chromium. Set `MCP_EVIDENCE=1` for the detailed signed decision records in the E2E and consent suites. Never collect request bodies, form values or tokens from a real workspace.

**Consent.** [First read form tests](../../apps/accounts/test/mcp-consent-reads.test.ts) replay the final issuer statement across 15 binary changes. Each of the editable-selection and ticketed versions has 32,768 outcomes. Only the unchanged case commits. The task commits consent, immutable approval, ticket commitments, two audit entries and the returned identifier. The editable client row is untouched. [Owner tests](../../apps/accounts/test/mcp-oauth-tickets.test.ts) include stale forms, credential rotation, lost eligibility after disconnection, a pre-existing edit, a narrower subsequent edit, a separately downloaded receipt and owner-only usage. [Migration tests](../../e2e/test/mcp-migrations.test.ts) cover an old first read code, new codes for an earlier approval, a released approval, a task, foreign-key cleanup, a failed transaction and an omitted audit insert.

**Issuance.** The [SQLite test](../../apps/accounts/test/mcp-oauth-grid.test.ts) captures the real reservation query from a 12-tool task and checks every distinct nonempty request set of size one to three. It uses an in-memory primary and freezes the database clock for replay. It verifies exact returned identities, prior plus new positions, issue numbers, positions in audit and total event count before rolling back each trial. For a set of size `k` with `r` free positions, the count is `C(12,k) × C(k,r) × 2^(12−k)`. Sum over eligible sizes to obtain this distribution.

| Newly issued | Requests |
| --- | ---: |
| 0 | 204,800 |
| 1 | 497,664 |
| 2 | 405,504 |
| 3 | 112,640 |
| Total | 1,220,608 |

The count-weighted sum is 1,646,592 issued positions. Set order is ascending prior mask then ascending requested mask. The digest of the canonical JSON string of decimal counts is `sha256:f8e94ddfe9ad3127d7e93ffaf0b5d4a7b26d467c23153f6ef515d8545b876e01`. All 4,096 balances differ on at least one singleton. This calculation covers unique subsets. Separate regressions exercise repeated names, missing positions and races.

The [release check](../../apps/accounts/test/mcp-oauth-grid.test.ts) replays a three-ticket call against 16 binary changes covering membership, verification, workspace, person and client limits, grant, expiry, consent, scope history, resource, registration, proof mode, installation, product metadata, reservation and audit. One of 65,536 observations emits three positions. Every other observation emits zero. Eleven additional isolated changes include team membership, registration metadata, a changed callback and revocation. An interrupted second insert cannot leave a partial issue.

**SDKs.** Two clean builds of `admetos_mcp-0.9.0rc5-py3-none-any.whl` produced `sha256:6ae16e93f4e4246f036fa392d29d4b6b45b8394bb651b5adf324619e45dd1175`. The Python suite covers 21 tests. The [cross-runtime suite](../../e2e/test/mcp-python.test.ts) passed against the installed wheel on Python 3.11.18, 3.12.14 and 3.13.5. It includes the [earlier 2,560 signed cases](#signed-approval-cases) and 2,560 new task cases. The new cases cross five marker values with nine bits for agent, key, app, proof, single-use flag, compact id, changed argument, moved receipt and public grant. Only JSON true and mask 56 pass. The ordered decision digest is `sha256:9436db2fc99822f8eb493a7fd594784e32c86ec976776adfd6cf9f1f1d71974f`. Each SDK received the same signed test tokens. Guarded ASGI reads exercised a Govern agent, personal key and OAuth client, each admitted once. All three replays after a restart failed.

**User and transport.** A [script-disabled browser](../../e2e/test/mcp-permissions-browser.test.ts) completed a task at 360 and 1,280 pixels, rotated credentials and downloaded a separate receipt. The [offline verifier](../../packages/conformance/test/mcp-receipts.test.ts) checks both private inputs and the independent audit fingerprint. The [two-gateway test](../../e2e/test/mcp-group-grants.test.ts) covers bearer and sender-bound access on both the individual and grouped issuer paths. When a grouped response disappears after issuance, neither debit is recovered by a forced replay under the earlier token. The [compiled rehearsal](../../e2e/test/mcp-workers.test.ts) uses 11 Worker bundles and two gateway instances. A changed file uses no slot, one of two attempts for the first file wins, and a group containing both names can still use the second ticket. The final Drive redemption count is 47 across all credential exercises.

Independent finite checks in the private `/pro` replay reconstruct the consent writes, request counts, minimum logical state, necessity of each release observation and signed task decisions. These checks rely on the issuer and product primary assumptions in the [rollout](../runbooks/mcp.md#one-time-oauth-rollout). A passing digest cannot attest to a live host or to the contents of an external database.

## Personal ticket rules

29 December 2026. [ADR 0205](../adr/0205-mcp-personal-tickets.md) enforces a separate ticket per exact tool on personal OAuth approvals or keys, independently. Run `pnpm mcp:verify:personal-tickets`. The [model test](../../packages/contracts/test/mcp-personal-tickets.test.ts) covers 128 combinations of registration mode, sender proof, OAuth ticket requirement, two pins, agents and specialists. Three key modes give 384 policies. For each policy it tests 24 routes including an unknown route, keys with editable, fixed, pooled and separate approvals, and each combination of missing, reviewed, alternate and changed registrations, proof and task class.

| Observations | Count |
| --- | ---: |
| Credential admission decisions | 9,216 |
| Product and graph projections, including enrollment, pause and a second off switch | 73,728 |
| Ordered policy pairs | 147,456 |
| Equivalent in the sample | 1,104 |
| Broader | 21,846 |
| Narrower | 21,846 |
| Both gains and losses | 102,660 |

The independent private `/pro` replay constructed accepted sets, computed all ordered differences and checked the full projection trace. For each of the 24 routes, it verified sufficiency of the proposed inputs and tested making each of eight policy inputs unavailable by the decision deadline. Each claimed necessary input was decisive in some pair of cases. The complete Cartesian sample and those timing checks establish minimality only for the modeled variables. The projection byte trace hashes to `809dc8dbf0479d8ccfd248aa1ca20e979aff2459ba1d7764e3ca34830288dc09` and the comparison byte trace to `0a99c783cf27bdf266ca9ec9ed6c4851635e283b5bf2bc19b78eed63af52d108` using SHA-256.

**Integration checks.** Run `pnpm mcp:verify:client-writes`, Accounts tests for `mcp-consent-reads`, `mcp-fixed-read` and `mcp-oauth-tickets`, conformance `mcp-receipts` and end-to-end `mcp-migrations`. The [client tests](../../apps/accounts/test/mcp-clients.test.ts) exercise both indexed prefixes, stale sample replacement without a count change, omission of controls by a previous form, ignored audit writes, unrelated edits, disabling keys and simultaneous agent changes. The [receipt gate](../../packages/conformance/test/mcp-receipts.test.ts) rejects hidden relaxations under an off switch. The [migration fixture](../../e2e/test/mcp-migrations.test.ts) preserves an older selection, checks both recursive-trigger modes and allows organization deletion.

With `MCP_BROWSER_TEST=1` run `mcp-permissions-browser` using the local Chromium configuration. Verify enrollment, administrator review, reuse of the approved registration, exact tasks, fixed key controls, removal and immediate denial. `pnpm mcp:workerd` compiled eleven Workers and tested the two controls together with DPoP on local D1. The previous general key lost access. Two independent key positions and two OAuth task positions redeemed through the replica trials. These checks use synthetic records. Verify actual host registration behavior, D1 timing, regional consistency and product limits separately.

## OAuth disconnection

29 December 2026. [ADR 0206](../adr/0206-mcp-disconnect.md) adds a reviewed owner operation and shares its atomic write with the provider API.

- `pnpm mcp:verify:disconnect` captures the actual [Kysely statement](../../apps/accounts/test/mcp-disconnect-grid.test.ts), then replays 65,536 cases in isolated savepoints. It changes session, membership, verification, membership epoch, workspace label, display name, registration, consent revision, audit insertion, linked code removal, access-token removal, refresh removal, consent deletion, approval cleanup, an unrelated workspace permission and expiry. Each observation includes the returned row and the counts of consents, approvals, grants, refreshes, opaque access tokens, pending linked codes and audits.
- Exactly two cases committed. The baseline and a separate workspace permission change both ended the consent. The remaining 65,534 retained the prior state. The independent private `/pro` check reduced the full grid to 32,768 combinations by dropping that unrelated permission. It tested each late signal on the baseline and single changes. Fifteen inputs were necessary on this model.
- [Accounts tests](../../apps/accounts/test/mcp-disconnect.test.ts) check owner isolation, simultaneous submission, membership and scope changes, stale registration, pagination, dormant entries, provider revocation, paired record preservation and failed writes. The [task test](../../apps/accounts/test/mcp-oauth-tickets.test.ts) spends a ticket and rotates refresh between preview and submission. These activities cannot prevent withdrawal.
- The [browser test](../../e2e/test/mcp-permissions-browser.test.ts) uses the owner's controls during registration enrollment and again to revoke the task. Both views work with scripts disabled. The [migration fixture](../../e2e/test/mcp-migrations.test.ts) keeps an existing authorization available on upgrade, refuses a stale session, retains a sibling workspace and verifies index use.
- `pnpm mcp:workerd` tests the new write with D1 and the two compiled gateway replicas. A live search with the current subject and a direct product call with the earlier subject both received HTTP 401. The static control schema remained available until token expiry. The other read approval remained intact and there was exactly one disconnect event.

These are disposable local fixtures. Check [each issuer and the actual host](../runbooks/mcp.md#oauth-disconnection-rollout) before rollout.

## Read ticket availability

29 December 2026. [ADR 0207](../adr/0207-mcp-read-budget.md) covers one non-spending check with at most six names against up to twelve fixed inputs. These counts describe deterministic local fixtures.

- `pnpm mcp:verify:read-budget` runs [the projection grid](../../apps/accounts/test/mcp-read-budget.test.ts). All 4,096 spent masks were crossed with all 2,510 visible subsets of size zero through six, in reverse request order. The key, OAuth and agent paths produced 30,842,880 matching projections, including 1,476,096 fitting nonempty sets. Original approval order, app order and tool order differ in the fixture.
- Independently, for twelve positions with `s` spent, `k` visible and `j` visible spent, the number of observations per ledger is `C(12,s) × C(s,j) × C(12−s,k−j)`. Impossible intersections have count zero. The separate Pro replay checks all buckets and the required information for six reads. Schema completeness and the six visible ticket states suffice. Withholding any one of them leaves conflicting outcomes. An unrelated hidden ticket has no effect.
- There were 46,656 nested projections across six names. Every projection agreed with direct intersection, including an empty result. Shared counters from zero through 10,000 were checked at all 28 pairs of outer and inner widths for 280,028 observations. Of those, 209,965 nonempty projections fit. No observation exposed more than the listed width.
- [End-to-end tests](../../e2e/test/mcp-read-budget.test.ts) cover the private binding, malformed requests, stale or contradictory replies, live narrowing and warm descriptions. [Grouped tests](../../e2e/test/mcp-group-grants.test.ts) and [agent tests](../../e2e/test/mcp-agent-reads.test.ts) cover two contenders and lost replies. [SDK tests](../../packages/sdk/test/mcp-prepared.test.ts) reject mixed versions, missing guards, reordered rows and inconsistent status.
- `pnpm mcp:workerd` exercises eight budget checks over local D1 with two compiled gateway replicas and eight product Workers. It includes a pooled key, competing callers on one per-tool key, a Govern run, rotated proof-bound tokens and HTTP 401 after owner disconnection. The [console tests](../../integrations/mcp/test/console.test.mjs) cover the offline argument choices.

The finite result covers ticket projection. Another caller may spend a ticket after observation. Production issuance, end-user consent, provider state and regional consistency require the [rollout checks](../runbooks/mcp.md#read-budget-rollout).

## Budget discovery cost

Compare [combined and separate lookup](../specs/mcp-gateway.md#combine-a-cold-budget-check) on **the same budget question**. Measure work and time in separate passes. The gateway still returns every permitted definition in request order with current limits and guards.

1. Run `pnpm mcp:bench:budgets:cost` for deterministic operation counts on instrumented bindings. Each of nine cold comparisons used one issuer request and four issuer statements in combined mode, down from two requests and five statements. Product listings stayed equal (1–6). The total private query, request body and response payload grew by 218 bytes for a single key or OAuth product and by 582 for one agent product. For multiple products it fell by 981–7,562 bytes. These counts exclude headers, transport and key redemption. With all static entries warm both paths needed just one budget request, one statement and zero listings. The two mixed warm cases with a dynamic Connections listing still needed two requests and five statements.
2. Capture three complete `pnpm mcp:bench:budgets` runs to separate logs on a quiet host. Combine with `node apps/mcp/bench/read-budgets.mjs run1.log run2.log run3.log > /tmp/trials.json`. [Reader](../../apps/mcp/bench/read-budgets.mjs) checks two passing suites, unique samples, exact order, counts and elapsed times. `pnpm mcp:bench:budgets:report` replays the [paired observations](mcp-budget-trials.json) in this tree.
3. The [timing harness](../../e2e/test/mcp-budget-load.test.ts) uses two local compiled gateway replicas and a shared disposable D1 per process. It rotates the personal key, proof-bound OAuth and agent run in six workspaces. Request Drive alone or Drive with Candor, each bound to one-use tickets. Disable metadata caching, alternate dispatch order, discard two rounds and measure eight rounds per workspace. Count from SDK invocation through validated result. Every process checks 720 SDK requests including warmup, 1,080 list grants, equal replies, no policy calls, no ticket debits and no recorded request errors. A pilot with 196 combined wins in 288 pairs was excluded before collecting the three release runs.

29 December 2026, local Workers. Times below are integer microseconds using nearest ranks. Each row contains 144 pairs. “Saved” is the median of the individual separate minus combined differences. “Clusters” counts the 18 workspace and process combinations whose median saving was positive. Compare the distributions separately from the paired statistic.

| Caller | Products | Combined faster | Saved | Clusters | Separate p50 / p95 / p99 / max | Combined p50 / p95 / p99 / max |
| --- | ---: | ---: | ---: | ---: | --- | --- |
| Key | 1 | 104 | 5,314 | 16 | 48192 / 94245 / 129903 / 281636 | 40888 / 80009 / 105991 / 189446 |
| Key | 2 | 105 | 6,975 | 16 | 60051 / 133329 / 222232 / 456261 | 52110 / 113630 / 162423 / 186378 |
| OAuth | 1 | 95 | 6,184 | 12 | 47542 / 91373 / 136575 / 233536 | 40913 / 89522 / 110092 / 126791 |
| OAuth | 2 | 95 | 8,009 | 14 | 56721 / 123069 / 412474 / 489943 | 51775 / 104641 / 198319 / 370622 |
| Agent | 1 | 104 | 3,838 | 14 | 32763 / 82044 / 218323 / 282328 | 28918 / 55943 / 88562 / 131726 |
| Agent | 2 | 107 | 5,360 | 18 | 42963 / 84121 / 342368 / 383426 | 37210 / 65048 / 95772 / 360031 |

Combined won 610 of 864 pairs and 90 of 108 clusters. The six pooled p95 values fell. Single-process tails sometimes rose. A separate review using `/pro` reconstructed 36 cells (three callers × two widths × three processes × two dispatch orders), 24 pairs per cell. Combined had the lower p50 in 32 cells, p95 in 24 and maximum in 23. The largest excess over the faster choice for p95 was 77,768 µs for combined and 163,863 µs for separate. Neither choice met a zero excess requirement in every cell. Repeating the review with each cell omitted at each of the three statistics identified the missing cell in all 108 cases. The [opt-in rollout](../runbooks/mcp.md#optional-combined-budget-discovery) allows local verification of the cost tradeoff, including warm caches, concurrent load and network latency.

## Whole-group ticket tests

[ADR 0209](../adr/0209-mcp-group-tickets.md) makes a stronger condition available on one approved pair or triple. Use `pnpm mcp:verify:ticket-groups` for the long replay. The ordinary suite samples eight prior slot balances on every ledger and seven shared grants. Results on 29 December 2026 follow.

| Issuer state | Prior balances | Test choices per balance | Transitions | Debited pairs | Debited triples |
| --- | ---: | ---: | ---: | ---: | ---: |
| Key slots | 4,096 | 286 | 1,171,456 | 67,584 | 112,640 |
| OAuth consent slots | 4,096 | 286 | 1,171,456 | 67,584 | 112,640 |
| Agent run slots | 4,096 | 286 | 1,171,456 | 67,584 | 112,640 |
| Shared key with 10,000 grants | 10,001 | 2 | 20,002 | 9,999 | 9,998 |

The [slot replay](../../apps/accounts/test/mcp-group-tickets.test.ts) takes real approvals and captures the production SQL for four different triples. It checks the mask parameter against the issued rows, fixes the test clock and replays that statement against each reachable prior balance. Test one reverse ordering for each subset of size two or three. Compare precise accepted positions, row ids, persisted use and audit. The 3,514,368 transitions cover these subsets and histories. Other argument values, permutations and deployments require separate checks. The [shared replay](../../apps/accounts/test/mcp-read-grants.test.ts) traverses the full counter, checking every new ordinal on each transition. All 49,992 issued grants across these isolated attempts matched.

An independent set model in `/pro` reconstructs every result. A group of width `k` has `2^(12-k)` admissible histories, since every position outside that set is unconstrained. There are 66 possible pairs and 220 triples. Removing the current state of any requested member made the decision ambiguous in all 792 checks. The model counts 9,135,104 ordered pairs of intersecting groups jointly eligible on the same starting balance, including identical requests. The first debit must stop the second. The count describes eligible pairs in the model. Separate network tests exercise representative races.

- [Client tests](../../packages/sdk/test/mcp-group.test.ts) check option validation, copying, response correlation and separate-method refusal.
- [Gateway and issuer tests](../../e2e/test/mcp-ticket-groups.test.ts) check deployment discovery, a competitor winning after policy, overlapping pairs released together, insufficient headroom, unmetered holders and lost, incomplete or altered issuer replies. Each of the four ledger kinds retains its unmatched ticket after overlapping requests.
- `pnpm mcp:workerd` additionally runs [compiled contention tests](../../e2e/test/mcp-ticket-workers.test.ts). A separate-issuance replica refuses the request. On the private replica two clients race for Drive, Candor and Collab under each credential. Expect one fully successful group per credential and 12 success events total on disposable D1. Three-product eligibility and actual product delivery are checked independently.

For a real deployment follow the [rollout and rollback checks](../runbooks/mcp.md#whole-group-debit-rollout). Never infer record delivery from the issuer ledger.

## Pooled key authority tests

Use `pnpm mcp:verify:pool-authority`. On 29 December 2026 the [Accounts test](../../apps/accounts/test/mcp-fixed-read.test.ts) captured the actual single, ordinary pair and whole-pair inserts from one limited personal credential. It replayed the statements against each of 65,536 combinations of 16 changes after the initial authority check. Independent variables covered the member, workspace, selected limits, key, both product installations and registrations, clock and interrupted writes. The test compared returned rows, counter, committed events and aborts on each attempt. The default suite runs the baseline and each individual change.

| Mode | Debits committed | Refused without a debit | Writes interrupted and rolled back |
| --- | ---: | ---: | ---: |
| Single read | 8 × 1 grant | 65,504 | 24 |
| Ordinary pair | 1 × 2 grants | 65,528 | 7 |
| Whole pair | 1 × 2 grants | 65,528 | 7 |

Every case started with three shared grants remaining. A change to the second installation, second registration or second audit event did not affect the single read. This explains the eight successes. The independent `/pro` replay matched the ordered outcome transcript of 196,608 statements and identified all 13 relevant conditions for a single read and all 16 for each pair. The [capacity tests](#whole-group-ticket-tests) vary remaining grants separately.

`pnpm mcp:bench:grants:cost` observed 11 issuer statements for grouped issuance of two capped reads compared with 15 on the separate path. With three products the counts were 11 and 19. The comparison includes selection and signature checks in the test harness. Statement counts omit SQL plan cost and cannot predict regional latency. [Rollout guidance](../runbooks/mcp.md#pooled-key-authority) includes those measurements.

## Mixed workspace

29 December 2026. `pnpm mcp:verify:workspace` ran [one through twelve additional product fixtures](mcp-workspace.md) in separate workspaces beside all eight installed handlers. For each size, the test checks who can see each selected read, who can execute, which product receives each receipt and what happens after the service withdraws its own link.

| Local sample | Read groups | Policy decisions | Ticketed grants | Delivered | Hidden selections |
| --- | ---: | ---: | ---: | ---: | ---: |
| One additional product | 5 | 11 | 6 | 10 | 7 |
| Twelve additional products | 9 | 25 | 20 | 24 | 32 |
| Sum over the twelve sizes | 81 | 210 | 150 | 198 | 234 |

In each run one product withheld the attempted read after withdrawal. A second, unspent key had prepared the same pair. Its group stopped at confirmation with no calls or debits. The healthy sibling remained eligible until the key was revoked. The two delayed listing tests also exercise full-token and credential-scoped discovery. The new observation must finish with the service withdrawn while the old successful listing is still waiting.

Independent review enumerated 79 distinct feasible combinations of added products, groups, built-in reads, credentials and preparations on one or two member keys. Every size attained the bounds in the [grouping argument](mcp-workspace.md#why-these-groups). Seven and eight additions each took 32 SDK requests after splitting four groups evenly, down from 33. Total SDK calls across the twelve sizes were 361. This counts the named client in the harness, excluding browser submissions, the independent native listing and downstream traffic.

A private repeat with the reviewed source portions for twelve independent services used synthetic records, the packed SDK and both alternative product sets in separate runs. Each run reached all twenty handlers, including thirteen independent record query entries. Each matched the twelve-addition row. The public sweep uses fixture services and requires no external source. Neither run changed a production grant or checked a live deployment. Test policy, vendor responses, account state, product boundaries and durable storage still need validation in each target.

## Private Worker starter

29 December 2026. `pnpm mcp:verify:local` passed four scaffold and generated-product checks, including the shared 32,768-case SQLite authorization table, 16 accepted configurations, and five tests in the generated D1 project. Signed isolation in the D1 example used three person roles, two tenants, one visible record ID and one hidden ID. It recorded 15 executions and 18 denials, including weaker credentials and repeated tickets. [The package smoke test](../../../.github/scripts/consumer-smoke.sh) also created the project and verified its exported manifest and listing from the packed dependencies.

`pnpm mcp:verify:worker-starter` compiled the [Worker starter](../specs/mcp-worker-starter.md) with the local Wrangler compiler. The [fixture](../../e2e/test/mcp-worker-starter.test.ts) shared one local D1 primary across two simultaneous workers and a third fresh worker. It tested the following transitions with local Accounts, signed credentials and the gateway.

| Record access at call | Issuer debits | Product redemptions | Results across simultaneous copies |
| --- | ---: | ---: | ---: |
| Authorized | 1 | 1 | 1 |
| Record grant removed | 1 | 0 | 0 |
| Link withdrawn during redemption | 1 | 1 | 0 |
| Restored under new authority | 1 | 1 | 1 |

The still-unspent part of the key could no longer list the read after a membership mismatch. Revocation ended the connection. The third isolate rejected both tested spent tickets, including the one withheld after withdrawal. Each isolate fetched the local public signing keys once. No unexpected outbound destination was observed. These results cover a local emulator, synthetic access records and a fixed example. They give no production latency or recovery guarantee.

## Record lookup

29 December 2026. `pnpm mcp:verify:local` ran [the generated project tests](../../packages/conformance/templates/worker-read/checks.mjs) against disposable SQLite databases. Separate and combined lookups agreed across 32,768 identity, role, grant and record configurations. The two workspaces returned distinct titles for the same ID. For ten admitted cases the record checks required 30 separate primary reads versus 20 with the join. A real ticketed call adds one ticket write with either approach. In 1,024 combinations of handoff conditions only the original request with every required field and the matching unconsumed check was accepted. The private independent model reproduced both sets.

For a latency comparison use three complete logs from `pnpm mcp:bench:records` on an otherwise idle host. Run `node apps/mcp/bench/read-records.mjs run1.log run2.log run3.log` to collect a new report. Keep raw logs private. `pnpm mcp:bench:records:report` replays the [numeric observations](mcp-record-trials.json). The [reader](../../apps/mcp/bench/read-records.mjs) validates every row, order, duration and run before aggregating.

The [timed test](../../e2e/test/mcp-record-load.test.ts) compiles the D1 Worker and a test-only separate lookup, applies the same migrations to isolated databases and uses the same local signed request for each pair. Each process exercises six workspaces, two roles and three record policies. The execution order rotates. After two warmups per case it records eight pairs per case. Each service must return the same product result and spend 180 tickets including warmups. Timing includes the local service call and response body transfer. Signing, assertion work, gateway and browser time are outside the interval.

| Caller and record | Outcome | Combined faster / 144 | Positive workspace medians / 18 | Median paired saving in µs | Separate p50 / p95 in µs | Joined p50 / p95 in µs |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Member, visible | Returned | 85 | 11 | 1,119 | 18,270 / 39,576 | 15,876 / 36,994 |
| Member, hidden | Denied | 113 | 16 | 2,195 | 11,264 / 22,667 | 9,060 / 22,160 |
| Member, admin only | Denied | 105 | 14 | 2,225 | 12,050 / 29,679 | 9,730 / 23,886 |
| Admin, visible | Returned | 86 | 9 | 1,463 | 17,199 / 42,707 | 16,635 / 31,307 |
| Admin, hidden | Denied | 101 | 14 | 1,274 | 11,395 / 30,805 | 9,967 / 24,325 |
| Admin, admin only | Returned | 91 | 9 | 1,735 | 16,735 / 49,859 | 15,445 / 39,252 |

The join was faster in 581 of 864 pairs, 285 when first and 296 when second. There were 73 positive workspace medians out of 108. Five of 18 individual process and workload comparisons had a higher joined p95. The joined p99 rose in four of six pooled scenarios. An independent `/pro` review separated process and order into 36 cells. The joined lookup led at p50 in 35 and at p95 in 25. Neither approach won every cell. Removing any cell held the corresponding review in all 108 checks across three quantiles. These trials support a local example with fewer primary requests. Measure on the real product and its own traffic mix before adopting the [SDK option](../specs/mcp-local.md#join-a-record-check-to-a-lookup).

## Private service composition

29 December 2026. `pnpm mcp:verify:services` reproduced all 4,095 nonempty subsets of twelve independent proposals over an unsorted eight-row base. The ordered transcript covered 24,576 additions. Every set received a distinct combined proposal ID. Changing only one owner's manifest description produced the same registry and a different review ID in each of twelve cases. All twelve substitutions failed the original independent check.

A separate dynamic program in the private /pro replay checked every possible last addition and every insertion position in its minimal predecessor. All 24,576 predecessor transitions and 356,352 placements yielded the same minimum per subset as the implementation. This recurrence covers 1,302,061,344 possible nonempty arrival sequences for these fixtures. The implementation executed one input order per subset plus targeted permutations. The replay also checked each of the twelve individual changes with the affected evidence delayed until after the decision. See the [order argument](../adr/0214-mcp-service-composition.md#order-and-reproducibility) for the general placement rule.

The packed consumer test generated two local Worker projects and reproduced the combined proposal. It rejected a singleton as the combined registry. The mixed [workspace rehearsal](mcp-workspace.md) used independent pins, verified the combined registry in reverse review order and compared its read list with the actual local service catalogs before running the gateway. Both alternate 20-product workspace runs retained their original outcomes. These tests use synthetic records and grants.

`pnpm mcp:bench:services` compared twelve individual staging checks against one composition checking those same IDs. One warm-up of each path preceded four [measured pairs](mcp-service-trials.json) per size, with each path going first twice. The first base was the checked-in registry. All others were synthetic. Each addition had one read. Times are local elapsed medians in milliseconds on Node 24.22.3. The individually staged path did less work at the end since it produced no combined decision.

| Base products | Base tools | Pretty-printed bytes | Twelve individual checks | Combined review |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 125 | 21,810 | 57.98 | 25.60 |
| 256 | 5,120 | 782,949 | 550.70 | 139.01 |
| 1,024 | 65,536 | 9,710,485 | 4,199.54 | 643.16 |
| 2,036 | 109,944 | 16,336,745 | 7,539.40 | 1,358.02 |

The combined path finished first in all 16 pairs. This small, single-process check excludes disk, remote access, CI scheduling, live traffic and deployment. A successful 2,048-row registry check establishes no claim that one Worker can bind that many products. Confirm the actual service binding limits, account quotas and routing topology separately.

## Record service targets

29 December 2026. `pnpm mcp:verify:record-routes` checked the [target activation calculation](../runbooks/mcp-record-targets.md) for every subset of eight installed products and twelve generated record services. It reused the 256 built-in binding configurations and the single verified 20-product registry. The test checked service bindings, exact URLs, enabled routes, suspension and retention of the Accounts and Events ports across 1,048,576 assignments. This exercised the actual route calculation. Only the two runtime cases below started local Workers.

Across all assignments the totals were 10,485,760 active product bindings and 71,827,456 tool appearances. The independent /pro replay matched the transcript using the checked-in product inventory and one read per generated service. Product and tool counts alone identify only 108 individual assignments. The 1,404 possible count pairs include 4,224 distinct assignments with nine products and 32 tools. Admission therefore checks the exact IDs.

Both the ordinary and measured runs of `pnpm mcp:target:rehearse:records` produced these results. Each used 25 service configurations and started 23 application and platform Workers locally, plus the test harness's replicas and supporting services. The measured run also used a disposable offline install, 25 measured Worker outputs with a CycloneDX inventory, and a custody check for every active product that rejected a retracted decision.

| Active services | Tools on owner credential | Tools on agent credential | Products installed for ticket exercise | Ticket debits | Records returned | Withheld after debit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Eight built-ins and twelve record services | 67 | 60 | 12 | 12 | 11 | 1 |
| Drive and the last record service suspended | 46 | 41 | 12 | 11 | 10 | 1 |

A separate restricted credential exposed 13 tools and a disabled one exposed 12 in each configuration. The member holding record tickets used the same record ID across products. Data remained local to the selected tenant and product. An access change during the last enabled read prevented delivery after debit. The used masks were 4,095 and 2,047. The /pro replay reproduced both runs' observations including ten grouped requests per configuration. These are synthetic cases and do not establish remote runtime identity or performance.

The release preflight checks declared D1 identities on active independent services even when an owner calls the binding something else. A service may use a different storage system. The target compiler also checks exact database identity for suspended Workers. Comparison rejects a mislabeled Worker entrypoint or component identity even if the pinned file hashes agree.

## Independent service targets

29 December 2026. The [owner procedure](../runbooks/mcp-owner-targets.md) passed nine tests with `pnpm mcp:target:owners:test`. The fixtures used two private applications with different publisher classes and three fixed, one-time person reads. Neither fixture module could run successfully. The test checked that the compiler could measure the bytes and reproduce the registrations without executing either module. It also checked that both the modules and the independently supplied registrations stayed outside the platform compiler workspace.

| Synthetic target | Workers including owners | Local D1 identities | Active products | Active tools |
| --- | ---: | ---: | ---: | ---: |
| Eight built-ins, two independent services, one independent service paused | 15 | 11 | 9 | 127 |
| Eight built-ins, one managed record service, two independent services, Drive and one service of each additional type paused | 16 | 12 | 8 | 105 |

An offline build of the first target measured 13 local modules. Its CycloneDX inventory had two independent service entries, exactly one of which appeared as a dependency of the gateway. The inventory contained no owner endpoint URLs or private fixture payload. Six component tests, 11 release preflight tests, six record target tests and 16 base target tests also passed.

Negative cases included a different publisher class, changed review, module or inventory bytes, duplicate keys, omitted files, extra files, directories reached through links, hard links, a named pipe, oversized inputs, shared database identities, another service's version, redirected bindings, unapproved public exposure and missing evidence. Comparison detected a changed artifact and movement of an independent ledger. These tests cover offline intake and control decisions. They cannot establish authorization in a deployed backend.

## Independent Worker runtime

The [measured two-product rehearsal](../runbooks/mcp-owner-targets.md#local-runtime-check) ran locally on 29 December 2026. Both registrations, the joint release decision and each private binding were reconstructed. Thirteen locally built platform modules covered the 11 platform Workers exercised and the separate Web and Edge entries. Two additional repository-owned applications were built separately, measured as services and exercised through their approved private bindings. Withdrawing an active independent product owner's signed decision removed coverage.

The synthetic applications served two distinct paths, `/api/mcp` and `/api/mcp/mcp`. One first-party registration and one installation reviewed through the workspace form supplied three reads using `ref` and `label`. A neighboring organization shared the reference and local grant name. Its result never reached the caller. The first attempt revealed a bug in the fixture. Requiring arguments on a signed tool listing hid every operation. The fixture now selects only authorized operations for listings and enforces the exact record grant for calls. The corrected run and a fresh measured build agreed.

| Configuration | Group with wrong input | Delivered and receipted | Per-product redemption counts | Used mask | Reuse |
| --- | --- | ---: | --- | ---: | --- |
| All enabled | Refused before debit | 3 | 2 and 1 | 7 | HTTP 401, key exhausted |
| Drive and Projects paused | Refused before debit | 2 | 2 and 0 | 3 | Refused, key still valid |

The client alternated gateway replicas across seven requests per case. The independent /pro replay matched all discovery counts, debit masks, product ledgers, denials and request totals. In the exercised states, matching inputs and availability of **every requested ticket** were jointly sufficient to distinguish group admission. A valid key alone could not predict the result. This finite check says nothing about the truth of real operator evidence or the behavior of unrelated data stores.

## Pilot output labels

On 29 December, the focused conformance run passed 21 tests in `mcp-adoption`, `mcp-pilot` and `mcp-services`. The two optional service sweeps were outside this run. The new matrix starts with all four combinations of explicit and omitted labels across two reads. It proves they produce the same group proposal under the same access decisions, preserve the original inputs and pass independent verification. Removing a required label and recomputing the individual proposal still fails group review. Each trusted variant fails before candidate generation. The CLI fixture checks report order and both emitted labels.

## Registration streams

On 29 December, Node 22 and 24 both passed the byte split, limit, invalid encoding, premature end and stream interruption tests in `target-payload.test.mjs`. The Python target test sends the same registration request with an additional 2 MiB of insignificant whitespace through the real Vite child. Both runtimes reproduced the same review, outputs and checks within each run. The earlier synchronous reader had returned `EAGAIN` while handling a full set of independent services.

## Compiled workspace

29 December 2026. A separate private trial paired the eight repository products with one selected read in each of twelve independently maintained services. It used reviewed portions of handler source, synthetic immediate dependencies, neighboring local tenants, local D1 ledgers, a private target compiler and workerd with two gateway instances. The 20 installed products accounted for 137 active tool definitions. The run exercised 20 different operations. Approval and live status remained false. The private source pins, product-specific scripts and alternate revision are maintained outside the platform tree.

The test first tried a mismatched input. All twelve tickets remained available. It then delivered twelve distinct successful reads, each with an untrusted output label. Three further passes withdrew one local identity in each triple immediately after redemption. Every selected service lost access once, while both unaffected siblings returned their authorized result. The 48 independent receipts included 36 successful results and twelve errors without product data. Four spent credentials each failed a further check. Turning off the person's access withheld all twelve reads and refused a previously prepared group without spending another ticket. The twelve person-only reads were invisible to the delegated agent. This first series accounted for 56 call exchanges including the eight base reads.

We then repeated the twelve reads with a reviewed SDK plan. Two budget checks and four group calls in two waves replaced ten host requests, a 40% reduction for this fixture. The plan refused reuse without an extra send. A further run checked all twelve in one issuer statement charged at two units and delivered the same twelve via four guarded calls in two waves. That took five host requests, half the starting count. Six required triples paired each added service once with another added service and one of three existing products. Six partial selections were incomplete. All 18 members ran with complete groups. Each of the two workspace variants, including reversed input order, finished with 98 audited exchanges, 86 returned results, 12 withdrawals and twelve unused rights after suspension. An independent `/pro` check reconciled these totals with the plan and all twelve coverage bits. This measures request count. Network latency and provider capacity depend on the deployment.

The [two-product public rehearsal](../runbooks/mcp-owner-targets.md#local-runtime-check) and [private test API](../runbooks/mcp-owner-targets.md#trusted-test-modules) describe how to exercise the same controls without importing submitted code. Synthetic tests cannot demonstrate deployed version identity, actual provider service, tenant access, or authority for the rest of any legacy catalog.

The repository-owned `pnpm mcp:target:rehearse:owners --store "$(pnpm store path)"` run checked both variants, the measured materials and retraction. With all base routes active, three groups returned eight base receipts in seven gateway requests, including preparation and an exhausted credential check. Suspending Drive reduced the fixed group to two and the total to seven. The agent still completed three reads. Two additional independent products returned three receipts with all routes active and two with Projects also suspended. No unapproved outbound request reached the fixture network.

## Private service packaging

On 29 December, `mcp-owner`, `mcp-services`, `mcp-pilot` and `mcp-adoption` passed 28 focused tests with two optional service sweeps excluded. Synthetic rehearsal, staging and production-shaped examples reproduced a five-file export and refused stale control decisions, version and identity drift, public routes, substitutions, extra files, links and duplicate JSON members. A byte-only manifest change preserved the semantic release ID and changed the review subject.

The independent controller issued two single-app requests for distinct publisher classes. Its Python intake and the TypeScript packager reproduced each other's artifact, D1 identity and product release ID. Both apps passed grouped review on one base. The synthetic Worker contained a throw statement that must stay inert. No submitted JavaScript appeared in the compiled overlay. See [the handoff](../runbooks/mcp-service-package.md) for operational checks.

## Ticketed read plans

Reproduce the [host inspection](../specs/mcp-gateway.md#check-tickets-across-a-plan) with `pnpm mcp:verify:runs`. `MCP_PLAN_BUDGETS` records each decision in [the SDK test](../../packages/sdk/test/mcp-read-plan.test.ts). For each width from two through twelve, `personal` enumerates masks in increasing order. Bit zero corresponds to the first canonical name. `p` accepts the ticket check and `1` or `2` indicates the first check exposing a spent slot. `shared` covers balances zero through width plus one, followed by 10,000. `s` accepts, `i` signals known insufficiency and `x` stops on a split balance.

On 29 December the independent finite model agreed on all 8,188 per-tool masks and 110 shared cases. A minimal-observation search required each disjoint per-tool result. For widths seven through twelve even *all* capped counts together failed to distinguish enough shared tickets from six. The proof assumes an unchanged balance during observation. The server must check again at issuance.

The [list](../../packages/sdk/test/mcp-read-list.test.ts) and [planner](../../packages/sdk/test/mcp-read-plan.test.ts) tests cover malformed budgets, repeated guards, authority changes, copies, sibling completion and refusals. [Issuer trials](../../e2e/test/mcp-ticket-groups.test.ts) spend one competing ticket before dispatch with a shared key, per-tool key, delegated agent and OAuth consent. Each refusal preserves the other ticket. [OAuth tests](../../e2e/test/mcp-oauth-client.test.ts) distinguish separate registrations, two sessions on the same consent, rotation and local ownership of a preview.

In `pnpm mcp:target:rehearse:records --store "$(pnpm store path)"`, [the local D1 trial](../../e2e/test/mcp-target-records.ts) uses a separate key for each plan. `MCP_TICKET_PLAN` covers version 3 and `MCP_PLAN_SNAPSHOT` covers version 4. Both count requests from the plan's host. The competing credential holder uses the same key and a different client. Its own check and call are excluded from the host count and its debit is included in the database total.

| Twelve installed record services | Protocol | Inspections | Group requests | Plan results | Tickets spent |
| --- | --- | ---: | ---: | ---: | ---: |
| All eligible | 3 | 2 | 4 | 12 | 12 |
| All eligible | 4 | 1 | 4 | 12 | 12 |
| Competitor takes a slot in group two | 3 | 2 | 2 | 3 | 4 |
| Competitor takes a slot in group two | 4 | 1 | 2 | 3 | 4 |
| Last service suspended | 3 | 2 | 0 | 0 | 0 |
| Last service suspended | 4 | 1 | 0 | 0 | 0 |

For the eligible case the three request counts were ten, six and five. The first path inspected both windows and checked the budget again before each group. It also tested a withdrawal at redemption. The other two used [guarded ticket plans](../adr/0226-mcp-ticket-snapshot.md) with one live authorization decision for each group and no automatic retry. With competing use, both plans delivered the first triple and stopped at the second group. Neither spent the two remaining tickets of that refused group. The first path differs in outcome, so the comparison covers request counts only.

Independent enumeration in the private replay counted 462 partitions of twelve named reads into two six-name inspections, 15,400 partitions into four triples and three pairings of four groups into two waves. A five-request plan meets the [host request bound](../adr/0226-mcp-ticket-snapshot.md#bounds-and-assumptions). Product listing exchanges, local checks and product invocations remain separate. No external service or live record was used.

## Required ticket groups

[ADR 0223](../adr/0223-mcp-issue-together.md) lets a person or Govern require the complete two- or three-read debit when approving a request. The [owner guide](../specs/mcp-permissions.md#require-all-tickets-in-one-request) and [rollout](../runbooks/mcp.md#required-ticket-group-rollout) distinguish this from a host voluntarily asking for all grants at issuance.

```sh
pnpm --filter @admetos/contracts exec vitest run test/mcp-read-inputs.test.ts test/mcp-agent-reads.test.ts
MCP_EVIDENCE=1 pnpm --filter @admetos/accounts exec vitest run test/mcp-required-group.test.ts --silent=false
pnpm --filter @admetos/accounts exec vitest run test/mcp-fixed-read.test.ts test/mcp-oauth-tickets.test.ts test/mcp-agent-reads.test.ts
pnpm --filter @admetos/e2e exec vitest run test/mcp-migrations.test.ts test/mcp-ticket-groups.test.ts
pnpm --filter @admetos/conformance exec vitest run test/mcp-receipts.test.ts
pnpm mcp:check:browser
pnpm mcp:workerd
```

For approval width `k` enumerate all sequences of length 1 through 3 over `k` slots and one missing cell, with the host requirement absent or true. The [admission suite](../../apps/accounts/test/mcp-required-group.test.ts) reports `2 × (3 + 9 + 27 + 4 + 16 + 64) = 246` decisions. Exactly `2! + 3! = 8` succeed. The independent finite model requires the flag, the correct length, every cell authorized and no duplicates. Omitting any one condition admits a counterexample.

For keys, OAuth and agents, enumerate all combinations of visible and spent masks. Of `3 × (4² + 4³) = 240` observations, six fit before routing. Each requires complete visibility and an empty spent mask. Reprojecting a view onto every subset agrees with the direct calculation. Historical partial usage is included even though a valid new mandatory debit writes the complete set.

- [Gateway checks](../../e2e/test/mcp-ticket-groups.test.ts) cover refusals before policy, unsupported routes, suppressed hidden names, ordinary grant paths, an unmarked complete set and a reversed complete SDK plan. Each successful required plan dispatches three product reads and records three marked grants.
- [Compiled Workers](../../e2e/test/mcp-ticket-workers.test.ts) race two hosts on a pooled comparison, per-tool key, OAuth task and agent run. One complete group per credential gives twelve successful issuer events. Nine are marked when the three eligible authorities require the set. None are marked for ordinary host-selected groups. These runs use local D1 and synthetic identities.
- [No-script Accounts](../../e2e/test/mcp-permissions-browser.test.ts) checks key and OAuth screens, later sign-in, permissions and current access. [Offline console checks](../../integrations/mcp/test/console.test.mjs) cover a required key and task, mismatched independent expectations, cleared local values and layouts at 390 and 1440 pixels in both themes. [Receipt tests](../../packages/conformance/test/mcp-receipts.test.ts) exercise the same expectations through the CLI and library.
- [Upgrade tests](../../e2e/test/mcp-migrations.test.ts) apply the real schema suffix, verify rollback, retained balances and immutable approvals, and reject malformed widths and markers.

These finite models do not establish distributed consistency or guarantee product delivery. Verify multi-region behavior and every supported host before release.

## Schema query version 3

On 29 December 2026 the [bounded dictionary](../adr/0224-mcp-schema-packing.md) restored the single-statement release check for Accounts through 0042. The previous representation needed 108,849 bytes, exceeding the 98,304-byte cap. Version 3 used five replacement steps and 97,698 bytes. That is the first feasible dictionary size for this catalog and encoder. Allowing all 64 steps would reduce this particular statement to 74,706 bytes. Future savings depend on the definitions.

| Local database | Migrations | Explicit objects | Query bytes | Steps |
| --- | ---: | ---: | ---: | ---: |
| Accounts | 42 | 174 | 97,698 | 5 |
| Billing | 4 | 38 | 13,224 | 0 |
| Candor | 9 | 79 | 23,488 | 0 |
| Cards | 3 | 27 | 9,927 | 0 |
| Collab | 3 | 16 | 4,696 | 0 |
| Connections | 5 | 25 | 7,822 | 0 |
| Drive | 10 | 54 | 19,777 | 0 |
| Events | 13 | 35 | 13,047 | 0 |
| MCP | 2 | 8 | 5,530 | 0 |
| Messaging | 9 | 45 | 11,122 | 0 |
| Research | 3 | 14 | 4,538 | 0 |
| **Total** | **103** | **515** | **210,869** | **5** |

`pnpm mcp:schema:local` matched all eleven disposable Wrangler D1 instances. The resulting source contract is `sha256:f8825f54643dd7135f7bf279cd8f116c987be4ef76cc30663c6a9b9020b4fb6a`. This checks metadata and the ordered migration ledger. Only an operator with access to the intended deployment can verify that target.

Run `MCP_EVIDENCE=1 pnpm mcp:schema:test` to reproduce the [nine tests](../../integrations/mcp/test/schema_test.py). They check the actual read-only SQLite expression, Unicode and every code as source data, one-byte size boundaries, unknown changes, mixed releases and malformed evidence. The finite sizing test enumerates 256 dictionaries for eight synthetic tokens and observes the planner at 27 limits. An independent calculation with `/pro` reproduced the minimum feasible pass counts from token lengths, frequencies and wrapper size, including one impossible limit. See the [release instructions](../runbooks/mcp.md#database-comparison) before checking a real deployment.

## Private client guides

29 December 2026. [The export tests](../../packages/conformance/test/mcp-discovery.test.ts) run a trusted product with test keys and four signed discovery cases. They observe only `tools/list`. A late edit of the source inputs cannot change the release. A partial listing, failed probe or invalid instructions produce no export. A changed workflow changes both file and review fingerprints.

`MCP_EVIDENCE=1 node integrations/mcp/test/client-guides.test.mjs` exercises [selection and verification](../../integrations/mcp/test/client-guides.test.mjs). All 4,095 nonempty subsets of twelve sample apps had the expected app order and exact file bytes. A separate Python implementation using `/pro` rebuilt the complete ordered fingerprint trace. It matched `e0416b65b3fab9fb773ebd15de50014729a56148d0867d23c1fadb0a51b24451`. Among 64 combinations of workspace, issuer, gateway base, tool surface, fingerprint and file changes, only the unchanged selection passed. Each of the six dimensions was necessary to distinguish every outcome in this finite test.

The CLI rebuilt all seven profiles and the complete kit with two private products and one built-in product. The [offline page](../../integrations/mcp/test/console.test.mjs) exercised a separate local set in Chromium at widths 390 and 1,440, in both color schemes. We checked the ZIP entries and file comparison, including a delayed read and an edit during verification. The page made no external requests.

The private source rehearsal used thirteen candidate workflows for twelve independently maintained apps, with one alternate release. Signed discovery read each single-operation fixture. For each of the two combinations the CLI built and verified eight ZIPs. Every client contained seven common skills, eight built-in guides and twelve independent guides. The HTTP index still described fifteen remote resources. The two selections and ZIP collections differed. Test identities, mock grants and non-routable targets stayed in the temporary build. These results establish local packaging behavior. No external host, real product access, live issuer, publisher identity or human approval was verified.

## One ticket decision

[Protocol](../specs/mcp-gateway.md#one-ticket-decision) · [Reasoning](../adr/0226-mcp-ticket-snapshot.md) · [Host](../../packages/sdk/README.md#check-a-whole-ticket-plan)

The public check has a single binary answer to whether the selected tickets fit. Test the information supplied to the gateway separately from whether a particular product releases a record.

- `pnpm mcp:verify:ticket-plan` enumerates all selections of size 7 through 12 against every spent mask of twelve tickets for personal keys, consent tickets and governed runs. The test compares the implementation to the set rule. The 19,488,768 cases include 105,939 fits across those three ledgers. Shared balances range from zero to 10,000, with 59,949 fits in 630,063 cases. Every visibility width up to the selection width is exercised. A complete selection, a current ledger and a supported listing remain necessary.
- `MCP_EVIDENCE=1 pnpm --filter @admetos/contracts exec vitest run test/mcp-ticket-plan.test.ts --silent=false` checks the request and result contracts. Of the 4,032 ordered compositions for these widths, 2,217 can use the cold combined path with at most six disjoint products. An independent two-bin enumeration compared every composition against the request decoder and listing planner. Wider or split products retain ordinary narrow listings.
- `pnpm --filter @admetos/e2e exec vitest run test/mcp-ticket-groups.test.ts test/mcp-resolution.test.ts` checks current authority, separate and combined paths, grant binding, old responses, interrupted transfers, ineligible grants, one shared balance, exact argument approval and DPoP refresh. The set includes four credential types on seven real product reads, a race for a later ticket, and eight reads at one product split into 6 and 2 with no wider selection. No previous response may replace a new authority read. The SDK tests reject changed names, omitted slots, switch of principal, swapped connections, duplicate conditions and reuse of an issued preview.
- The offline browser test selects nine reads across two products, copies a single `ticketReads` argument, then shrinks the set to six. The original value disappears and copying is disabled. The test covers 390 and 1,440 pixel views in both color schemes.

### Issuer work for ticket plans

`pnpm mcp:bench:ticket-plans:cost` uses [the complete issuer path](../../e2e/test/mcp-plan-cost.test.ts) with real local OAuth, private token exchange, signature checks, key redemption, SQLite preparation and the two test products. Compare the same approved exact inputs with either two version 3 checks or one version 4 check. The enabled path combines disjoint cold listings. The reusable case primes the metadata cache before each observation. Both paths require every name, an identical ticket mode and a complete matching report.

| Credential | Listings | Version 3 issuer calls | Version 4 issuer calls | Version 3 SQL prepares | Version 4 SQL prepares |
| --- | --- | ---: | ---: | ---: | ---: |
| Fixed personal key | 2 cold | 4 | 2 | 16 | 8 |
| Fixed personal key | 0 on reuse | 4 | 2 | 10 | 5 |
| OAuth with proof | 2 cold | 2 | 1 | 8 | 4 |
| OAuth with proof | 0 on reuse | 2 | 1 | 2 | 1 |
| Governed agent | 2 cold | 2 | 1 | 8 | 4 |
| Governed agent | 0 on reuse | 2 | 1 | 2 | 1 |

Each row held for both seven and twelve reads on Candor and Drive. The twelve paired observations totalled 32 versus 16 issuer calls, 92 versus 46 prepares and twelve product listings on either path. Combined request query strings, bodies and issuer response bodies measured 97,193 versus 67,609 bytes in one run. Counts exclude headers and transport framing. Token lengths can vary. SQL prepares are neither billable operation counts nor query-plan cost. These results describe static, disjoint private products with both opt-ins enabled. They do not apply to split products, live record links, dynamic providers or actual execution.

The first prototype kept the two exchanges separate on every cold plan. It used three issuer calls and nine prepares for a cold OAuth or governed plan against two and eight on the baseline. The combined version avoids that regression for eligible sets. The direct directory path remains available when batching is disabled or impossible. Measure its cost on the target mix before rollout.

### Overlapping debits and delivery

`MCP_EVIDENCE=1 bash specs/tla/run.sh McpTickets` used the [bounded model](../../specs/tla/README.md#mcptickets). TLC found **977 distinct states**. The six negative controls each violated the intended invariant when its guard was removed. The five reachability checks each found a witness with all guards present. In particular a timeout can leave zero debits or a committed pair. Only the final product check can withhold a record after local withdrawal following redemption.

A separate integer-mask enumerator in the private `/pro` replay traversed 2,262 transitions across the same 977 states. These comprised 381 named-ticket states, 381 shared-pool states and 215 states for one mandatory pair. For the shared pool with one missing result and an idle competitor, the receipt of issuer commitment distinguished the paid and unpaid cases. Permission status, link availability, the earlier observation and the missing payload together could not. Even proof of debit cannot establish delivery. These are results for the stated finite model. The storage and transport tests exercise the implementation separately.

### Ticket inspection latency

The [paired workload](../../e2e/test/mcp-plan-load.test.ts) sampled three independent local workerd starts on Node 24.22.3, each with eight fresh workspaces. One fixed personal key, one proof-bound OAuth connection and one governed agent in each workspace selected seven or twelve named reads over two private products. Both methods used the *same* per-tool connection within a pair. Version 3 sent two searches using `prepareTicketList`. Version 4 sent one using `prepareTicketPlan`. A cold run disabled metadata reuse. A reuse run allowed credential-partitioned metadata with a fresh directory and ticket inspection. Both enabled private listing resolution and grouped issuance. There was no execution, product policy request or ticket spend.

Each workspace and condition had a warmup pair followed by six measured pairs. Calls within a pair were sequential, alternating which method ran first. Role and task order rotated. The test checks 2,016 search requests per process including warmup. The [numeric observations](mcp-plan-trials.json) contain 1,728 measured pairs or 3,456 host timings excluding setup and warmup. The host timer covers SDK preparation, transport, the Worker chain and local result verification. Every paired call returned a complete, matching set of schemas. The results do not cover shared pools, launch storms, other deployments or live product connections.

The table uses **microseconds**. A win is a strictly shorter version 4 time out of 144 pairs. Positive groups are workspace-by-process medians above zero out of 24. Savings are the nearest-rank median of paired version 3 minus version 4 times. The two latency columns give p50 / p95 / p99 / maximum for each method separately. Averages across these conditions would assume an arbitrary user mix.

| Credential | Metadata and size | Wins | Positive groups | Saved | Version 3 | Version 4 |
| --- | --- | ---: | ---: | ---: | --- | --- |
| Personal key | cold 7 | 136 | 24 | 44956 | 107294 / 217806 / 508629 / 622663 | 59377 / 120460 / 476465 / 487222 |
| Personal key | cold 12 | 141 | 24 | 45570 | 114021 / 204621 / 520127 / 563728 | 65296 / 109807 / 125585 / 126600 |
| Personal key | reuse 7 | 141 | 24 | 29902 | 67880 / 135220 / 224459 / 343591 | 37948 / 69043 / 122134 / 134036 |
| Personal key | reuse 12 | 139 | 24 | 33101 | 74783 / 133319 / 201967 / 310832 | 35576 / 68639 / 129350 / 342891 |
| OAuth | cold 7 | 137 | 24 | 34607 | 90027 / 151970 / 210516 / 252008 | 52073 / 108162 / 225078 / 358056 |
| OAuth | cold 12 | 136 | 24 | 35536 | 88474 / 158065 / 208396 / 494041 | 54675 / 96889 / 144908 / 150342 |
| OAuth | reuse 7 | 138 | 24 | 22532 | 49999 / 106892 / 195439 / 348656 | 26575 / 62848 / 116566 / 194828 |
| OAuth | reuse 12 | 139 | 24 | 24093 | 54442 / 100455 / 226340 / 392025 | 28351 / 59069 / 86970 / 209142 |
| Agent | cold 7 | 133 | 24 | 26804 | 69488 / 123914 / 200840 / 272829 | 41531 / 81137 / 244366 / 313072 |
| Agent | cold 12 | 136 | 24 | 26541 | 74919 / 152291 / 350031 / 404840 | 44880 / 80736 / 123883 / 303252 |
| Agent | reuse 7 | 139 | 24 | 15642 | 35758 / 68273 / 123533 / 127974 | 19806 / 39559 / 59274 / 64159 |
| Agent | reuse 12 | 137 | 24 | 16582 | 37922 / 67547 / 135022 / 361084 | 19688 / 38255 / 65098 / 100914 |

The plan method won 1,652 of 1,728 pairs, including 819 of 864 when run first and 833 of 864 when run second. All 288 workspace-by-process medians were positive. Product order and issuer load still matter. The plan method had higher pooled p99 for the seven-read cold OAuth and agent workloads and a higher maximum for those two and the twelve-read personal key with reuse.

The private `/pro` replay independently reconstructed the order, elapsed values, percentiles and paired differences. Grouping by credential, task, process and first method gives 72 comparisons of 24 timings per method. Version 4 was faster for all 72 medians, 70 p95s and 62 maxima. The p95 reversals were both cold seven-read tasks with version 3 first. The agent case rose from 123,914 to 165,209 µs in process one. The personal key case rose from 156,384 to 476,465 µs in process three. With 24 observations the p95 is the second largest. This is a signal to remeasure, with no causal attribution.

On this finite grid the worst p95 gap above the better method was 261,885 µs for version 3 and 320,081 µs for version 4. At the maximum it was 474,215 and 206,086 µs respectively. A rule requiring the same winner everywhere returned version 4 for review on medians and held on p95 and maximum. Removing each point at each of the three levels led to 216 holds for missing evidence. The twelve reported conditions are repeated local samples. They cannot establish a population tail bound or a deployment default.

Run `pnpm mcp:bench:ticket-plans:report` to revalidate the saved observations and `pnpm mcp:bench:ticket-plans` for one new build and run. Preserve three distinct complete logs. `node apps/mcp/bench/ticket-plans.mjs first.log second.log third.log` reduces them to timings without copying bearer values, organization IDs, results or build output. The [import tests](../../integrations/mcp/test/references.test.mjs) reject missing measurements, partial suites, unexpected fields, duplicates and order changes.

These three runs followed an exploratory run with concurrent local disk activity. That exploratory run was excluded before starting the three-run series. An earlier prototype and a trial with a failed companion test were also excluded. All three reported runs and their companion tests passed in succession. Use a separate release gate with deployment-specific limits, client mix, cold starts and concurrent traffic. See [the measurement decisions](../adr/0227-mcp-ticket-evidence.md).

## Ticket display

- `node apps/mcp/view/build.mjs` reproduced the 20,033-byte resource, including the hashes of the fixed script, style and page. The compiler rejects imports or extra build inputs outside the reviewed source list. The two MCPJam surfaces changed only at the expected resource URI. [Display decisions](../adr/0228-mcp-ticket-view.md) cover the limits of this projection.
- `pnpm --filter @admetos/mcp exec vitest run test/view-tickets.test.ts` compared the [display decision](../../apps/mcp/src/view-tickets.ts) with both public ticket parsers. Across 9,592 cases, 458 version 3 and 201 version 4 results had a valid decision and 8,933 were discarded. The matrix varies width, number of schemas, every subset of the visible per-tool debits, grouped requirements, shared availability and agreement with `fits`. The browser checks the row shapes separately.
- `MCP_BROWSER_TEST=1 pnpm --filter @admetos/e2e exec vitest run test/mcp-app.test.ts` passed all four cases in the [local host fixture](../../e2e/test/mcp-app.test.ts). The sandbox received a schema from a real discovery response and derived synthetic selections from that shape. Filtering a twelve-read check to three rows kept the original decision. Tests covered missing schemas, shared shortage, ordered debits, partial and unavailable groups, unmetered credentials, repeated guards, extra fields, a credential-shaped name, stale content and both themes. No hidden schema values, balances or guard strings were projected. No new outgoing messages, links, service workers or network requests resulted. This does not verify a hosted iframe.

## Simultaneous ticket checks

The [overlap rule](../adr/0229-mcp-concurrent-inspections.md) can limit redundant signing while each caller gets fresh authority. This test counts successful listing grants from Accounts audit events by target. A grant counts even if it was never sent to a product. The inspection neither issues a tool call grant nor spends a read ticket.

Repeat the [controlled barrier](../../e2e/test/mcp-ticket-groups.test.ts) with `MCP_EVIDENCE=1 pnpm --filter @admetos/e2e exec vitest run test/mcp-ticket-groups.test.ts --silent=false -t 'overlapping version|rechecks all eight'`. The baseline for both versions had eight distinct issuer nonces and eight combined requests before a single reply was released. Only two product listings ran in each test. A separate controlled overlap held an older positive reply, spent one ticket from a different process, observed the negative decision on the same connection before releasing the old reply and rechecked the negative decision afterwards. With the marker, one early resolution and seven ordinary checks crossed the barrier. All eight issuer checks still had different nonces. Repeat with `pnpm mcp:verify:bursts` to include the order and recovery tests.

For the [single-product model](../../apps/mcp/test/inspection-order.test.ts), the test and an independent factorial count agree across 82,418,328,817 labeled histories of one through eight callers. The rule uses fewer signed listings in 71,414,874,056 histories, more in zero. For eight callers, 26,011,238,400 histories use one grant and 55,718,409,600 use two. These are counts of legal orders under the stated assumptions, including uninterrupted listing reuse. They say nothing about how often an order will occur.

### Local Worker observations

The [compiled workload](../../e2e/test/mcp-burst-load.test.ts) uses two replicas with grouped private reads, credential metadata reuse and distinct caches. One uses ordinary grouped listing exchanges (`MCP_BATCH_DISCOVERY=on`). The other may sign cold listings during the directory check (`private-reads`). In each of three processes per revision, 12 fresh workspaces alternate six-name and twelve-name selections over Candor and Drive. Personal keys, proof-bound OAuth and governed agents each make eight simultaneous inspections on both replicas, alternating replica order. Each burst has a subsequent untimed warm control. The suite checks ordered guards, schemas and ticket decisions and verifies that the warm control signs no further listings. The six runs contain 3,456 measured requests and 432 warm checks.

Ordinary discovery signed exactly two grants per pair of products in all 216 observed control bursts. Early signing issued 132, 132 and 140 grants before scheduling, then 96, 92 and 98 with scheduling. With the same floor of 216 per revision, the excess fell from 188 to 70 (62.8%). The largest burst fell from 16 signatures to 4. Repetition became more common, rising from 20 to 35 of 108 bursts. The builds ran in sequence on one local machine. Treat the totals as observations, with no random assignment across builds.

Each row covers 18 paired bursts per revision. The first two numeric pairs compare the earlier and scheduled builds on the early path. Repeats count bursts above two grants. All timings, wins and deltas are within the scheduled build. A win means the slowest individual duration in the early burst beat its paired ordinary maximum. A positive delta is time saved. Durations in µs cover one SDK call each. Use nearest ranks, including the lower middle observation for medians. The eight durations in a burst are correlated.

| Identity | Names | Grants before | Grants now | Repeats before | Repeats now | Wins / 18 | Median delta µs | Ordinary p50 / p95 µs | Early p50 / p95 µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Personal key | 6 | 88 | 44 | 5 | 4 | 12 | 24309 | 315808 / 835105 | 301780 / 560605 |
| Personal key | 12 | 62 | 48 | 3 | 6 | 13 | 45569 | 326694 / 542627 | 281554 / 429162 |
| OAuth | 6 | 40 | 46 | 1 | 5 | 9 | -21457 | 229434 / 395324 | 247769 / 727568 |
| OAuth | 12 | 70 | 50 | 3 | 7 | 12 | 20735 | 268845 / 486522 | 275812 / 711161 |
| Agent | 6 | 76 | 48 | 4 | 6 | 13 | 31853 | 176076 / 450006 | 164048 / 784774 |
| Agent | 12 | 68 | 50 | 4 | 7 | 13 | 32342 | 200682 / 368542 | 182363 / 378348 |

The scheduled early path won 72 of 108 pairs by this measure with a median saving of 24,628 µs. Its pooled individual p95 was 601,570 µs against 544,813 µs for ordinary discovery. For six-name OAuth inspections even the paired median favored ordinary discovery. An independent replay grouped pairs by run, identity, size and first replica, giving 36 cells of three bursts per revision. Ordinary discovery tied or used fewer signatures in every cell. Neither path minimized the median, p95 or maximum in every cell on either build. Withholding any one of the 36 cells prevented selection for all eight comparisons. Do not infer an end-to-end service objective or a fleet-wide latency gain from these measurements.

Review [the raw counts and timings](mcp-burst-trials.json) with `pnpm mcp:bench:bursts:report`. To regenerate, run `pnpm mcp:bench:bursts` three times on `ed84ea7137da` and three times on `1c0ce5aa0c16` with scheduling. See [source checkpoints](#source-checkpoints) before replaying either revision. Keep the same Node version, local configuration and resources. Save complete logs, including the companion test. Run `node apps/mcp/bench/bursts.mjs before1 before2 before3 after1 after2 after3` with those paths in order. The [importer](../../apps/mcp/bench/bursts.mjs) checks both formats, success footers, trial ordering, counts, bounds and duplicate timing traces. A log alone cannot prove the binary or machine used.

## Local skill selections

Run `MCP_EVIDENCE=1 node integrations/mcp/test/skill-selection.test.mjs` and `node --test integrations/mcp/test/references.test.mjs` from `platform`. The [selection tests](../../integrations/mcp/test/skill-selection.test.mjs) check all 20 source files. The [guide references](../../integrations/mcp/test/references.test.mjs) compare installed bytes and hashes with the gateway's shared, product, governed and guarded personal resources and check the published counts.

- Five fixed choices and two choices for each of the 255 nonempty product subsets, each in shared and exact mode, give 1,030 selection IDs. The fifth fixed choice is the [guarded personal skill](#guarded-ticket-tools). The release reproduced all of them from the file bytes. An independent implementation rebuilt the ordered ID digest and the distribution by selection size using binomial coefficients. This checks [the format](../adr/0230-mcp-skill-installation.md) for the present release.
- Only the intact exact installation passed all 32 combinations of a stale selection ID, an unexpected top-level entry, an extra file in a skill folder, an edited file and a missing second skill. Removing any one of those five observations makes at least two cases with different required outcomes indistinguishable.
- Separate checks covered order-independent product selection, stale approval before a write, no replacement of changes, missing files, oversized inputs and, on Linux, group writes, additional file links and linked parents. A Windows ACL audit, changes by a concurrent writer, host search paths and independent distribution of the approval are outside this test.

## Guarded ticket tools

Run `pnpm mcp:verify:ticket-menu`, then `pnpm mcp:workerd:ticket-menu` in a disposable environment. See [the controlled rollout](../runbooks/mcp.md#guarded-menu-rollout). Both use synthetic data.

The [in-process grid](../../e2e/test/mcp-ticket-menu.test.ts) covers seven credentials, two deployment settings, both addresses, legacy and stateless calls, and two group policies. All 112 cells matched. The 24 affected cases use a metered key, a key with per-tool tickets or one-time OAuth. The remaining credentials are an unmetered fixed key, ordinary key, agent run and ordinary agent. The serialized core arrays without UI metadata changed as follows.

| Group policy | Standard personal menu | Guarded personal menu | Agent menu in both modes |
| --- | ---: | ---: | ---: |
| Separate | 15,375 B | 5,098 B | 5,195 B |
| Private group issuance | 16,013 B | 5,736 B | 5,833 B |

A finite reconstruction used 64 distinct input patterns after representing each credential by the three observations of metered key, one-time consent and governed run. The minimal tested set needed to decide whether a single read guard was required comprised the deployment choice and first two credential observations. Predicting a four-tool menu also required the governed-run observation. Address, protocol and group setting were unnecessary for these two decisions. This finding applies only to this grid.

In separate tests, three personal credentials each exercised 27 refused wrapper requests and two direct names per address. No policy or product request was seen for the 174 attempted calls. Each credential also failed an approval lookup and a mismatched read guard. All three then completed two permitted reads in a group. Tests covered a standalone confirmed read per credential, guidance and schema consistency, and concurrent mixed menus on one gateway including an input-flexible key and the isolated search view.

The [compiled comparison](../../e2e/test/mcp-menu-workers.test.ts) uses two replicas that differ only by the menu setting. The table gives full uncompressed JSON response bytes, tool counts and signed listing grants for one `tools/list` per address, with the core request first. These values exclude transport headers. The OAuth proof signer was used only at its original address.

| Credential and request | Standard bytes | Guarded bytes | Tools before / after | Listing grants before / after |
| --- | ---: | ---: | ---: | ---: |
| Key, core | 16,216 | 5,939 | 12 / 4 | 0 / 0 |
| Key, expanded | 24,358 | 5,939 | 24 / 4 | 2 / 0 |
| Proof-bound OAuth, core | 16,216 | 5,939 | 12 / 4 | 0 / 0 |
| Agent, core | 6,036 | 6,036 | 4 / 4 | 0 / 0 |
| Agent, expanded | 14,178 | 14,178 | 16 / 16 | 2 / 2 |

Each credential then completed one approved seven-read task on the second replica using one version 4 check and three group calls. Accounts recorded seven call grants per credential and policy saw 21 requests in total. Both builds of the menu used a 203-byte envelope. Twelve direct names added 8,142 bytes in this fixture. A later product search still needs live authorization. These measurements establish menu sizes and work on this fixture, with no inference about model tokenization or latency.

## Personal ticket clients

From `platform` run `pnpm mcp:verify:ticket-clients` for the [generated packages, adapter and bridge](../../integrations/mcp/test/ticketed.test.mjs) and [official SDK fixture](../../e2e/test/mcp-ticket-host.test.ts). With the configured browser also run `MCP_BROWSER_TEST=1 pnpm mcp:clients:test`. Use a synthetic workspace. No provider token, workspace data or network sign-in is required.

- The seven plugin directories and the HTTP directory carry one identical 3,271-byte `admetos-ticket-reads` file. The kit's independent approval record matches its URI, byte count and digest. All seven archives and the kit matched independent rebuilds. All eight failed verification with the standard profile. The verifier never takes its expected role from the archive.
- Across 4,096 subsets of the twelve core names the xAI adapter accepted exactly the 15 nonempty subsets of the four ticket names. Search and describe are the default. Additional negative cases cover repeated, unknown and malformed names.
- In a controlled stdio fixture, 256 subsets of eight changes exercised duplicate names, an extra tool, missing single or group guards, an extra describe input, missing budget support, a changed read-only hint and pagination. Only the unchanged menu passed. Each individual change had an otherwise matching case. Eight incompatible relists closed the adapter. The four combinations of optional flags exercised 24 attempted calls. Fifteen were forwarded. A wide ticket check without a whole-group debit option was rejected.
- The local bridge stopped 37 unsupported requests and two tool notifications before forwarding. A single valid read passed after two list checks. Fifteen inconsistent metadata replies and eleven transport or envelope errors closed further forwarding. Five more tests covered interrupted, miscorrelated, sensitive, refused and rate-limited tool replies. None triggered an automatic retry.
- Two official MCP clients spawned separate processes from the generated template. Both used controlled loopback transport to the real gateway and Accounts handlers. The first initialized and read the resource. The second negotiated `2026-07-28`, discovered and verified the skill against the kit. Each client stopped four unguarded or unsupported requests locally, checked the same two approved names and obtained two records with one grouped debit request. Four grants were spent in all. A fresh list request with the exhausted credential returned HTTP 401.
- In the [offline builder](../../integrations/mcp/test/console.test.mjs) each of four browser configurations downloaded eight ZIPs. All 32 matched the separate Python packer byte for byte, including the full kit. Tests cleared approved and in-flight private file selections on a switch. Restoring a different profile during a comparison could not retain a success indicator. The same archive then failed under the ordinary profile.

The [client validation matrix](#client-evidence) applies to these dedicated profiles too. Local tests used Claude Code strict validation for both terminal directories, the Cursor template checker for both editor layouts, Gemini CLI validation and offline schema and extension checks for the portable and ChatGPT profiles. Grok execution, remote sign-in, marketplace review, host policy enforcement and real data handling remain deployment checks. See [D1610–D1629](../adr/0232-mcp-ticket-clients.md).

## Desktop ticket authorization

Run `pnpm mcp:verify:ticket-desktop`. The [standalone checks](../../integrations/mcp/test/stdio.test.mjs) use generated executables, owner-only temporary files, local protocol probes and injected network counters. The [name matrix](../../integrations/mcp/test/ticketed.test.mjs) uses the shared local filter with a synthetic guarded menu. The [OAuth fixture](../../e2e/test/mcp-oauth-client.test.ts) uses the real issuer logic, callback listener, gateway, policy adapter and a local Drive fixture.

| Check | Observed result |
| --- | --- |
| Profile pin and schema | Of 64 combinations of edits to six fields, only the unchanged profile started under its reviewed pin. None of the offline checks opened a browser or contacted the issuer. A fresh pin could not authorize a malformed role, read list or scope union. |
| Signed lineage | Six verified sign-ins crossed ordinary, reusable selected and one-time grants with and without refresh. Only the two one-time grants reached a protected method. All three refreshable cases made one revocation request each. A separate refusal to revoke was surfaced. |
| Desktop | Three builds or enrollment modes used one public registration each. The standard, ticketed and locally selected cases completed nine local callbacks. Each isolated run checked three distinct states and three distinct proof keys. Each used both official TypeScript clients and a denied sign-in. |
| Local restriction | Accounts approved two names. The local file permitted one. The desktop blocked a broad lookup, off-list exact check, description, single and group locally. One in-list check and one read reached the gateway. The scope-only ticket client also completed one read. |
| Skill | The modern client verified the served Markdown bytes against the release included in the executable distribution. The ordinary client continued to list its seven shared skills. |

For the finite name matrix choose any nonempty subset of eight names as the local list. Each of 255 choices faced every nonempty request subset in exact lookup, each single name in describe and read, and every two- and three-member subset as a group. This gives `255 × (255 + 8 + 8 + 28 + 56) = 90,525` decisions.

A contained search has three states per name, absent, approved only or approved and requested. Exclude the empty request to get `3⁸ − 2⁸ = 6,305` forwarded searches. Each single-name method gives `8 × 2⁷ = 1,024` forwards. Groups give `28 × 2⁶ + 56 × 2⁵ = 3,584`. All 11,937 expected requests were admitted and the other 78,588 were stopped. The test checks each cell before recording the aggregate. This covers containment in that domain. Server authorization, payload safety and production behavior need separate verification.

A controlled transport delivered browser redirects to loopback and used test-only applications. Neither vendor desktop software nor external accounts were connected. See [D1630–D1649](../adr/0233-mcp-ticket-desktop.md).

## Application calls by role

29 December 2026. The [invocation test](../../e2e/test/mcp-invocations.test.ts) compared the [manifest inventory](../specs/mcp-products.md) with the signed local routes and actual product handlers. The release gate includes this test. To run it separately from `platform`, use `pnpm mcp:verify:invocations`. The four `MCP_INVOCATIONS` records contain only public operation names, provider slugs, actor classes and counts. Keep raw Vitest logs private. Local application diagnostics can include synthetic fixture identifiers.

| Role | Tool pairs | Blocked before policy | Denied at policy | Reviewed changes | Credential opt-in | Allowed read results | Untrusted labels | Decisions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Owner | 125 | 4 | 121 | 67 | 0 | 54 | 45 | 175 |
| Administrator | 125 | 4 | 121 | 67 | 0 | 54 | 45 | 175 |
| Member | 125 | 15 | 110 | 59 | 0 | 51 | 44 | 161 |
| Agent | 125 | 12 | 113 | 61 | 1 | 51 | 44 | 164 |
| **Total** | **500** | **35** | **465** | **254** | **1** | **210** | **178** | **675** |

Each role used its own local workspace. People received identical scopes. The agent came from a local Govern registration. The first two outcome columns partition the 500 pairs. The 465 policy refusals include 210 read cases, 254 guarded changes and the single agent credential case. All 210 permitted read cases were then repeated with an allow decision. Each had one product call and one allowing receipt, reaching all 55 distinct product reads. The repeated reads account for the difference between the 465 denials and 675 total decisions. Trace and receipt uniqueness was checked within each run.

The fixture checks actual record identifiers where applicable, including an evidence item, review, payment, file, bulk plan, discussion and completed task. The Connections product used 14 direct and 16 other provider reads per role against [test adapters](../../e2e/test/mcp-connected-fixture.ts). Those 120 local provider calls say nothing about a hosted account or an upstream provider's availability.

The wrong guard failed for every eligible read. Every non-read failed through the read wrapper. A changed operation key failed before the matching reviewed change reached policy. The default host could not request a payment credential. Explicit acceptance still led to a policy denial. A separate service boundary permitted only the exact next read. No tested mutation or credential request reached a product handler. These observations do not cover approved changes, provider effects, delivery latency or actual customer data.

The coverage check uses real Accounts registration, selected service bindings, private grant exchange, signed MCP and product HTTP handlers. It uses a local policy floor with explicit denials, a larger fixture allowance and a controlled Connections clock. For revocation, service policy, storage, real Worker code and performance see the [release procedure](mcp.md) and [operator runbook](../runbooks/mcp.md).

An independent `/pro` replay reconstructed each emitted record from the inventory and enumerated all 16 subsets of roles. The five distinct eligibility patterns require three observations to distinguish in this revision. They are member, agent and either administrator or owner. This result describes the declared patterns only. The release gate exercises all four roles because runtime behavior can differ even for two identical declarations.

When adding an application, wire its local service into [the workspace fixture](../../e2e/test/mcp-products-world.ts), add real local examples to [the input builder](../../e2e/test/mcp-invocation-inputs.ts), assert the authorized projection and independently check the negative paths. A missing application, required example or product assertion must fail the test. Review [the decisions](../adr/0234-mcp-application-invocations.md) before extending this fixture to a new credential or provider class.

## Directory transfer

29 December 2026. [Protocol](../specs/mcp-gateway.md#private-directory-transfer) · [ADR 0235](../adr/0235-mcp-private-directory.md) · [Rollout](../runbooks/mcp.md#private-directory-rollout)

### Reference size and authorization

Run `pnpm mcp:verify:directory` for the [codec](../../packages/sdk/test/mcp-directory-wire.test.ts), [issuer client](../../apps/mcp/test/directory-compact.test.ts) and [signed issuer requests](../../e2e/test/mcp-directory-transport.test.ts). The three suites passed nine tests with Node 24.22.3. Edge cases include a 24-product frame with 500 declarations each, one response at exactly 3 MiB and one byte over, multibyte text split across chunks, malformed references, repeated JSON keys, changed scope and workspace, unexpected fields, selection and budget confusion and mixed-version recovery. No failed frame triggers another attempt.

Let `n` be the number of names. For a repeated literal `D` with direct index `i` the reference saving is `bytes(JSON(D)) - digits(i)`. The total difference from ordinary JSON is `5n - 4` plus the sum of these savings over all repeated rows. Even a minimal nonempty effect declaration is larger than the three digits needed for any local index. The first occurrence must be literal and is the earliest possible legal index. Replacing any later literal by a link to the first can only reduce its cost. Retargeting a link to the earliest index cannot increase the width. The result is minimal in this fixed representation for these exact declaration bytes. This argument says nothing about other compression methods, CPU time or latency.

The SDK reconstructed all 1,024 assignments of two policies to ten names. A separate finite calculation enumerated the possible literal sets and counted every choice of earlier same-policy literal. For the 4,412,798 legal encodings it recovered the same digest of minimum sizes and first indices. A second calculation derived the transport decision for each signed response from the ordinary declaration lengths, positions and multiplicities. For 192 synthetic combinations of product widths, repetitions, first positions and declaration lengths, 165 met the saving rule. These are local encoding checks. They establish no network percentile.

All 20 pairs of actual Accounts service requests returned identical decoded data and took one issuer lookup per side. Single-product listing bindings matched. No policy decision or product dispatch occurred. An ordinary public caller asking for the private MIME type still received JSON. The [role exercise](#application-calls-by-role) also produced matching reports across both encodings. Use `MCP_COMPARE_DIRECTORY=json pnpm mcp:verify:invocations` and repeat with `compact`.

| Private reply | Ordinary body, bytes | Negotiated body, bytes |
| --- | ---: | ---: |
| Agent, seven products | 23,842 | 14,879 |
| Connections, 66 declarations, 14 shapes | 12,812 | 6,030 |
| Drive | 4,910 | 4,052 |
| Research | 1,573 | 1,090 |
| Restricted personal key | 1,116 | 616 |
| Two-name agent budget | 832 | 832 |
| Six-product selection | 22,463 | 13,987 |
| Seven-product ticket plan | 24,080 | 15,117 |
| All 20 replies, one of each scenario | 224,034 | 138,630 |

Fourteen responses used the compact format. Six used JSON. The body total fell by 85,404 bytes (38.1%). Counting just the additional Accept (1,007 bytes) and Content-Type (406 bytes) values leaves 83,991 bytes saved. This excludes Vary, HTTP framing, header compression, other transport costs and CPU. Scenario weights do not model a production traffic mix.

### Directory latency

Use `pnpm mcp:bench:directory-wire` on an idle host for the [paired Worker test](../../e2e/test/mcp-directory-load.test.ts). The separate `mcp:bench:directory` command measures SQL indexes. Three independent process runs used Wrangler dry runs and local workerd on Linux x64. The two gateway isolates shared one issuer, audit log, quotas, service bindings and synthetic provider schema. Both used credential-scoped reuse and ordinary batched discovery. Only the replica requested a compact directory. Each process also ran the ordinary compiled gateway test. No hosted endpoint, network transfer or production workload is represented.

Within each of 16 new workspaces per run the first search on each gateway had a fresh credential. An untimed pair per task preceded 14 paired rounds. The test rotates task order and alternates which encoding goes first. Each search, exact description or selected three-read check used one host request. Replies matched. The first search opened all seven products. Repeated descriptions and selections opened the provider listing again, while the broad search could reuse its approved metadata. The test removed the provider link, confirmed unavailability on both replicas and checked the two unaffected reads. Each process counted 1,504 requests, including warmups and withdrawal checks. It audited 1,216 listing grants, zero product `tools/call` requests and zero policy requests.

Use `node apps/mcp/bench/directory-wire.mjs run1.log run2.log run3.log` for three local logs. Replay the [stored trials](mcp-directory-trials.json) with `pnpm mcp:bench:directory-wire:report`. The [reader](../../apps/mcp/bench/directory-wire.mjs) checks schedule, unit bounds, successful companion tests and process uniqueness. Timings below are milliseconds. Saved time is the lower median of paired JSON minus compact durations. The two latency columns give nearest-rank p50 and p95. A cluster is one workspace within one process. The first request includes other cold costs, especially in the first workspace.

| Operation | Pairs | JSON | Compact | Saved | Faster with compact | Positive median clusters |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| First search | 48 | 169.203 / 623.646 | 187.683 / 377.425 | -0.016 | 24 | 24 / 48 |
| Repeated search | 672 | 28.501 / 66.029 | 29.800 / 63.670 | -1.070 | 297 | 11 / 48 |
| Describe Connections | 672 | 51.282 / 110.330 | 51.741 / 116.179 | -0.581 | 318 | 14 / 48 |
| Check three reads | 672 | 57.018 / 118.714 | 58.104 / 117.847 | -0.717 | 323 | 16 / 48 |

Of 24 operation × process × order cells, compact had the lower p50 in seven, p95 in 14 and maximum in 11. Independent rank checks in the private /pro replay also removed each process in turn. Neither encoding dominated all cells. The first search was faster with compact in 22 of 24 pairs when it ran second and in two of 24 when it ran first. That order effect limits what can be inferred from cold comparisons. Repeated search and describe had negative median savings in each process. The selected checks changed sign on the third run.

Keep JSON as the default. Consider compact transfer when bytes matter and measure the full route, including gateway and issuer CPU, under the intended regional placement and traffic mix. The size proof applies only within the specified frame. This run supports no general latency claim.

## Scoped metadata reuse

29 December 2026. [Protocol](../specs/mcp-gateway.md#product-scoped-metadata-reuse) · [ADR 0236](../adr/0236-mcp-scoped-metadata.md) · [Rollout](../runbooks/mcp.md#choose-products-for-metadata-reuse)

### Product visibility checks

`pnpm mcp:verify:metadata` exercises [composition](../../apps/mcp/test/metadata-policy.test.ts) and [real service listings](../../e2e/test/mcp-metadata.test.ts). The products use disposable data, signed service grants and local dispatch. The provider link and its schema are synthetic. No vendor is contacted.

The static test varied selection, active route, private service, absence of provider inputs and absence of product-required tickets. Of 32 combinations, one permitted sharing, 16 left the app outside the selection and 15 rejected composition. All five facts were needed to explain the three outcomes. Unknown settings, duplicate keys, oversized profiles, missing reviews and suspensions were tested separately.

An agent with seven visible products tried all 64 subsets of six eligible products, once under credential partitioning and once under exact JWT partitioning. Each case started with an empty gateway cache. Every search required current authority. For a subset of size `k`, the second search opened exactly `7 - k` listings. An independent reconstruction used only the observed product IDs. For each of the six products its own selection bit was the unique smallest input explaining reuse across the 128 cases. Connections always required a new listing. The partition test here holds the token fixed.

| Check | Current directory requests | Successful product listings |
| --- | ---: | ---: |
| First search, 128 cases | 128 | 896 |
| Same searches repeated | 128 | 512 |
| Withdrawal, restoration and concurrency | 13 | 19 |
| Permission edits with one JWT | 16 | 6 |

The first matrix attempt used one disposable principal. Connections correctly became unavailable on the 121st request under its [120 per minute limit](../../apps/connections/src/app.ts). The full run used four separate fixture tenants with 32 cases each. The limits stayed enabled. A separate regression injects one 429 and one 503 response in each partition mode while the static listings are warm. In all four cases the caller saw an incomplete result, one unavailable product, no stale provider hit and no retry. The following request made a fresh observation and recovered.

The link exercise removed and restored the agent's grant on the product without changing its JWT. Native menu, broad search and an exact two-name check all tracked the product state. Four simultaneous broad searches each opened a separate live listing. The permission exercise changed the [agent settings in Accounts](../specs/mcp-permissions.md) from one Drive read to a different read with the same scope, then both, then none. Each mode observed each change immediately, including removal. Neither exercise issued an action or a policy request.

### Matched Worker trials

The [paired test](../../e2e/test/mcp-metadata-load.test.ts) runs with `pnpm mcp:bench:reuse`. In each of three independent local workerd processes, two compiled gateway instances used the same issuer, product service bindings, JSON directory, audit log, batched discovery and synthetic link. The baseline disabled metadata reuse. The other instance retained eligible listings from Candor, Cards, Collab, Drive, Messaging and Research under a credential partition. Both required fresh Connections visibility on every observation. These are choices for the fixture only.

Each of eight disposable workspaces first ran one search per gateway. Eight rounds then measured native tools/list and broad search, alternating both their order and the order of the gateways. Two final pairs followed withdrawal of the product link, one search and one menu. Replies matched for every pair. All cold and post-withdrawal pairs checked grant counts and output, outside the timing sample. Every invocation took one host request. Every process checked 304 gateway requests, 112 listing grants on cold searches and 1,008 versus 144 on subsequent operations. The latter count includes the withdrawal checks. Approved reuse saved six of seven issuer grants per repeated operation. No action or policy calls occurred.

Generate the [stored input](mcp-reuse-trials.json) with `node apps/mcp/bench/metadata-reuse.mjs run1.log run2.log run3.log` and replay with `pnpm mcp:bench:reuse:report`. In this report `separate` is the disabled baseline and `combined` is the scoped setting. The [reader](../../apps/mcp/bench/metadata-reuse.mjs) requires three distinct observations of the prescribed schedule, units, per-process grant counts and passing companion tests. Timings below are milliseconds. Latency columns use nearest-rank p50 / p95. Saved time is the lower median of paired baseline minus scoped durations. Each cluster is one workspace in one process.

| Operation | Pairs | Disabled | Scoped | Saved | Faster with scoped | Positive median clusters |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Native menu | 192 | 144.075 / 264.520 | 64.052 / 117.774 | 70.335 | 188 | 24 / 24 |
| Search | 192 | 142.126 / 228.968 | 63.184 / 114.256 | 73.649 | 191 | 24 / 24 |

For the menu, p99 and maximum were 485.061 / 675.727 ms with reuse disabled and 216.619 / 218.269 ms with the scoped selection. For search they were 388.486 / 472.268 and 145.980 / 228.204 ms respectively. There are only two observations at or above each whole-sample p99 in 192 pairs. Inspect the process and order breakdowns before extrapolating.

All 48 workspace × task clusters had positive median savings. The scoped instance was faster on 188 occasions when it ran first and 191 when it ran second. The independent /pro replay recovered the same figures. Scoped reuse had lower p50, p95 and maximum in each of the 12 task × process × order cells. Removing one cell at a time withheld that conclusion in all 36 incomplete comparisons.

All results are local. This experiment measured real signed listing traffic under a specific synthetic mix with warm isolates and one live product. An infrequent caller, a smaller selection, a busy product, expiry or geographic separation will change the balance. The test does not establish that any real product is safe to retain. Keep the existing deployment choice until each product passes the [operator review](../runbooks/mcp.md#choose-products-for-metadata-reuse).

## Signed catalog capacity

29 December 2026. [Reproduce](../specs/mcp-ecosystem.md#rehearse-the-size-of-a-catalog) with the TypeScript SDK and local Accounts, gateway, provider fixture and signed product handlers. Eight integrated applications were installed, seven available to this agent. The base native menu contained 12 core and 49 product tools. The issuer admitted 113 base declarations before product checks. Every added tool here is a generated agent-only read. The two size mirrors exercise counts from separate owner inventories. They make no claim about running those owners' code.

| Added products | Extra reads | Dotted | Product listings / access checks | Issuer windows per search | Native pages / names | JSON bytes | Compact bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 500, 2 and ten × 25 | 752 | 241 | 16 / 768 | 1 | 9 / 813 | 923,308 | 201,122 |
| 24 × 65 | 1,560 | 72 | 24 / 1,560 | 2 | 17 / 1,621 | 2,183,044 | 424,124 |
| 64 × 4 | 256 | 64 | 64 / 256 | 3 | 4 / 317 | 202,906 | 112,365 |
| 20 × 500 | 10,000 | 2,500 | 100 / 10,320 | 6 | first 2 / 200 | 3,024,931 | 502,981 |
| 12 size mirrors | 619 | 111 | 14 / 625 | 1 | 7 / 680 | 595,402 | 144,790 |
| 12 alternate sizes | 659 | 111 | 14 / 665 | 1 | 8 / 720 | 637,624 | 152,311 |

- Listings and checks count cold work at the added services. Product page boundaries require lookahead, with authorization in waves of eight. A 500-tool product performs 516 checks across five requests. The repeated search used no new synthetic listings. Connections remained live.
- Both searches returned the exact match count, no unavailable products and identical ranked results. The repeat allowed three windows per host request. Each native page had at most 100 names. The dense sample contained the base menu and the first 139 additional tools. Exact preparation checked the first and last generated read and Drive. The last read returned a receipt and a labelled result, then failed after withdrawal without executing again.
- Bytes count only `/mcp/apps` response bodies for both searches, native pages and exact preparation. They exclude HTTP framing, product traffic and the subsequent action. Compact transfer used fewer bytes for cold search, repeat search and the native walk in all four standard shapes. [Timing results](#directory-latency) justify separate latency tests.
- Before the [declaration bound](../specs/mcp-gateway.md#private-catalog-window), the dense shape used two windows, with 8,613 declarations in the first. Six windows now divide it into 1,613, four × 2,000 and 500. A complete cold search rose from 1,226,806 to 1,227,346 JSON bytes and 199,787 to 200,343 compact bytes. The two native pages fell from 2,249,203 to 444,991 JSON bytes and 356,833 to 79,711 compact bytes.
- A separate dynamic program enumerating valid first cuts found 1, 2, 3 and 6 pages optimal for these ordered shapes, with 1, 18, 3 and 59 optimal partitions respectively. It matched longest-prefix packing on all 87,380 sequences of length one through eight with sizes drawn from 1, 49, 499 and 500. The byte ceiling was nonbinding in this comparison.
- An early run under concurrent local work reported six unavailable products. Isolated repeats completed. The cause of the first failure was unresolved. This is a functional and transfer exercise. It establishes no production latency, availability or sustained concurrency target.

## Catalog page processing

29 December 2026, Node 24.22.3. Each process used real local Accounts SQL, installed products and a person with `context:read`. The test alternated whole-block and staged projection, discarding four warmup pairs per case and retaining 20 pairs per case in each of three fresh processes. Each comparison required identical response bytes after JSON serialization and equal final cursors. That comparison was outside the timed section. The first three cases used valid metadata with a trailing space so neither treatment could reuse compiled declarations. The small case allowed reuse. The editor case models its 12-product, 1,000-tool limits with the same permission projection as discovery. The test times a first directory page only.

| Products × tools | Opened, whole / staged | Staged faster | Whole p50 / p95 ms | Staged p50 / p95 ms | Median paired saving ms |
| --- | --- | --- | --- | --- | ---: |
| 20 × 500 | 20 / 5 | 59 of 60 | 103.914 / 220.433 | 28.168 / 55.959 | 72.758 |
| 13 × 500, editor limits | 13 / 3 | 59 of 60 | 65.389 / 91.524 | 16.720 / 30.931 | 46.343 |
| 20 × 500, every fourth visible | 20 / 17 | 37 of 60 | 94.554 / 162.527 | 87.127 / 151.904 | 8.125 |
| 24 × 32 | 24 / 24 | 26 of 60 | 1.883 / 5.122 | 2.126 / 5.241 | −0.211 |

The sparse case used eight projection batches and its maximum rose from 173.206 to 195.635 ms. With process and order kept separate, the staged p50 won 20 of 24 cells and its p95 won 17. Ten samples per cell make the nearest-rank p95 in those cells equal to the maximum. The pooled table uses all 60 measurements per treatment and shape. Timing variation remains meaningful, particularly on small pages. These observations support [limiting excess work](../adr/0238-mcp-page-work.md) without claiming a general latency bound.

The separate correctness check walks all 128 subsets of seven products with irregular sizes and reduced per-product visibility. It checks both candidate and SQL continuation paths, comparing three processing schedules against a direct page oracle for 768 complete walks.

```sh
pnpm mcp:bench:pages:report
for i in 1 2 3
do
  pnpm mcp:bench:pages > "pages-$i.log" || exit 1
done
pnpm --silent mcp:bench:pages:report pages-1.log pages-2.log pages-3.log > local-pages.json
```

The no-argument command reports [the recorded observations](mcp-page-trials.json), in integer microseconds. The collector requires all four rows in order, successful test totals, three distinct runs, exact work counters and complete alternating pairs. Rerun on the target storage and workload before choosing performance budgets.

## Host inventory

29 December 2026. Use `pnpm mcp:verify:host-inventory` for the signed role, cursor, permission, revocation and proof-bound ticket cases. The local role fixture enables every Connections toolkit with synthetic accounts. Its 125 declared product tools are tested against all roles with comparable people scopes. The effect columns are independent requests. The last column gives host response bytes for one unfiltered request and for the sum of the four effect projections.

| Caller | All | Read | Write | Destructive | External | All / four (B) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Member | 110 | 51 | 33 | 10 | 16 | 4,097 / 5,601 |
| Administrator | 121 | 54 | 37 | 10 | 20 | 4,424 / 5,940 |
| Owner | 121 | 54 | 37 | 10 | 20 | 4,424 / 5,940 |
| Agent | 113 | 51 | 37 | 10 | 15 | 4,157 / 5,704 |

A separate replay joined each expectation to the [reviewed inventory](../../integrations/mcp/inventory.json), checking 2,500 membership decisions. Across all 31 nonempty subsets of the five requests for each role, the one unfiltered response had minimum body size for complete coverage of that role. A narrower task should select only its required effect.

- Warm the ordinary native menu and verify that only the live provider reopens on repeat. The inventory then opens all seven eligible services independently, including in three simultaneous walks. Withdrawing and restoring a link updates the result. A provider 429 or 503 withholds the entire result. The next independent walk can recover.
- Reject unexpected controls and requests to combine inventory with actions before consulting the directory. Reject a cursor used by a different subject or with a changed effect. In the 25-product extension fixture, disabling the agent after page one removed the eight results on its continuation, with no new product traffic.
- Preserve the single selected read and unspent ticket for both an agent and a guarded person with proof-bound OAuth, including a rotation. Deny non-read requests for those profiles. Confirm a closed OAuth session makes no new requests.
- The SDK and contracts tests include filtered, sparse and malformed replies, empty continuations, cancellation, inconsistent summaries, repeated positions, actual transferred whitespace and the 12,000-item worst spelling case. The client withholds partial observations. These tests exercise local adapters and credentials.

Use `pnpm mcp:verify:capacity` for `MCP_HOST_INVENTORY` alongside the [signed shapes](#signed-catalog-capacity). Here a single synthetic provider is active. All 49 eligible base tools plus every generated name, including all dots, must match on both issuer encodings. The host receives the same size in each pair. Counts in the two middle columns are for the added products. The body sizes include the base products.

| Shape | Product tools | Host windows | Added listings | Added ACL checks | Host response bytes | Issuer JSON / compact bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Skew | 801 | 1 | 16 | 768 | 19,263 | 115,783 / 31,280 |
| Page | 1,609 | 2 | 24 | 1,560 | 38,621 | 214,570 / 48,819 |
| Sparse | 305 | 3 | 64 | 256 | 9,811 | 63,865 / 35,006 |
| Dense | 10,049 | 6 | 100 | 10,320 | 235,057 | 1,227,346 / 200,343 |

The dense inventory visited the entire visible tool set. The native menu sample in the earlier test stopped at two pages. Host bytes include the stateless JSON-RPC envelopes. Issuer bytes cover the directory response bodies only. Neither count includes delegated tokens, downstream product listings or network framing. The sizes do not establish throughput or a hosted availability target. See [0239](../adr/0239-mcp-host-inventory.md) for the tradeoffs.

The compiled Worker test also compares full inventories from the two gateway replicas for the same access key. A separate proof-bound read inventory includes Drive and excludes every other effect. Run `pnpm mcp:workerd` for these checks.

## Inventory comparisons

29 December 2026. Run `pnpm mcp:verify:inventory-review` for the SDK state comparison and the packaged desktop process. Use `node --test integrations/mcp/test/stdio.test.mjs` for the separate file checks. [Desktop instructions](../../integrations/mcp/stdio/README.md#compare-visible-tools) cover profile and baseline review.

- Choose three canonical names including a dotted tool and a pair of product IDs where one is the prefix of another. Each name has five possible states, absence and the four declared effects. There are 125 snapshots and 15,625 ordered pairs. The implementation matched the direct state comparison on every pair. A separate replay enumerated the same space, including 125 unchanged pairs, 7,500 additions, 7,500 removals and 22,500 effect changes. Multiple names can differ in one pair.
- Each name contributes one of 25 transitions. Four are additions, four removals, twelve changes and five equalities. For each transition there are 625 assignments of the other two names. Both observations are necessary to classify each change. The ordered comparison consumes at least one row per step. It handles prefix-related product IDs without comparing the joined spelling as a single sort key.
- The packaged command registered a local public client, opened the browser callback via a test adapter, obtained proof-bound OAuth and listed six authorized Drive reads. A second sign-in matched all six. Disabling the registration removed six and returned comparison status 2. The two further sign-ins simulated a gateway outage and a lost acknowledgement after issuer revocation. Both withheld the report and created no output directory. All five callbacks and five revocations reached the local issuer. Drive received two listing requests and no execution.
- File tests rejected altered text, new fingerprints on malformed content, another subject, host, issuer, client, organization or filter, missing digests, duplicate flags, an occupied output path, loose permissions and a symlink. The ticket-only build rejected the command. See [0240](../adr/0240-mcp-inventory-review.md) for decisions and limitations.

## Python local grants

For [ADR 0243](../adr/0243-mcp-python-local-reads.md), the two clean builds of `admetos_mcp-0.9.0rc6-py3-none-any.whl` on 29 December produced `sha256:444063e841ff0a4cac896801634a6fa1e10ae1360fa7d9f700ea62fc615d967c`. Run the [wheel check](mcp.md#python-product-reads) with `MCP_EVIDENCE=1` for the ordered observations. The installed wheel passed all 34 Python cases and six cross-runtime cases on Python 3.11.18 with Node 22.24.0 and on Python 3.12.14 and 3.13.5 with Node 24.22.3. The verifier refused 13 altered copies.

The [ASGI role table](../../integrations/mcp/python/tests/test_local.py) uses every nonempty role subset and all nine signed and local role combinations for both listing and calling. Thirty of 63 pairs of requests revealed a name and returned a title. The product resolved 72 grants. The other 54 requests were already ineligible before local resolution. An independent finite analysis using `/pro` agreed with every decision, lookup count and effective role. Removing or delaying any one of the policy, signed role or local role made at least one allow and deny indistinguishable within that table.

A 32-request barrier test used the same credential and 32 distinct revisions. Each handler saw the revision authorized on its own request. The [file-backed test](../../integrations/mcp/python/tests/test_local_notes.py) separated the same actor and note names in two workspaces and withdrew then restored a record assignment between authorization and the final query. That request returned no title and the ticket remained spent.

The [cross-runtime fixture](../../e2e/test/mcp-python.test.ts) used 13 signed listings and four calls with fresh grants. Personal, agent and OAuth requests succeeded. A changed revision withheld the fourth result. All four tickets remained spent on reopening the store. These are synthetic product and user fixtures with production-path issuer, gateway and adapter code. They do not establish deployed product permissions or database failover.

## Python PostgreSQL tickets

The optional [PostgreSQL check](../../integrations/mcp/python/README.md#use-postgresql) runs the [Python pool](../../integrations/mcp/python/src/admetos_mcp/postgres.py) against the same temporary cluster as the [TypeScript SDK](../../packages/sdk/src/mcp-redemptions.ts). Use `pnpm mcp:check:python --postgres` with `MCP_EVIDENCE=1`. [ADR 0244](../adr/0244-mcp-postgres-python.md) describes the trust conditions.

On 29 December, PostgreSQL 18.7 recorded both clients waiting for the disposable table. For each of 32 new tickets, exactly one runtime observed a successful insertion. Python refused Node's 38 earlier claims and Node refused Python's 34 separate claims. The table held 104 rows. A connection inside an outer transaction inserted nothing. Both SDKs used identical claim and migration text. These are local observations with a non-owner role. A failover or clock error outside this setup needs a separate exercise.

The [pool test](../../integrations/mcp/python/tests/test_postgres.py) separately varied remaining lifetime at entry, connection acquisition and release over 0, 1, 65 and 66 seconds. Each stage can disagree with the others. Two transaction checks, a clean or failed release and six acknowledgement outcomes give `4³ × 2³ × 6 = 3,072` cases. There were 1,536 acquisitions, 384 statements and eight successful replies. A separate `/pro` reconstruction matched the complete ordered sequence. For each of the seven observations there exists a pair requiring different decisions when all other observations coincide. This finite result covers the chosen clock boundaries and driver outcomes.

Two clean rc7 builds produced `sha256:63094ec4695058c9079c0efe5bd0a046aadbdb275e37595de9ac934f63bae34f`. All 39 Python checks, six gateway checks and the database test passed together. In a separate run under competing load the existing SQLite fixture refused an independent claim. The PostgreSQL results provide no assurance about single-file contention.

## SQLite writer queue

The [rc8 change](../adr/0245-mcp-sqlite-claims.md) uses a local bounded queue with the same durable claim table. The two clean builds produced `sha256:90db88cfe912296317b4596d03e29ff1a8b5444ce2d427dd8c52111158f4fda6`. The same wheel passed 46 Python cases, six cross-runtime gateway cases and the mixed PostgreSQL check on Python 3.11.18 with Node 22.24.0, plus Python 3.12.14 and 3.13.5 with Node 24.22.3. Run the [Python release test](mcp.md#python-product-reads) and the [writer tests](../../integrations/mcp/python/tests/test_sqlite.py) against the installed wheel. The latter include a rollback on the 31st insert, lost acknowledgement, cancellation on either side of dispatch, expiry, an interrupted executor, separate files and independent event loops. In a 530-entry burst, the queue took 512 entries in 16 groups of 32. There were 129 distinct fingerprints among the admitted entries. Only the first eligible occurrence of each released a positive result. The remaining 18 excess entries never reached SQLite.

`MCP_EVIDENCE=1 bash specs/tla/run.sh McpWriter` passed the [guarded model](../../specs/tla/McpWriter.tla), six expected guard failures and four reachability checks. A separate bit-mask search using `/pro` reproduced 6,351 states and counted 22,266 transitions, including alternatives with the same successor. It also confirmed that a row count cannot identify an individual winner among four ticket outcomes.

### Paired measurements

From the platform directory, set `MCP_PYTHON` to an isolated interpreter with the approved wheel. Run `pnpm --silent mcp:bench:python > /tmp/new-sqlite-trials.json`. Use a fresh private destination. The [benchmark](../../integrations/mcp/python/bench_sqlite.py) compares the former independent connection pattern and the new implementation. Each observation measures wall time for all claims in a burst on a new synthetic primary. Setup and the final check against durable rows are outside the clock. It alternates the order of implementations, then reverses the order of widths on the next sweep.

[Recorded observations](mcp-sqlite-trials.json) on 29 December used Python 3.12.14 and SQLite 3.53.1. All times below are medians in milliseconds. The isolated single-request series and the single-request rounds interleaved with bursts are separate samples.

| Width | Pairs | Independent | Queued | Queued faster | Independent refusals | Queued refusals |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1, isolated | 100 | 7.09 | 7.89 | 43 | 0 | 0 |
| 1, interleaved | 8 | 4.38 | 7.65 | 4 | 0 | 0 |
| 8 | 8 | 121.66 | 7.04 | 8 | 0 | 0 |
| 32 | 8 | 413.42 | 8.22 | 8 | 0 | 0 |
| 64 | 8 | 730.78 | 28.88 | 8 | 0 | 0 |
| 128 | 8 | 1,047.70 | 45.89 | 8 | 11 | 0 |

The queued writer returned success for all 1,964 independent submissions. Three of the eight original 128-write rounds refused some work. The queued writer also finished sooner in all five 128-write pairs with equal completion. Individual reads had higher median latency here. These timings depend on filesystem contention, durability settings and the host. They exclude token verification, networking, service authorization and the product query. Use the [rollout procedure](../runbooks/mcp.md#single-use-read-rollout) and repeat the test under representative load.

## Permission review cost

A paused workspace still needs an exact comparison of its stored app and client choices. Before timing, the [correctness test](../../packages/contracts/test/mcp-comparison.test.ts) enumerates 518,400 workspace pairs and 1,600 key pairs against independent request sets. Additional checks cover changes beneath a pause, reordered entries, mutation after an earlier comparison and the cutoff between direct lookup and a set, up to 2,000 names per app.

```sh
pnpm --filter @admetos/contracts exec vitest run test/mcp-comparison.test.ts
pnpm mcp:bench:comparison
```

The [benchmark](../../packages/contracts/bench/mcp-comparison.mjs) uses two separately decoded settings and checks the complete reports for each batch. It reports microseconds per comparison, using nearest-rank percentiles of 41 batch means after five warmups. Batch sizes are 1,000 calls for the two-tool setting, 12 for 16 apps with 160 tools each, and two for 64 apps with 500 tools each. The last fixture occupies 471,647 bytes in the larger of its two encodings, below the workspace limit of 512 KiB. It is a saved selection, independent of how many products are installed or visible today.

These timings cover the local comparison. They exclude schema parsing, network traffic, current permission checks, receipt verification and page rendering. [Decision record 0246](../adr/0246-mcp-permission-review-cost.md) gives the subset and structural equality arguments.

### Paired permission reviews

On 31 December 2026 the same benchmark ran against the [prior implementation](https://github.com/mosnin/Admetos/commit/c25a49056267b16c18a67bd5096ad4db1af46808) and the change in [ADR 0246](../adr/0246-mcp-permission-review-cost.md). Each of eight pairs started two fresh Node 24.22.3 processes, alternating the first implementation. Processes were pinned to one CPU on a shared Linux runner while a browser suite ran. Each table entry is the median across the eight runs of the indicated statistic, averaging the two middle values. Units are **microseconds per comparison**.

| Edit | Prior p50 | Revised p50 | Prior p95 | Revised p95 |
| --- | ---: | ---: | ---: | ---: |
| Drop one of two tools | 6.9 | 1.1 | 22.5 | 8.6 |
| Replace one of 2,560 tools | 553.2 | 111.2 | 1,144.3 | 419.7 |
| Pause with 2,560 tools | 2,247.5 | 116.4 | 8,600.3 | 528.5 |
| Reverse app order during a pause | 2,055.3 | 153.1 | 5,073.1 | 603.6 |
| Replace one approved client binding during a pause | 2,271.1 | 134.7 | 6,371.3 | 394.0 |
| Pause with 32,000 tools | 35,208.7 | 3,417.6 | 80,022.3 | 9,651.3 |

The revised median was lower in all 48 paired cases. The p95 fell in 47 pairs. In one two-tool comparison it rose from 17,875 ns to 18,613 ns. The independent `/pro` replay found no unconditional winner for p95. Withholding any single pair prevented a complete comparison of the grid. Cases in one process share the same load and runtime. Do not treat them as independent observations. [Raw pairs](mcp-comparison-trials.json) store nanoseconds rounded from the reported batch statistics. To repeat, copy the same benchmark file to the same path in each checkout, build `@admetos/contracts` in each, then run `node packages/contracts/bench/mcp-comparison.mjs` once per side and pair. Keep the same runtime and record both orders. The stored observations establish no service latency objective.

## Single record lookups

For [ADR 0247](../adr/0247-mcp-record-lookups.md), run `MCP_EVIDENCE=1 pnpm --filter @admetos/sdk exec vitest run test/mcp-local.test.ts --silent=false` and the [Python wheel check](mcp.md#python-product-reads) with the same flag. The [TypeScript](../../packages/sdk/test/mcp-local.test.ts) and [Python](../../integrations/mcp/python/tests/test_local.py) adapters emit `MCP_TYPESCRIPT_RECORDS` and `MCP_PYTHON_RECORDS`. Each row is the signed person role, local role, assignment minimum and number of queries. The role ranks start at zero. Each signed matrix covers 27 triples. Fourteen reach the projected data and thirteen stop earlier. The independent `/pro` check derives these results by intersecting explicit sets of people qualified for each minimum. It reproduced all 54 decisions. Holding any two inputs fixed can leave a case where the third changes the outcome. Separate cases cover agents, missing and malformed results, role or ID drift, schema normalization and isolation between calls.

The [Python example](../../integrations/mcp/python/tests/test_local_notes.py) traces two indexed SELECT statements in the product, with no title selected in the first. The fixture checks assignment withdrawal and restoration during a ticket claim. The [gateway test](../../e2e/test/mcp-python.test.ts) exercises a personal key, delegated OAuth and an agent. The four signed calls enter the dedicated resolver four times. None of the thirteen signed listings enters it. With a changed revision, one result is withheld. The example uses SQLite on one host. Count the actual statements again on the intended database before estimating latency.

Two clean builds of `admetos_mcp-0.9.0rc9-py3-none-any.whl` on 31 December produced `sha256:4d4c8eda7b85ec31ac10315008761444e8552d88a164a3e9cbe8950a2f23b57f`. All 54 Python tests, six gateway tests and the mixed-runtime PostgreSQL check passed on CPython 3.12.14 with Node 24.22.3. A preceding run exposed a shutdown race after the PostgreSQL assertions. The [cluster helper](../../packages/conformance/test/mcp-postgres-cluster.ts) now waits for every connected client to end before stopping the temporary primary.

## Generated PostgreSQL product

The [PostgreSQL starter](../specs/mcp-postgres-read.md) and [database test](../../packages/conformance/test/mcp-postgres-read.test.ts) cover [ADR 0248](../adr/0248-mcp-postgres-starter.md). Use `MCP_EVIDENCE=1 pnpm mcp:check:python --postgres --out /tmp/verified-pg` with a new output path. For a Node-only rehearsal, unset `MCP_PYTHON_POSTGRES` and use `MCP_EVIDENCE=1 pnpm mcp:check:postgres --silent=false --reporter=verbose`. The `runtimes` field on `MCP_POSTGRES_RECORD` distinguishes those runs.

On a fresh local primary, Node and Python agreed on the reviewed wire listing and the same ten source and migration hashes. Each detected a changed migration. The fixture created two non-login owners and two distinct service accounts. Eight direct accesses outside the two runtime roles failed. A direct projection under a local role below the assignment threshold returned no row. A signed discovery request missing the ticket minimum failed even with the correct tool name.

The two products each refused a different workspace, another tenant's record, an unassigned record, an insufficient signed role, a stale membership version and a missing fixed-input commitment. The ledger remained empty. Both products then reached the ledger lock for one identical credential before release. Exactly one returned a title. The fixture held each implementation in turn while an administrator removed and restored the same assignment. Both withheld the stale projection and denied reuse of that ticket. Both accepted a fresh, independently authorized read of the same 160-code-point title. An omitted minimum role and an overlong title were both refused by the database. Five tickets remained spent, including two without a returned document. The writer could delete none of them.

These are application results on an isolated database. They do not establish failover durability, active-active replication safety, source correctness, identity synchronization, production latency or the security of an adapted product's SQL.

## Record snapshot safety

Run `MCP_EVIDENCE=1 bash specs/tla/run.sh McpRecord` from `platform`. The [bounded model](../../specs/tla/README.md#mcprecord) for [ADR 0249](../adr/0249-mcp-record-snapshot.md) found 526 distinct states with the checks enabled. One credential has two competing deliveries, one replacement in one or two transactions, a separate source closure and a possible lost acknowledgement. All four weakened configurations violated the intended invariant. All five required histories were reachable with the safeguards enabled.

The [generated PostgreSQL product](#generated-postgresql-product) exercises the same interleavings for contention and replacement with observed primary locks. The independent model cannot validate the deployed role grants, the service code or a database failover. Keep the two checks together when changing the protocol.

## Organization scoped claims

[ADR 0250](../adr/0250-mcp-candor-ticket-ownership.md) extends [the original driver tests](#single-use-read-evidence). Run `pnpm mcp:verify:redemptions` for the standard ledger and the organization ledger. On 31 December 2026, each produced the same results for every nonempty sequence of up to five operations drawn from ten possible actions. Each history starts with a single verified read. The two drivers see identical sequences of time, interruptions, inserts and replays.

| Observation on the final step | Standard | With organization |
| --- | ---: | ---: |
| Histories | 111,110 | 111,110 |
| Dispatched | 242 | 242 |
| Spent without dispatch | 363 | 363 |
| Refused without a new spend | 110,505 | 110,505 |
| Previously held tombstone removed after grace, also counted above | 6,050 | 6,050 |

The transcript covers dispatch decisions and presence of the spent ticket. Both SHA-256 values were `64969d0594629be3fdf4a2bbdc330dd7e30f141df2959c3ceaaa528551912cd2`. The scoped run additionally checked the stored organization at every step. These counts are coverage of a fixed state machine. They do not predict the rate of real interruptions.

The [product tests](../../apps/candor/test/migrations.test.ts) kept the non-null organization rule on every table and prevented a second organization from reusing a digest. Three idle maintenance batches removed 256, 44 and zero rows while preserving one live claim and one inside the ten-minute grace period. The [upgrade tests](../../e2e/test/mcp-migrations.test.ts) retained pre-upgrade rows and rejected missing, invalid, historical and reassigned owners. The [verified-context tests](../../packages/sdk/test/mcp-read-tickets.test.ts) separated signed identity from lookalike request arguments and checked malformed return values. The [local Worker exercise](../../e2e/test/mcp-ticket-workers.test.ts) checks owner equality on the deployed bundle using synthetic issuers and two gateway instances.

### Local database comparison

The 31 December rehearsal ran `pnpm mcp:schema --source`, ten schema tests and `pnpm mcp:schema:local`. All 11 disposable D1 databases matched the trusted source after 104 migrations. The read-only comparison covered 517 explicit schema objects, including 174 in Accounts. The contract was `sha256:e75ca5ca934a1676ef89980cf86ee83a0fb733c1dd81b6f733487d28a7ccd7f9`. The largest generated statement occupied 97,698 bytes within the 98,304-byte limit. The encoder chooses additional substitutions as needed. Recheck the bound on every migration.

Wrangler starts multiple local Worker runtimes across a long history. The local rehearsal allocates 60 seconds plus 12 per migration, with a floor of 180 seconds and a cap of 900 per service. The final read-only comparison still has a 180-second limit. These limits do not affect production queries. This comparison establishes agreement on ordered migration names and explicit object definitions. It provides no information about deployed instances or business records.

## Expanded private service review

31 December 2026. The [deployment review](../specs/mcp-service-composition.md#choose-the-service-pin-version) accepts up to 64 independently owned services and 64 tools altogether. A user list still stops at twelve products. The deployment API, CLI and target compiler have no authority to install, activate or grant access on a live service.

Run the verification commands in `platform` from a stable checkout. The compiler checks the source inventory again before returning. Editing source during the review requires a new run.

```sh
pnpm --filter @admetos/contracts exec vitest run test/mcp-additions.test.ts
pnpm mcp:verify:services
MCP_SERVICE_MATRIX=1 pnpm mcp:target:owners:test
pnpm mcp:verify:deployments
```

The digest test compares every individual projection with a fresh digest across the one-list boundary and at the largest allowed size. A 65th addition fails. The composition tests include a 13-service release with 64 tools distributed as 63 and 1 across its proposed selections. An alternative publisher can preserve every registry byte. Substituting it in the first, twelfth or thirteenth position invalidated the controlled proposal ID. Duplicate hosts, weaker tickets and a 65th tool all failed.

The expanded owner test staged 64 synthetic services against the original eight products. It reproduced one combined proposal with six separate lists, then checked the generated target, its immutable file inventory and its independently loaded comparison record. The target contained **72 active products, 189 tools and 11 distinct managed databases**. No owner code was included in the overlay. Changed artifacts, incompatible versions and the wrong combined proposal failed. These are local compiler results. The [workspace exercise](mcp-workspace.md#expanded-service-sets) checks runtime behavior separately.

Seven independent local workspaces passed the expanded exercise. Each added product carried one guarded read. The eight repository products operated alongside them. The client calls include eligibility checks and deliberate denials. Each member key saw only its selected services. Counts of hidden names include the same requested name under different credentials.

| Products | Proposed lists | Groups | Client requests | Hidden names | Policy decisions | Deliveries |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 21 | 2 | 10 | 44 | 40 | 27 | 26 |
| 22 | 2 | 10 | 44 | 42 | 28 | 27 |
| 33 | 3 | 16 | 68 | 72 | 45 | 44 |
| 45 | 4 | 22 | 92 | 104 | 63 | 62 |
| 57 | 5 | 28 | 116 | 136 | 81 | 80 |
| 69 | 6 | 34 | 140 | 168 | 99 | 98 |
| 72 | 6 | 35 | 143 | 174 | 103 | 102 |

Across the seven runs the issuer debited 411 numbered tickets. All 446 call receipts matched the policy and audit records. One product in each run lost access during its final query. Those seven results remained withheld. A held, unspent review of the same pair stopped before policy or debit. The paired Drive operation remained available until the held key was revoked. A separate packing calculation matched all seven client request counts, including 143 at 72 products. No test here estimates production latency or examines a real customer's data.

## Deployment bound guide selection

From `platform` run `pnpm mcp:verify:services` and `node --test integrations/mcp/test/client-guide-catalog.test.mjs integrations/mcp/test/client-guides.test.mjs`. Use `pnpm mcp:clients:test` for the bundle and reference gates.

- The controller compares projected release IDs and listing digests after reversing review order at every deployment size from 1 to 64. A separate two-product case compares one- and two-tool listings, exact CLI bytes, output permissions, duplicate exports, linked paths and failure before export on a changed candidate or proposal.
- Independent static fixtures cover sizes 1, 12, 13, 24, 25, 60, 61 and 64. The tests remove every unselected guide, rebuild a selection in two orders, compare it byte for byte with direct file pins and check for unselected IDs and operator digests. Both counts and budgets are tested, including 65 tools spread over 64 services.
- Negative controls cover missing members, altered registration and listing, changed role counts, unexpected fields, wrong pins, noncanonical bytes, duplicate keys, destination changes and selected files that change after catalog creation. The CLI case rechecks exclusive private writes and diagnostics.

A match links a reviewed client file to a reproduced catalog and checked listing. It cannot attest that a guide is safe, that a reviewer acted independently, that a private service was installed or that the intended user still has access.

## Versioned discovery and pilot reads

Run `pnpm --filter @admetos/conformance exec vitest run test/mcp-discovery.test.ts test/mcp-reads.test.ts test/mcp-isolation.test.ts` and the [generated PostgreSQL product](#generated-postgresql-product) lane. Include both local runtimes for the cross-language comparison.

The controller checks a bounded person revision and the allowed connection choices before setup. Tests observe the signed identity, compare local guide proofs across membership changes, check mixed tenant revisions on the same handler and exercise both connections through ordinary and ticketed reads, object denials, replay and revocation. Separate checks reject person-only settings on agent cases.

The generated example starts with a single link at revision 1 for the synthetic access-key client. Its signed discovery cases cover a match, revision 2, no revision and an OAuth client with the same role, scopes and subject. Only the first can see `get_record`. The ASGI comparison returns each status, header and body to the checker. It requires the same guide bytes and evidence as Node, exactly four identification queries and no ticket rows after both checks. All records, keys and memberships are disposable.

## Private Govern transport

Run these commands from `platform` on a disposable machine with the locked dependencies installed. The target rehearsal with `--store` also needs the populated local pnpm v10 store.

```sh
pnpm --filter @admetos/mcp exec vitest run test/deployment.test.ts
pnpm mcp:preflight:test
pnpm mcp:target:test
pnpm mcp:workerd:policy
pnpm mcp:target:rehearse --private-policy --store "$(pnpm store path)"
```

The first three checks exercise the configuration matrix, cache replacement, the decision and approval ports, preflight and target comparisons. The controlled Worker fixture rejects a default request, an absent credential and a malformed bearer. It verifies the ephemeral issuer, audience, expiry, scope and client on each signed operation. Its private control binding delegates decisions, votes and outage simulation to the same local driver as the original suite. Both gateways reject any unexpected network call.

The rendered rehearsal uses a private Worker with the exact name and entrypoint in the compiled target. It reads synthetic data on an active deployment and a separate deployment with Drive paused. It also checks that turning off a person's permissions blocks subsequent access. The default and private targets have separate build identities. With `--store` the check reproduces the inventory, verifies the policy dependency and runs the evidence tests. Synthetic commitments exercise the configuration path. The real service owner must independently verify enforcement and state continuity.

For performance comparisons run the following workloads serially on an idle test machine. Repeat in the opposite order. Keep failed trials and all dropped arrivals in the report.

```sh
pnpm mcp:bench:workers
pnpm mcp:workerd:policy --load
pnpm mcp:workerd:policy --capacity
pnpm mcp:bench:capacity
```

The fixed layout schedules 512 requests across four phases. The stepped workload offers 880 requests at rates from 8 to 64 per second and back. At most 16 requests may be in flight. An arrival dropped by that limit never reached the gateway. For every dispatched arrival, require one matching response and the expected audit count. Check `MCP_LOAD` and `MCP_STEPS` separately. A mismatch prints bounded `MCP_LOAD_FAILURE` counters and fails the trial. A phase that did not run after a failure contributes neither successes nor drops.

The private load fixture validates the signed credential and request, then evaluates the reference policy floor directly. A run through the ordinary transport uses a local callback for the HTTPS address. Neither workload measures public internet latency, a remote Cedar evaluation, a production mandate ledger or an availability objective. The purpose is to compare local paths and detect regressions. Preserve the policy deadline even when a trial fails. See [the decision](../adr/0254-mcp-private-policy.md) and [the external suite](mcp-policy-service.md).

## Complete service inventory

```sh
node --test integrations/mcp/test/components.test.mjs
MCP_SERVICE_MATRIX=1 python3 -I -B -S integrations/mcp/test/target_owners_test.py -v
```

Exercise 64 independent services alongside eight built-ins. Confirm that proposal pins still use the original full base, that no owner's Worker executes during release preparation, and that the software inventory contains the intended modules and dependencies. The component test checks the optional private authority, 64 owners including one suspended and refusal of a 65th addition. The target tests check missing, duplicate, stale and inactive references. Count active service edges separately from entries. The policy service can add one more entry and edge. It cannot expand a read list.

For an actual release, follow the [offline build flow](../runbooks/mcp-targets.md#measure-the-target-build) twice. Use `--expect-sbom` on the second run. Verify the inventory digest, review identifier, active service set and the individual owner materials. The machine checks [ADR 0255](../adr/0255-mcp-service-inventory.md) against supplied inputs. Production versions and consumer lists still need inspection in the deployment account.
## Policy receiver and credential lifecycle

From `platform` run the following.

```sh
pnpm --filter @admetos/sdk exec vitest run test/mcp-policy.test.ts
pnpm --filter @admetos/mcp exec vitest run test/govern-credentials.test.ts test/change.test.ts
pnpm mcp:verify:policy-floor
pnpm mcp:verify:policy-service
pnpm mcp:workerd:policy
```

The [SDK tests](../../packages/sdk/test/mcp-policy.test.ts) cover the four operations, signed grant, trust configuration, principal kind, organization, malformed message, changed reply, cancellation and deadlines. The [service profile](mcp-policy-service.md) checks the receiver with a real grant from the Accounts test application. The private Worker tests use the same handler on a named entrypoint. An additional [package consumer](../../../.github/scripts/consumer-smoke.sh) exercises a 401 response from the packed SDK.

The [decision check](../../packages/contracts/test/mcp-policy-floor.test.ts) enumerates the 8,191 nonempty subsets of 13 reason codes on a simple read, in forward and reverse order, across the three decisions. This gives 49,146 checks. The existing independent floor model covers 112,000 requests. The [gateway test](../../apps/mcp/test/change.test.ts) verifies that a conflicting allow cannot create a hold or obtain an execution permit.

The [credential test](../../apps/mcp/test/govern-credentials.test.ts) checks 128 callers with two cancellations including the initiator. It also tests all 32 cancellation subsets of five waiters, in each direction, across success, failure and invalidation. Those 192 cases share a deterministic scheduler. The [reply decoder](../../apps/mcp/src/authority-json.ts) counts the members on the wire and after parsing. Each duplicate strictly decreases the parsed count, even for escaped names or a replaced subtree. Tests include formatted strings, colliding names, fractional values and counters outside the safe range. Separate tests cover timeouts with an uncooperative transport, late replies, clock changes, malformed grants, stale refusals, reentry and listener cleanup. See [the concurrency argument](../adr/0257-mcp-service-credentials.md#concurrency-argument) for its scope. A deployment still needs regional measurements, live issuer rotation and connection loss drills.
