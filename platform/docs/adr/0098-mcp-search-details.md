# 0098 Inspect a short list in one search

Branch decision, 27 December 2026. Extends [0084](0084-mcp-directory.md) and [0097](0097-mcp-definitions.md). An agent comparing a few similar reads needs to see what each one requires. Ordinary search already has the admitted, authorized tool definitions in hand. Repeating the directory lookup per candidate takes additional network requests and user quota.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D104 | Allow a filtered search to include tool inputs, outputs and access requirements by explicit request. Keep ordinary search compact. | This avoids the separate description hop for small candidates. Clients that need only names and summaries keep their response shape. |
| D105 | With schemas, default to three hits and allow one to three. Limit each detail to 8 KiB of UTF-8 JSON. | A per-hit cap gives a deterministic bound after merging windows. Omit a large schema as a whole and report the omission. |
| D106 | Use the same sanitized product schemas and effective permission fields as a single description. | A separate projection would risk different effects or permission wording. Tool metadata remains untrusted and the projection confers no authorization. |
| D107 | Preserve ranking, ordinary cursors, SDK window merging and all live checks. | This is a presentation option. It cannot turn a read into a call, inspect operation status or let a later invocation skip policy. Agents can still need a separate, current description. |

## Bound and semantics

The [wire contract](../../packages/contracts/src/mcp.ts) admits a maximum of three hits and 8,192 bytes per serialized `details` object. At most 24,576 such bytes occur in the structured list received per search, and in the merged SDK hits across arbitrarily many allowed windows. Names, ordinary summaries, JSON framing and the compatibility text copy are additional bytes. Total transfer across `w` windows grows with `w` and the SDK also enforces its scan budget. A window retains its original order and name anchor. No hit is displaced by a schema omission.

For `k` candidates that fit in one observed search window, separate inspection with one search and `k` descriptions costs `1+k` client requests and directory lookups. Even with parallel descriptions the client needs the first result to name candidates. With the projection both counts are one. Each oversized detail that actually needs a follow-up description adds one. An important action still merits a fresh description. Use this option when it replaces a real comparison. Fetching unused schemas increases context size and exposure to product text.

The [SDK](../../packages/sdk/src/mcp-client.ts) checks the detail shape, byte limit, schema safety and consistency with read-only effects. The gateway uses [one projection](../../apps/mcp/src/tool-details.ts) for the access fields. Tests cover [cross-window selection](../../apps/mcp/test/directory.test.ts), [client validation](../../packages/sdk/test/mcp-search.test.ts), [multibyte omission](../../apps/mcp/test/definitions.test.ts) and a [live comparison](../../e2e/test/mcp-products.test.ts) using a local Drive handler. Reproduce the request count and latency comparison with `pnpm mcp:bench:details`.
