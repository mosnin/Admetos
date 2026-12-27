# 0146 Let agents rehearse discovery without a deployed tenant

Branch decision, 27 December 2026. Extends the [product release record](0096-mcp-listing-record.md) and [search proof](0145-mcp-search-filter.md). See [the operator instructions](../../integrations/mcp/practice/README.md) and [the test record](../testing/mcp-evidence.md#offline-discovery-practice).

An owner needs to show what search will return before registering a client, provisioning the service or disclosing any customer records. A set of sample responses ages quickly. Giving the reviewer a real access key introduces an avoidable dependency on a tenant and a safe authorization flow.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D354 | Build a separate stdio program for internal practice. Use distinct server and tool names, instructions and an explicit offline marker on each successful tool result. | A host can identify which connection answered. A user can still confuse two connections, so the instructions recommend a separate profile and a dedicated skill. |
| D355 | Source the snapshot only from the first-party service fixtures. Check release, registration binding, listing digest, tool count and route against the existing reviewed inputs before bundling. | A stale definition or missing service stops the build. Providers are represented by the recorded input shapes. A product needs a renderer, review and discovery evidence before appearing. |
| D356 | Apply production role and scope eligibility to the sample's full declared ceiling, then intersect with an optional read filter and exact tool set using the real permission boundary. Stop on any unknown, duplicated or ineligible selection. | A member, administrator, owner and agent can see different definitions. The program models an upper bound. The bundle contains all definitions, so the switches cannot hide material from someone holding a copy. |
| D357 | Reuse the gateway and its private service router with memory-only list responses. Refuse other exchanges and omit graph, provider, status, approval, mutation and persistence services. Refuse public network operations. | Real ranking, validation, definition checks and pagination can run without a listener or any user credentials. This arrangement exercises neither token verification nor a live domain service. No deployment can select the practice identity. |
| D358 | Project only search and description, remove status fields and forbid direct product names as methods. Allow description of visible canonical names only. | An agent can examine a write schema without an action path. Even product reads are excluded. Guide and graph requests, client-selected roles and operation keys are outside the practice protocol. |
| D359 | Reuse bounded stdio framing. Run a single Node.js file without package installation, shell invocation, remote configuration or credentials. Check runtime imports and license coverage when building. | Host setup is small. Rebuilding still needs the full frozen workspace and trusted source. Use independent checksums and control distribution of the release metadata. |
| D360 | Test the two official client generations against the packaged program, compare all visible names against the inventory and inspect every distinct definition across eligible roles. Keep the default gateway rate limits. | A working build does not establish compatibility in every vendor interface. The [local Worker stack](../testing/mcp.md) and staging drills remain separate requirements for a live service. |

## Release boundary

The standalone program is deliberately absent from live plugins and endpoint configuration. It accepts a role, a read filter and exact names on the command line. It cannot ingest a workspace URL, OAuth settings or a manifest. Product text can contain untrusted instructions. Any connected host or model may still receive definitions or prompts. Distribute the practice files only where that is acceptable. The package contains no external product worksheets.

The sample identity is provided by the local program in its own process. Gateway requests and list replies are JavaScript objects and Fetch API messages in memory. Live registration, key issuance, account policy, connection grants, row ownership, incident handling, multi-region behavior and execution all require their own acceptance evidence.
