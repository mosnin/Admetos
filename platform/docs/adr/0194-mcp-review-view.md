# 0194 Show the connection’s review requirements in search

29 December 2026. See [the view](../../apps/mcp/view/search.js), [wire contract](../specs/mcp-gateway.md#optional-search-view) and [evidence](../testing/mcp-evidence.md#review-requirements-in-search).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D989 | Mark restricted arguments as required in summary text. | A product may accept a default that this connection must explicitly override. Leave the original schema and other subjects’ results unchanged. |
| D990 | Keep a single local filter with additional review, vote and input modes. | One keyboard control lets a person find requirements on the current page. The host remains responsible for subsequent pages. |
| D991 | Derive requirement text from strict gateway fields. | Product prose and names cannot choose badge text. The view checks type, shape, bounds, distinct fields and consistency before displaying a page. |
| D992 | Display people and the admin subset together. | A person can count as both. Explain that the actual policy may require more. Never infer that a tool lacking an indicator is authorized. |
| D993 | Expose field names and types without permitted choices or actual inputs. | A person can identify needed data while inherited permissions remain private. Unknown or inconsistent controls clear the previous results. |
| D994 | Keep the same opaque, content-addressed, non-executing sandbox. | Filtering and expanding rows need no credentials, network, tool calls or persistent storage. New markup requires a new URI and CSP hashes. |
