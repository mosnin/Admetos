# Start with one read

[Architecture](README.md) · [Full application](quickstart.md) · [Installation and operations](operations.md)

A person asks whether a report has finished. An agent with its own permission needs the same answer. Job Desk exposes a single `status` tool on a product that already owns the jobs. Both callers get the exact job URN, one of five states and a positive version. The log, author and storage keys stay in the product.

## Run it offline

From an extracted [developer kit](kit.md), use Node 22.24 or 24 and npm. No running Admetos services, credentials, database server or model are required. From the source tree, [build the kit](quickstart.md) first.

```sh
node verify.mjs
cd job-desk
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

Look for `A person and an enrolled agent read job demo at version 2.` The first agent attempt must fail before enrollment. The check uses an isolated issuer and product in memory. It also runs the applicable conformance checks and explains every exclusion. Keep `src/smoke.ts` and its automatic test grants out of your deployment.

Open `src/contract.ts` for the public tool and typed caller. Open `src/server.ts` for the product. The other four template files handle testing, manifest generation, compilation and instructions. To [create a portable project](project.md) with your own id and HTTPS origin, run the following from the kit root. Stop on errors.

```sh
node create.mjs ../reports --template read --id team-reports --origin https://reports.example.org
cd ../reports
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

The generator writes local files only. It refuses an existing directory. A new id changes the tool name at the gateway and the URNs. Choose it before registering or creating durable records. For edits, receipts, events, browser sign-in or the interactive agent, use [Field Notes](quickstart.md), the default template.

If the caller is a model, use [a host-selected job and a state-only reply](residents.md). The application still runs the same permission check and handler.

## Call the installed tool

Use your authenticated server's workspace and credential provider. That credential belongs to the **actual caller**. Keep it away from arguments, model output and logs. The code blocks in this chapter compile together in the starter's `src` directory.

```ts
import { formatUrn } from "@admetos/contracts";
import { connectGateway, type InvokeOptions } from "@admetos/sdk/gateway";
import { jobs, readJob, Status } from "./contract.js";

export async function reports(
  slug: string,
  token: (signal: AbortSignal) => Promise<string>,
) {
  const gateway = await connectGateway({ slug, token, mode: "all" });
  return (id: string, options?: InvokeOptions) =>
    readJob(gateway, formatUrn(jobs.manifest.id, "job", id), options);
}
```

A `result` contains the typed `value` and any `untrusted` label. Compare the returned job with the requested one before presenting it. The generated `readJob` already does this. Carry the label forward if that answer becomes input to another request. Application output never supplies authority to execute instructions.

| Observation | What the host can say |
|---|---|
| `result` | This exact job was queued, running, succeeded, failed or canceled at the returned version. |
| `tool_error` | The tool declined the request. Distinguish `not_found` from `forbidden` only when the service establishes that distinction. |
| `refused` or `pending_approval` | The gateway has no authorized answer for this call. Use its decision and any required review. |
| `indeterminate`, malformed reply or thrown client error | No trustworthy state was observed. Show “unavailable”. A later authorized read can observe a different version. |

An agent needs a workspace identity, a valid grant, the `context:read` scope, gateway policy, local admission and current product permission for this job. A person's access never substitutes for the agent's. The app also requests `openid` and `events:subscribe` for platform integration. It requests no personal profile access, write scope or event publication. Its eight inbound filters track access changes.

## Bind the product

For a product using the same atomic store, supply a local lookup. In this example the product stores JSON under `app/job/` and keys every row by workspace, local installation lifetime and exact URN. Adapt this to your existing layout. Select source columns including **their own** binding. Copying the requested identifiers onto a row would hide a stale or misdirected read.

```ts
import * as z from "zod";
import { createService, type Host } from "./server.js";

const SourceJob = z.object({
  ...Status.shape,
  orgId: z.string().min(1),
  installationId: z.string().min(1),
});

export function existingProduct(host: Omit<Host, "read">) {
  return createService({
    ...host,
    read(tx, { orgId, installationId, urn }) {
      const key = "app/job/" + JSON.stringify([orgId, installationId, urn]);
      const raw = tx.get(key);
      return raw === undefined ? null : SourceJob.parse(JSON.parse(raw));
    },
  });
}
```

`SourceJob` discards extra columns before returning the source fields. The service checks all three identifiers, copies only the allowed public fields and validates the status. An inconsistent or invalid row is a service error. `null` means the product knows this exact job is absent.

The host still owns these decisions.

1. Configure the trusted issuer and verification keys. Register the public manifest, obtain an actual installation and subscribe to the signed access notices. Bind `lookup` to the right delivery secret and installation. Supply `erase` to remove any personal fields transactionally. A registered callback needs a product owner. This example has no browser login.
2. Record the accepted installation with `access.install`. Enroll only verified members and agents with `access.enroll` and `access.admitAgent`. Reconcile the roster from the authority. Suspend access while its freshness is uncertain. A valid bearer token alone never enrolls a caller.
3. Implement `permit(tx, request)` for the verified principal, workspace and exact `request.action`. Check product rights for the target, including any restrictions on job state. For discovery controls the action is absent. Decide separately who may discover the tool. Keep the callback synchronous, deterministic and free of side effects. It can run twice.
4. Put product rights, lifecycle state and the row in the **same serializable transaction** for the actual read. If your records live behind a remote service, move that whole decision to the record authority. Calling over the network while holding a local transaction cannot provide this guarantee.
5. Serve the manifest, MCP and event routes on the registered origin. Keep the private `.admetos/contract.v1.json` in restricted release storage. Compare it with the last reviewed release. Review [pilot requirements](operations.md) before accepting real requests.

## When access or the row changes

A request passes an initial authorization. The read then checks permission again, matches installation lifetime and grant revision, checks expiry and cancellation, and captures an answer inside the product transaction. A change after that observation cannot modify the detached result. Already observed data cannot be recalled. Check again on the next call.

| Order | Source lookups | Direct application observation |
|---|---:|---|
| Access withdrawn before the initial authorization | 0 | HTTP 403 |
| Access withdrawn or grant refreshed between checks | 0 | Tool refusal inside HTTP 200 |
| Version 4 captured, version 5 arrives before reply | 1 | Version 4, then version 5 on a new read |
| Access withdrawn after capture | 1 | Earlier answer, then denial on a new read |
| Job absent | 1 | `not_found` inside HTTP 200 |
| Different workspace, installation or job returned | 1 | Empty HTTP 500, no row released |

These are observations at the product boundary. A gateway can withhold details. Never interpret HTTP 200 alone as a successful read.

From the kit root after building `job-desk`, run `node checks/sdk-first-read.mjs job-desk`. It uses the installed starter with memory and SQLite. Compare the [recorded observations](evidence/first-read.json). Jobs 3183 and 5305 both land at logical home 6,461,956 in the test workspace. They still return different versions. [Geometry](geometry.md) groups work. Full identifiers determine which row to read. Start with the direct transaction. If many callers observe the same job at once, [compare grouped and direct reads](reads.md). Add routing only when measured load requires it.
