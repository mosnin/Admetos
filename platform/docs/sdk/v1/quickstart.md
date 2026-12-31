# Build an application

[Architecture](README.md) · [Application protocol](protocol.md) · [Operations](operations.md)

For one tool on existing data, [start with a read](first-read.md). For an application that owns changes, build Field Notes. A person reads a workspace note. An authorized agent can edit it. Both use the same manifest and typed tools. Each caller can read evidence of their own save after a lost reply.

## 1. Run it outside the repository

**From a prepared kit**, [create your own project](project.md) without installing either sample. To follow the Field Notes example unchanged, start with [the kit instructions](kit.md).

**From source**, use a current Node 22 or 24 installation with npm, Bash, pnpm 10.28.0 and Python 3.11+ with `venv`. Start at the repository root. Choose a fresh directory outside the pnpm workspace.

```sh
cd platform
pnpm install --frozen-lockfile
pnpm sdk:kit ../../admetos-kit
cd ../../admetos-kit
node verify.mjs
cd field-notes
npm ci --offline --ignore-scripts --no-fund --no-audit
npm test
```

The kit builds all three packages, checks their API and wire schemas, packs them and runs the installed generator. Building the kit requires the pinned third-party packages from npm or a populated cache. Their archives are checked against the workspace lockfile and included in `packs/vendor/` with licences. The supplied Field Notes sample has a lockfile and relative `file:` dependencies on its sibling `packs/`. It installs and runs offline. Move the parent directory as a unit.

The kit also builds a Python caller from source using the pinned wheels in `python/requirements-build.txt`. Make them available through your package index or an offline wheel directory. The [Python example](python.md) runs with the resulting wheel and no third-party runtime dependencies. A TypeScript consumer of a prepared kit needs only Node and npm.

The test prints `One saved note, one receipt and one event.` The local issuer supplies app tokens for a person and an agent. The second identical save returns the first receipt. A test bus records one notification. The suite runs the real handlers against signed deliveries, removal, role changes and erasure. It also drives a scheduled publisher through controlled outages, rejection and redrive. The 422 and 503 log records are intentional fixtures. The final manifest check reads `dist/admetos-app.json`.

Run `npm run demo:web` to [sign in on the web](web.md) with an offline issuer. A person chooses a reading preference in one browser and sees the choice in a second. The example checks local sign-out and a signed end notice from Accounts.

To [try the app interactively](local.md), run `npm run dev`. Use `/schema get` and try the example read. Start again with `npm run dev -- --edit` for a writable test workspace. An MCP host can launch `node dev.mjs --stdio` after the build.

Run `npm run demo:agent` to block an unreviewed edit and a late model reply, lose a successful save response and reconcile after reopening a private SQLite file. The second edit waits for a simulated workspace decision. A separate host can [continue the held change](approvals.md) with a fresh review. The script uses the SDK client, host, service and record store with a local gateway fixture. It needs no external model or credential.

Run `npm run test:owners` to exercise five notes on one physical writer, subdivide it, reopen the files and verify original receipts and events. The same exercise [copies the notes to a fresh workspace](portability.md). Their values and versions travel together. Each principal needs a new admission. [Physical owners](owners.md) covers the file and recovery requirements. Try `npm run test:ranges` to divide two records at one home, recover the original person and agent receipts and route a new note. The same example [returns to one fresh writer](contraction.md) and replays all three edits. [Split a busy home](ranges.md) walks through the planning and admission APIs.

For a local trial with an MCP client that uses `2026-07-28`, launch `node dev.mjs --stdio --modern`. See [MCP revisions](mcp.md) for selection and cancellation behavior.

Run `npm run demo:graph` to try the separate [two-product example](shared.md). The host selects a public task, the model fixture proposes text and the note app shares a card with a link. The ordinary starter keeps the narrower manifest.

Run `npm run demo:webhook` to [set up a receiver](registration.md) and inspect its state after an interrupted activation. The app saves a private key before enabling delivery. The test simulates the Events service.

Run `npm run demo:worker` to [consume task completions](consumers.md) with a durable worker. A simulated Events connection loses an acknowledgement. Reopening the SQLite file keeps the original count. The example also shows how to withdraw local approval.

## 2. Make the contract yours

