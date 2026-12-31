# Engineering guide to Admetos Files

Files is the signed-in `/files` panel and a shared capability for products connected to Admetos. The selected workspace determines the account boundary. The internal name `drive` stays in package names, scopes, bindings and URLs so existing clients keep working.

[Try two accounts](../testing/files-session.md#try-files-inside-admetos) · [User guide](../specs/files.md) · [Panel architecture](files-panel.md) · [Web gateway](files-gateway.md) · [Why these boundaries](../adr/0079-files-service-boundaries.md) · [Upload protocol](files-uploads.md) · [Release](../runbooks/files.md) · [Recovery](../runbooks/files-recovery.md)

## Follow a request

```mermaid
flowchart LR
  Panel["Admetos Web /files"] --> Web["Web Worker"]
  Picker["Linked product picker"] --> Web
  Web -->|DriveStore| RPC["Service binding"]
  Collab["Collab"] -->|roomAccess| RPC
  Client["Scoped HTTP or MCP caller"] --> HTTP["Files HTTP routes"]
  Accounts["Accounts"] -->|lifecycle events| RPC
  subgraph Files["Files Worker"]
    RPC --> Ops["Feature operations"]
    HTTP --> Ops
    Cron["Scheduled entry"] --> Jobs["Recovery jobs"]
    Jobs --> Ops
    Ops --> Policy["Current authority and delivery"]
    Ops --> Ports["Service context"]
    Policy --> Ports
  end
  Ports -->|current principal| Accounts
  Ports --> D1[("D1 metadata")]
  Ports -->|BlobStore| R2[("Private R2")]
  Ports --> Scan["Private inspection"]
```

The arrows show calls. The [architecture tests](../../apps/drive/test/architecture.test.ts) check the separate TypeScript import graph.

1. The [Web page](../../apps/web/src/pages/drive.tsx) uses [Files components](../../apps/web/src/pages/files/). The [Web Worker](../../apps/web/worker/drive.ts) binds requests to the session. Keep browser input separate from verified actor, workspace and scope.
2. The [Files entry point](../../apps/drive/src/index.ts) constructs `Drive` in `driveFor`. The [service binding](../../apps/drive/src/service.ts), [HTTP routes](../../apps/drive/src/app.ts) and [MCP tools](../../apps/drive/src/mcp.ts) adapt callers to operations. The [command dispatcher](../../apps/drive/src/commands.ts) handles the [Files command union](../../packages/contracts/src/file-actions.ts).
3. A feature checks current access, validates its inputs and coordinates its D1 statements. For example, [file reads](../../apps/drive/src/items/content.ts) resolve authority, enforce delivery policy and fetch the selected version through [BlobStore](../../apps/drive/src/core/ports.ts).
4. The response uses a public contract. Raw storage keys, D1 rows, upload credentials, inspection errors and receipt internals stay out of ordinary file metadata. The [compatibility facade](../../apps/drive/src/drive.ts) preserves previous imports. Within `src` import the owning module directly.

## Where a change belongs

| Change | Start here | Check before merging |
| --- | --- | --- |
| Change navigation, selection or panel loading | [Panel guide](files-panel.md), [route](../../apps/web/src/pages/drive.tsx), [browser](../../apps/web/src/pages/files/browser/) | Run the [panel profile](../testing/files.md#panel-changes). Preserve keyboard focus and reviewed selections. |
| Add a Web route | [Gateway guide](files-gateway.md), [dispatcher](../../apps/web/worker/drive.ts), [binding types](../../apps/web/worker/files/scope.ts) | Choose the audience and byte limit before reading. Check refusal cases with the [gateway tests](../testing/files.md#gateway-changes). |
| Add a file action | [Contract](../../packages/contracts/src/file-actions.ts), [dispatcher](../../apps/drive/src/commands.ts), relevant [operation](../../apps/drive/src/items/) | Parse at the boundary. Enforce the operation on the server even when the UI hides it. |
| Change a permission | [Authority](../../apps/drive/src/access/authority.ts), [roles](../../apps/drive/src/access/roles.ts), [visibility](../../apps/drive/src/access/visibility.ts) | Check both direct access and a page of candidates. Include a demoted member, another workspace and a deleted team. |
| Share, invite or restrict downloads | [Sharing](../../apps/drive/src/sharing/), [sharing policy](../../apps/drive/src/access/policy.ts), [delivery](../../apps/drive/src/access/delivery.ts) | Try an anonymous recipient after revocation and a recipient whose issuer has an approved session. |
| Integrate an installed product | [Picker contract](../specs/files-products.md), [SDK](../../packages/sdk/src/files.ts), [product operations](../../apps/drive/src/products.ts) | Bind the selection to the installed product, actor, exact version and action. Exercise expiry and uninstall. |
| Change upload, save or restore | [Upload protocol](files-uploads.md), [completion](../../apps/drive/src/uploads/complete.ts), [versions](../../apps/drive/src/items/versions.ts) | Race the write with a replacement, cancellation and permission change. Compare the receipt, outbox and quota. |
| Add a reader or processor | [Content](../../apps/drive/src/items/content.ts), [previews](../../apps/drive/src/storage/previews.ts), [private processors](../runbooks/files-processors.md) | Bound reads, verify the version and inspect content as untrusted bytes. Exercise missing or slow processors. |
| Change usage or retention | [Capacity](../../apps/drive/src/storage/capacity.ts), [usage](../../apps/drive/src/storage/usage.ts), [meter](../../apps/drive/src/meter.ts), [preservation](../specs/files-preservation.md) | Cover deduplication, held versions, pending transfers and a lost billing response. |
| Add recovery work | [Sweep](../../apps/drive/src/jobs/sweep.ts), [maintenance](../../apps/drive/src/jobs/maintenance.ts), [health report](../../apps/drive/scripts/files-health.mjs) | Persist intent, cap each batch, verify overlap and restart, and keep diagnostics free of user data. |

## The dependency rules

Use the [dependency map command](../../e2e/files/map.mjs) from `platform/` after a frozen install. It reads TypeScript syntax without loading a Worker, opening a database or requiring a Cloudflare login.

```sh
pnpm --filter @admetos/e2e files:map
pnpm --filter @admetos/e2e files:map service uploads/complete uploads/seal
pnpm --filter @admetos/e2e files:map gateway files/links
pnpm --filter @admetos/e2e files:map panel files/browser/selection
node e2e/files/map.mjs --json > /tmp/files-imports.json
```

Start with a module path without the extension to see its immediate imports, immediate consumers and the total counts including indirect dependencies. Supply a second module to find a shortest import chain. For example, `uploads/complete → uploads/inspection → uploads/seal` shows where a change to stored-byte verification enters completion. Reverse the query to check the opposite direction.

The [graph reader](../../e2e/files/module-graph.ts) uses the same roots as the tests. The service covers `apps/drive/src`, the gateway covers `apps/web/worker` and the panel covers `apps/web/src/pages/drive.tsx` plus `apps/web/src/pages/files`. Results include local re-exports, types and literal lazy imports. They exclude package edges, nonliteral imports, cross-root imports, service calls and database relationships. A path shows source dependencies. For the order of calls or the permissions required, follow the request diagrams and tests.

- [Core](../../apps/drive/src/core/) owns identity, data rows, journal helpers and ports. It may use shared contracts and leaf utilities. Keep HTTP, scheduler and feature implementations outside it.
- [Access](../../apps/drive/src/access/) owns item authority and recipient policy. It also uses the [current principal](../../apps/drive/src/current.ts) and [page facts](../../apps/drive/src/page-access.ts) modules. Keep the raw role resolver private. Access checks cannot depend on feature workflows.
- The [Files context](../../apps/drive/src/core/context.ts) carries D1 and replaceable ports. D1 statement builders stay close to their invariants. Only the outer composition layer constructs the [R2 adapter](../../apps/drive/src/blob.ts).
- Use narrow operations at a boundary. For example, completion calls inspection before publication. The scheduler reuses completion instead of constructing publication statements independently. A new cycle is a signal to move a contract down or an orchestration step up.
- A file's search documents, derived previews and room can outlive a request. Authorize every route that returns them. A cached search hit, thumbnail or room identifier proves no access.

## Decide who can do what

A [principal](../../apps/drive/src/core/identity.ts) describes the verified caller. An actor identifies who did something in the audit log. A delivery audience describes who will receive the result. Keep these distinct even when the same user initiated all three steps.

| Space within a workspace | Default authority before grants and restrictions |
| --- | --- |
| Workspace | Owners and admins manage it. Members and scoped agents can edit. |
| Private | The person manages their own space. Another active member's private files need an explicit grant. Workspace managers can take over after departure. |
| App | The installed application manages its own space. Workspace managers have administrative access. A separate product selection grants only the approved item and operation. |
| Team | Accounts membership and the active library role determine access. Workspace owners and admins manage the library. A deleted team becomes an archive. |

For active team members, [the shared roles](../../packages/contracts/src/files-library-roles.ts) add capabilities in order. An earlier editor invitation cannot override a demotion.

| Active role | Additional capability |
| --- | --- |
| Viewer | Read |
| Commenter | Comment |
| Contributor | Add content |
| Organizer | Arrange items |
| Curator | Remove items |
| Editor | Share within the permitted audience |
| Librarian | Manage library settings allowed by the operation |

Workspace authority still controls team role assignments and outside invitations. For an archived team, only workspace owners and admins retain the ability to read, trash and purge. Use `permits` for the requested operation. Numeric comparisons can accidentally give archive keepers comments or give contributors editor-level actions. `roleFor` is a lossy public projection.

### A download review

1. Check caller scope. Resolve the item with `fileFor` or `folderFor` and the required capability. A caller without read access gets `not_found`. An insufficient write level on a visible item gets `forbidden`.
2. Validate the current version, scan status, trash state and applicable link or grant. Use `pageLevels` or `visiblePage` for paginated discovery. Filter before exposing counts or metadata.
3. Apply [delivery restrictions](../../apps/drive/src/access/delivery.ts) to the intended audience. A same-workspace person acting for themselves can use their own current session. For a new recipient, use `forRecipient(issuer)`. Never pass the issuer as the receiving member. Check descendants for a folder export.
4. Recheck at use time. A previously authorized picker, review or signed link may have expired, changed version or lost access. Keep the R2 bucket private. Serve only safe media inline through the existing response helpers.

## Develop and verify

Run the [focused checks](../testing/files.md#service-boundaries-and-recovery) from `platform/`. The [test harness](../../apps/drive/test/harness.ts) has a controlled clock, isolated principals, a local SQLite adapter and memory storage. Use it to interrupt a dependency at an exact boundary. Run the [joined browser scenarios](../testing/files.md) for changes to Worker bindings, streaming, cookies, routing or the picker.

For changes to storage, read the [transfer protocol](files-uploads.md) and [recovery runbook](../runbooks/files-recovery.md) before changing a migration. A local run exercises the code path. Only the [account proof](../testing/files-proof.md) checks the resources and authority actually deployed.
