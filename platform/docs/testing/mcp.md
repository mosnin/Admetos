# Testing MCP servers

Every product in the ecosystem that serves MCP runs the same check, built on [MCPJam](https://www.mcpjam.com). It runs in the repository's normal test run: offline, deterministic, no LLM key, no account. The harness is `platform/packages/mcp-check` (`@admetos/mcp-check`); other repositories vendor its one file.

## What the check does

`runMcpCheck` connects through MCPJam's SDK and leaves one result per rule.

| Rule | What passes |
| --- | --- |
| `initialize` | The handshake completes and the server declares `tools`. |
| `tools/list` | At least one tool, every page, no name twice. |
| `read-tool.<name>` | Every read tool is called once with its fixture and answers without a protocol error or `isError`. A read is a tool the manifest declares `effect: "read"` (`readToolsFromManifest`), or else one annotated `readOnlyHint`. A read with required arguments and no fixture fails. |
| `surface.snapshot` | The tool surface equals the committed snapshot: MCPJam's stable snapshot (names, descriptions, input and output schemas, resources, prompts, capabilities) plus each tool's annotations, plus a SHA-256 and the length of the server's `instructions` (never the text), so a change to the instructions fails the check. |
| `auth.missing-token-401` | A request with no token gets 401 with a `Bearer` challenge. |
| `auth.invalid-token-401` | A token that is not one gets 401. |
| `auth.forbidden-403` | A valid token the server must refuse gets 403: one without the scope the request needs, or, where the server's line is the org (the gateway), another org's. |
| `protocol.<check>` | MCPJam's protocol conformance suite (`MCPConformanceTest`): handshake, ping, `tools-input-schemas-valid` (every input schema is valid JSON Schema), invalid methods, content types, notifications, sessions, the wire schema. HTTP only. |
| `oauth.<step>` | For servers that do OAuth: MCPJam's OAuth conformance flow (`OAuthConformanceTest`), from the 401 through protected resource metadata, the authorization server's metadata, registration, PKCE and the code to a call with the token. |

The manifest side is not repeated here. The conformance kit already holds a product's tools against its manifest (`policy.tools-declared`, `policy.declarations-match-tools`, `policy.irreversible-declared`); a product that has a manifest runs those rules too, against the same `tools/list`. Together: a tool added without a declaration fails the kit, and a tool added or changed without updating the snapshot fails this check.

## The clients people connect with

The conformance kit replays what each major client does when a person adds an endpoint as a remote connector (ADR 0058): Claude, Claude Code, ChatGPT (on its stable callback, on its per-connector callback, and naming itself by a client ID metadata document), Grok (a pasted `Authorization` value: `token(profile)` returns `Bearer <token>` for it), a browser client and a client of the handshake-free revision, one rule each (`clients.claude` and the rest, `CLIENT_PROFILE_RULES`), with the adapter `mcpEndpoint`. A product whose endpoint people connect to directly supplies it; one reached only through the gateway names `CLIENT_PROFILE_RULES` not applicable. `checkMcpClient(profile, endpoint)` runs one profile in a test of its own. The gateway's own matrix, against the real Accounts and gateway with registration, PKCE and the consent page in the loop, is `platform/e2e/test/mcp-clients.test.ts`; there Grok uses an MCP access key minted on the console (ADR 0059).

### Verify ChatGPT client registration

The [OpenAI authentication guide](https://developers.openai.com/plugins/build/auth) describes how to negotiate methods with a client ID metadata document. The [ChatGPT document](https://chatgpt.com/oauth/client.json) lists both `none` and `private_key_jwt`. The older single field prefers `private_key_jwt`. Accounts advertises the methods its registrations use. First-party web applications still use client secrets. For this public client Accounts supports `none` with PKCE. It accepts a list containing `none`, rejects malformed or incompatible lists and consults the old field only when there is no list. Client metadata cannot expand workspace permissions, skip consent or enable other grant types.

The offline test in `e2e/test/mcp-clients.test.ts` supplies the document at that stable address. From `platform/e2e` run `pnpm exec vitest run test/mcp-clients.test.ts` to check the authorization code, workspace routing, tool discovery and invocation. The Accounts tests in `apps/accounts/test/cimd.test.ts` also check cache revalidation and refusal. Verify a real connection in an approved test workspace separately.

## Adding it to a product

1. Vendor the harness, from an Admetos checkout: `node platform/packages/mcp-check/vendor.mjs <repo>/tests/support/mcp-check.ts`. It imports only `@mcpjam/sdk` and needs no Node types, so it typechecks in Worker, Next and Node projects alike. `--check` compares a copy with its source.
2. Add `@mcpjam/sdk` (pinned, `12.2.0`) as a dev dependency.
3. Write one test that serves the real MCP handler in process (a Worker's `fetch`, a Next route's `POST`, an Express app behind a fetch adapter) or starts a stdio server, with fakes only at the edges (the database in its mock mode, the issuer's keys from the conformance kit's mock issuer):

```ts
const report = await runMcpCheck({
  name: "operate",
  target: { url: "https://operate.test/api/mcp", fetch: handler, token },
  readTools: readToolsFromManifest(manifest),
  fixtures: { get_task: { id: "tsk_1" } },
  snapshot: { path: new URL("./mcp-surface.json", import.meta.url).pathname },
  auth: { forbidden: { token: readOnlyToken, why: "a token without context:write", method: "tools/call", params: { name: "create_task", arguments: { title: "x" } } } },
});
expect(report.failures, formatMcpCheck(report)).toEqual([]);
```

4. Add a script: `"mcp:check": "MCP_CHECK_VERBOSE=1 vitest run <that test>"`. It prints every rule, not only the failures.
5. Run it once with `MCP_CHECK_UPDATE=1` and commit the snapshot. In CI a missing snapshot fails.

A rule that cannot apply says why in the options (`auth.notApplicable`, `skipCalls`, `toolErrorsExpected`, `protocol.allowFailures`); nothing is skipped silently.

## Updating the snapshot

A change to the tool surface fails `surface.snapshot` with what changed. When the change is on purpose, run `MCP_CHECK_UPDATE=1 pnpm mcp:check` (or the repository's equivalent) and commit the snapshot with the change, so review sees the surface move. `npx @mcpjam/cli@7.1.0 server diff --left <old> --right <new>` reads the same files.

## Opening the inspector

To poke at a server by hand, start it locally and open MCPJam's inspector: `npx @mcpjam/inspector@latest`, then connect to the local URL (the gateway: `pnpm --filter @admetos/mcp dev`, then `http://localhost:8787/<slug>` with a gateway token).

## Evals (optional, never in default CI)

`runMcpEvals` asks a model which tool it would pick for each prompt (the tool is stubbed, not run) and returns each case's accuracy. It runs only with `MCP_EVALS=1`, `MCP_EVAL_MODEL` (`provider/model`, for example `anthropic/<model>`) and `MCP_EVAL_API_KEY`; without them the eval tests pass without calling anything. To run them in CI, add a separate, manually dispatched job with the key as a secret.

## MCPJam, offline and with keys

| Package | Offline, no key | Needs a key or account | Telemetry |
| --- | --- | --- | --- |
| `@mcpjam/sdk` (used here) | `MCPClientManager` (stdio and HTTP, with an injectable `fetch`), the protocol, OAuth, Apps, Tasks and Events conformance suites, server snapshots and diffs, `runServerDoctor` | `HostRunner`, `EvalTest`, `EvalSuite`: a provider key, or an MCPJam key for `mcpjam/` models; uploading results to MCPJam Cloud | Anonymous events for evals, conformance runs and doctor runs. Off with `DO_NOT_TRACK=1` or `MCPJAM_TELEMETRY_DISABLED=1`; the harness sets both before it runs. |
| `@mcpjam/cli` | `server probe/doctor/export/diff`, `tools`, `protocol conformance`, `oauth conformance` against a running server | `mcpjam test` with a model, `mcpjam cloud` | Anonymous command events, on by default. Off with `--no-telemetry`, `mcpjam telemetry disable`, or the same two variables. |
| `@mcpjam/inspector` | The UI against any local server | The chat playground (MCPJam's hosted models or your key) | Ships PostHog and Sentry clients; it is a person's tool, not used in CI. |
| `@mcpjam/vitest` | Not used: it runs hosted eval suites (`MCPJAM_API_KEY`) and declares vitest `>=3.2 <4`, while the platform runs vitest 5. | | |

The check never needs the CLI: everything it runs comes from the SDK in process. CI sets `DO_NOT_TRACK=1` as well, for anything else that reads it.