The generated project imports `defineApp` from `@admetos/sdk/app` and `* as z` from `zod`. Keep the namespace import when bundling for a browser. It lets the measured build omit unrelated translations. The SDK still exports `z` for compatibility. [See the bundle measurements](verification.md).

From the extracted kit root, generate a portable project. The destination must be new. Stop on errors.

```sh
node create.mjs ../team-log --id team-log --origin https://log.example.org
cd ../team-log
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

This command defaults to `--template notes`. Use `--template read` to generate the smaller Job Desk application. Pick a non-reserved lowercase slug, an HTTPS origin you control and a new directory. The generator writes files without installing, registering or publishing anything. Keep the six local archives in `vendor/` with your app. [Review the generated files](project.md) to share packages, use an approved registry or create a project from an agent host.

| File in the generated application | First change |
|---|---|
| `src/contract.ts` | Replace the example object, title, publisher, URLs and scope set. Name one required target argument for every routed tool. |
| `src/server.ts` | Implement `permit` with your current product permissions. Bind a durable store and a secret lookup. Enroll only verified users or agents. |
| `src/web.ts` | Bind the server-rendered site to the same current access policy and protected owner. Replace the example preference with a permitted local action. |
| `src/local-web.ts` · `web-demo.mjs` | Keep synthetic sign-in, identities, automatic consent and test enrollment offline. |
| `src/client.ts` | Use typed gateway calls. Keep the caller's store private and stable for a workflow. |
| `src/agent.ts` | Review the host's rule for one exact agent edit, including the target, version, content and operation id. |
| `src/smoke.ts` | Keep the in-process issuer, synthetic enrollment and test permissions in the test harness. Adapt each conformance rule to the resulting app. |
| `src/local.ts` · `dev.mjs` | Set test agent scopes and local policy. Inspect named tools from the terminal or through an MCP client. |
| `webhook-demo.mjs` | Replace the fixture vault with a shared private store and the simulated Events connection with a trusted machine credential. |
| `agent-demo.mjs` · `owners.mjs` | Keep these offline fixtures out of production. Adapt the expected outcomes when changing the product contract. |
| `manifest.mjs` | Run `npm run build` after each change. Deploy only the discovery file `dist/admetos-app.json`. Protect the unfiltered `.admetos/contract.v1.json` as a private build artifact. |

To add a field such as a title, change the strict `Note` schema, the client that constructs it and the fixtures together. Supply a storage migration if data already exists. Changing a field from optional to required can break a previously accepted caller. Use [the compatibility rules](versions.md).

### Review the next build

Save the reviewed contract from a trusted build in private release storage. Start the next build in a clean directory and supply the previous file at `../reviewed-v1.json`. Keep the baseline outside the candidate's control.

```sh
npm run build
npx --no-install admetos-conformance --compare ../reviewed-v1.json .admetos/contract.v1.json
```

The command returns 0 for identical declarations, 1 on any change and 2 for invalid inputs. Append `--json` for separate upgrade and rollback results. A change to agent access can leave the workspace policy digest untouched. Review the actual installation and run the old client against the new handlers before promoting a change.

## 3. Call tools as a person or an agent

The following TypeScript blocks are checked together in the generated project's `src/` directory. In a running app these entry points belong on the server. Your authenticated host supplies the workspace slug, caller identity, private store and token provider. The gateway token must be for that caller and workspace. Keep it out of tool inputs and model context.

```ts
import { connectGateway } from "@admetos/sdk/gateway";
import { formatUrn } from "@admetos/contracts";
import { notes } from "./contract.js";
import { saveNote, recoverNote, type Caller } from "./client.js";

