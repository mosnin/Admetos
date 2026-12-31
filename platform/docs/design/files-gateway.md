# The Files gateway in Admetos Web

A request for a team document and a request to upload a receipt through a link may reach the same private bucket. They must take different paths through Web. The browser only supplies intent. Web binds it to a session or a link. The [Files service](files.md) checks access to the object and controls its lifetime.

[Panel](files-panel.md) · [Product picker](../specs/files-products.md) · [Save and recover](files-uploads.md) · [Focused tests](../testing/files.md#gateway-changes)

## Trace a request

```mermaid
sequenceDiagram
    participant B as Browser
    participant W as Web Worker
    participant A as Accounts
    participant F as Files
    alt Signed-in request
        B->>W: /api/drive with session cookie
        W->>W: Read vault and check any supplied tab context
        W->>A: Resolve session, workspace and current role
        A-->>W: Verified identity or refusal
        W->>W: Check write origin, route and body bounds
        W->>F: Member operation with verified caller
    else Link request
        B->>W: /api/requests with link token
        W->>W: Check write origin and link route
        W->>F: Link operation with token and address
    end
    F->>F: Check authority and delivery restrictions
    F-->>W: Typed result or content stream
    W-->>B: Public shape, stream or closed error
```

The [shell](../../apps/web/worker/index.ts) uses the session vault and [Accounts identity binding](../../apps/web/worker/files-identity.ts). A supplied tab context that disagrees with the session yields `409` with `x-files-context: changed`. A revoked membership ends access. Do not automatically replay a pending write in another workspace. A matching context alone grants no rights.

The [member dispatcher](../../apps/web/worker/drive.ts) derives a session identifier scoped to Files, the workspace and the person. A browser-provided actor can constrain a queued mutation. It cannot change the authenticated caller. Marking a session approved or an email verified requires server evidence.

The [link adapter](../../apps/web/worker/files/links.ts) handles file requests, edit links and folder views. Signing in does not add permissions on this route. Write requests still require the Admetos origin. The adapter sends a placeholder for a malformed token lookup so Files can count it against the normal limit. Responses from the adapter carry `no-store`, `no-referrer` and `noindex`. Keep tokens, sealed handles and original paths out of logs.

## Find the owner

| What the user does | Handler | Boundary to preserve |
| --- | --- | --- |
| Opens a folder or acts on a selection | [Directory](../../apps/web/worker/files/directory.ts) | Use the same filters and access rules for both. The [clipboard](../../apps/web/worker/files-clipboard.ts) binds a ten-minute ticket to this session. |
| Plays a video, previews a version or checks storage | [Reads](../../apps/web/worker/files/reads.ts) | Preserve content, range and download headers. Resolve display names only as needed. |
| Creates a folder, moves an item or changes a share | [Changes](../../apps/web/worker/files/changes.ts) | Validate item kinds and destination. Resolve current membership before sharing with a person. |
| Resumes an upload | [Transfers](../../apps/web/worker/files/uploads.ts) | Seal member handles to the workspace and person. A legacy person-only handle requires explicit service confirmation. Link handles use a separate purpose bound to one token. |
| Sends files to a linked product | [Picker](../../apps/web/worker/files/picker.ts) | Check installed recipient, exact HTTPS origin, workspace and mode. Resolve requested versions and total bytes before copies, pins or grants. Multi-select can return partial results. |
| Edits a document, comments or assigns a task | [Commands](../../apps/web/worker/files/commands.ts) | Validate the discriminated command. Resolve required members, cards or task services on the server. A scanned PDF needs a normal upload to become a saved file. |

The shell also owns linked workspace discovery, meeting lookup, device pairing and alert subscriptions. It lends the dispatcher callbacks for installed products, people and linked cards. A narrowed [binding type](../../apps/web/worker/files/scope.ts) documents the RPC methods a handler can call. The [public binding type](../../apps/web/worker/files/link-service.ts) depends only on the shared contract. The [graph test](../../apps/web/test/files-architecture.test.ts) checks every local dependency reachable from the public handler, including type references. These are compile-time checks. Files still authorizes each operation at runtime. Avoid destructuring RPC methods because they require their original receiver.

## Pick a body budget

The [browser client](../../apps/web/src/client/http.ts) and dispatcher use [one route table](../../apps/web/src/lib/files-http.ts) for large editor commands. Its contract import is type-only. The Worker checks both the route and the decoded operation. Keep runtime command schemas on the server.

| POST under `/api/drive` | Wire limit | Expected input |
| --- | ---: | --- |
| `actions` and ordinary metadata | 16,000 B | JSON object. `saveDraft` must use `drafts`. |
| `selection` | 256,000 B | Validated selection or clipboard ticket |
| `captions` | 320 KiB | `updateTrack` |
| `live` | 1 MiB | `liveSync` |
| `coedit` | 13 MiB | `coSync` |
| `drafts` | 16 MiB | `saveDraft` |
| `scans` | 12 MiB | PDF with matching workspace and person |
| `uploads/{handle}/parts/{n}` | 8 MiB | Raw bytes. The service also checks the ticket and expected part length. |

The [byte reader](../../packages/sdk/src/body.ts) counts actual bytes before parsing, including multibyte characters. An oversized body yields `413` even if it would also fail a field constraint. See [request limits and retry behavior](files-uploads.md#bound-each-request). A link upload has the same part ceiling.

## Diagnose a refusal

[`DriveErrorCode`](../../packages/contracts/src/drive.ts) names the refusals the current service can produce. [The service HTTP API](../../apps/drive/src/app.ts) and [the Web gateway](../../apps/web/worker/files/wire.ts) each cover the whole set. Their audiences differ. Keep `DriveResult.code` open to strings so older callers can handle a newer deployment. Unknown codes map to `503 unavailable` in Web. Both single and multiple selections use the same public labels, including failures returned alongside accepted items.

- On `401` or an ended context, refresh the session. On a changed context, show the current workspace and confirm the intended destination before a new operation.
- On `409`, refresh the affected version or transfer state. A lost completion response may already have a durable receipt.
- The [wire adapter](../../apps/web/worker/files/wire.ts) hides service messages. Ordinary blocked reads look missing. An explicit inspection flow can report `451` to its uploader. A temporary inspection hold can yield `503`.
- A `413` with `full` is a capacity refusal. With `too_large`, check the wire budget and the file or part size. Splitting a part arbitrarily will violate its ticket.
- When extending a handler, test the success case, wrong actor, wrong audience and malformed input. Check both the response and whether a downstream operation ran.