export async function notebook(
  slug: string, caller: Caller,
  token: (signal: AbortSignal) => Promise<string>,
) {
  const client = await connectGateway({ slug, token, mode: "all" });
  const urn = (id: string) => formatUrn(notes.manifest.id, "note", id);
  return {
    read: (id: string) => client.call(notes, "get", { urn: urn(id) }),
    save: (id: string, text: string, requestId: string) =>
      saveNote(client, caller, urn(id), text, requestId),
    check: (id: string, requestId: string) =>
      recoverNote(client, caller, urn(id), requestId),
  };
}
```

Create a fresh opaque request id once per decision, for example with `crypto.randomUUID()`. Save it in the workflow **before** calling `save`. After a restart, reconstruct `notebook` with the same caller and durable store and call `check` with the original note and request id.

```ts
export async function inspectSave(
  book: Awaited<ReturnType<typeof notebook>>,
  noteId: string,
  originalRequestId: string,
) {
  const result = await book.check(noteId, originalRequestId);
  if (result.kind === "unknown") return "No local request record";
  if (result.evidence?.kind === "match") {
    return "Saved version " + result.evidence.receipt.version;
  }
  if (result.attempt.approval) return "Review the approval status";
  return "Outcome unresolved";
}
```

A match concerns a historical commit. Read the current version separately. For new writes, handle every outcome described in [the protocol](protocol.md). For an installed product, [search within that app](discovery.md) by id. Reserve `client.tools()` on `mode: "all"` for a full workspace inventory. Always treat tool content as data. Preserve the `untrusted` label when using returned data in another call.

### Prepare an edit with a limited receipt lifetime

The default retains record evidence. If the app has an approved retention period, an authenticated host can pass `{ urn, prepare: true }` to `get`. Store the returned `operationKey` privately with the caller, current `version` and exact approved value. Use that key as `save.requestId` only for this intention. The prepared key remains bound to that original record position. If an edit fails or the reply is missing, reconcile first. Never generate a replacement automatically. See [the binding](protocol.md) and [maintenance rules](operations.md).

### Give an agent one specific job

If the job only needs a status, follow [one agent read](residents.md). The host chooses the target and checks it before the model sees a single field. This chapter continues with a read and a separate proposed change.

For an independent agent use `openAgentTurn` from `@admetos/sdk/agent`. The example wrapper `openNoteTurn` restricts that agent to a preselected note and one exact edit. The trusted host supplies the authorized fields from its own workflow. A model can suggest content for review, but it cannot choose the host's permission rule. Configure a provider for short-lived agent tokens whose audience is `urn:admetos:mcp`. Use the workspace id, slug and agent id that were provisioned. No person token, app token or gateway access key is accepted by this interface.

```ts
import { openNoteTurn } from "./agent.js";

export async function runReviewedEdit(
  host: Parameters<typeof openNoteTurn>[0],
  edit: Parameters<typeof openNoteTurn>[1],
) {
  const turn = await openNoteTurn(host, edit);
  try {
    const read = await turn.read("get", { urn: edit.urn });
    if (read.kind !== "result") return { kind: "stopped", read } as const;
    if (read.value.version !== edit.version) return { kind: "review_again" } as const;
    return await turn.submit("save", edit, {
      expectedVersion: edit.version, idempotencyKey: edit.requestId,
    });
  } finally {
    turn.close();
  }
}
```

The host needs an agent-private persistent `store`, `token(signal)`, `orgId`, `slug`, `agentId` and `durationMs`. Include `untrusted` whenever previous inputs such as external text or memory already carry a label. Set `catalogCheck: "page"` to require a [match on one page](discovery.md) before a turn on a gateway that supports it. Keep the request id across interruptions. After an uncertain result use `recoverNote` with the same trusted caller scope and store. Read [the agent protocol](protocol.md) before delegating a tool.

### Let a model propose text

Use `openModelTurn` to give a provider one choice at a time. The generated `openNoteModel` keeps the selected note, version and operation key private. It exposes only the note value on a read and accepts only replacement content on a draft. The last parameter is the trusted host's synchronous decision on that text. A provider receives a description and JSON Schema for each offered tool, including a required `step` field. It returns the complete list of decoded calls. Only a successful read yields a message for the model.

```ts
import { openNoteModel } from "./agent.js";
import type { ModelOffer } from "@admetos/sdk/agent";

type Provider = (request: {
  tools: ModelOffer["tools"];
  signal: AbortSignal;
  previous?: { calls: unknown; message: { role: "tool"; toolCallId: string; content: string } };
}) => Promise<unknown>;

export async function proposeEdit(
  [host, selected, review]: Parameters<typeof openNoteModel>,
  provider: Provider,
) {
  const turn = await openNoteModel(host, selected, review);
  try {
    const first = turn.offer(["get"]);
    const calls = await provider({ tools: first.tools, signal: turn.signal });
    const read = await first.respond(calls);
    if (read.kind !== "read") return read;
    const next = turn.offer(["save"]);
    const draft = await provider({
      tools: next.tools, signal: turn.signal,
      previous: { calls, message: read.message },
    });
    return await next.respond(draft);
  } finally {
    turn.close();
  }
}
```

Implement `provider` with the host's model adapter. Return an array of `{ id, name, arguments }` with a decoded object for `arguments`. Preserve the exact step reference from the model response. Never insert a missing one. An empty list stops. Keep the returned write result with the host, even if the provider asks for a receipt. Call `recoverNote` independently when the outcome is uncertain. See the runnable `agent-demo.mjs` and the [model step rules](protocol.md).

### Compare the same declarations from TypeScript

Use this in build tooling with the `notes` import above. Keep the application contract out of public routes and model context. See [release review](versions.md) for the precise scope of each result.

```ts
import {
  captureAppContract, compareAppContracts, readAppContract,
} from "@admetos/conformance/review";

export async function reviewRelease(previous: string) {
  return compareAppContracts(readAppContract(previous), captureAppContract(notes));
}
```

## 4. Connect a host

```ts
import { sqliteStore, type SQLiteConnection } from "@admetos/sdk/storage";
import { createService, type Host } from "./server.js";

export function hostedNotes(connection: SQLiteConnection, settings: Omit<Host, "store">) {
  const store = sqliteStore(connection);
  const service = createService({ ...settings, store });
  return { store, fetch: service.fetch };
}
```

Pass a dedicated `node:sqlite` `DatabaseSync` or compatible connection. A Worker can instead create `durableObjectStore(state.storage)` inside a SQLite-backed Durable Object. Place a network boundary **before** entering a transaction. Set HTTPS routing to preserve the manifest's exact scheme, host, path and query. Forward only the declared endpoints.

- Serve `GET /.well-known/admetos-app.json` and the declared MCP POST at the app host. Field Notes also routes its HTTPS webhook there.
- Protect the credential provider and the operations that install, enroll and authorize agents. Verify origin, audience and workspace throughout. Keep agent scopes narrow and opt in only the tools an agent should see.
- Run one bounded outbox drain and one bounded `registry.eraseReceipts` step per scheduled owner. Arrange another wake when work remains. Ongoing reconciliation and revocations are required even for quiet owners.
- Supply an authorized secret lookup for every subscription. Bind the exact filter, workspace and current installation lifetime. A secret from an older installation cannot establish a new one.

## 5. Add Sign in with Admetos for a web UI

For a new site, mount the six [generated web routes](web.md). `createWebsite` uses the `@admetos/sdk/web` session owner for a confidential client, a short server session, same-origin changes, expiry and signed logout. Connect the current permission lookup, HTTPS origin, client settings and a durable scheduler before a pilot.

If the product already manages its own sessions and logout, use the existing callback interface below.

```ts
import { signIn } from "@admetos/sdk/signin";
import type { AtomicStore } from "@admetos/sdk/storage";

export function webLogin(store: AtomicStore, clientId: string, clientSecret: string) {
  return signIn({
    manifest: notes.manifest, store, clientId, clientSecret,
    redirectUri: notes.manifest.auth.redirectUris[0]!,
    scopes: ["openid"],
  });
}
```

Return `await login.begin({ expectedOrgId })` from the login route. Choose the expected org from your trusted context, or omit it when workspace choice is open. At the exact callback use `await login.finish(request)`. Verify current access before creating an application session. Issue an opaque server session id and return `login.clearCookie` as a separate `Set-Cookie` header. Avoid logging headers or callback queries. Keep identity data, tokens and the PKCE verifier on the server. The application owns expiration, local sign-out and back-channel logout when it uses this lower-level interface. Use the existing `/auth` port for native flows.

## 6. Pilot an installation

Registration and installation remain separate operations. A platform operator can review the manifest at Accounts `/operator/apps`. Store the issued client secret in the backend's secret manager. A workspace owner or admin installs at `/install?app=<id>`. Obtain and validate the installation and membership data through an authorized channel before running privileged enrollment. Check the gateway catalog as a person and a permitted agent, then revoke each one and verify denial.

On a later release, an error after publication can leave the new tool policy active. Check the [operator audit and recovery steps](operations.md) before resubmitting a registration or rotating a secret. A wider grant still needs separate workspace approval.

The current kit is an offline preview. An external listing still needs a reviewed domain, real OAuth handling, product access rules, subscriptions, data rights, monitoring and capacity tests. Follow [the pilot checklist](operations.md).
