# Try a local agent

[Architecture](README.md) · [Build an application](quickstart.md) · [Protocol](protocol.md)

Use an ordinary terminal or an MCP client to call the same compiled handlers that serve Field Notes. Everything in this exercise belongs to one disposable workspace. It runs without a port, a model service, workspace credentials or a durable store. Use synthetic text.

## Type a call

From `field-notes/` after [installing the kit](kit.md), run the following command.

```sh
npm run dev
```

You are using a simulated agent. Its default permissions allow `get` and `receipt`. Type one line at a time.

```text
/tools
/schema get
get {"urn":"urn:admetos:field-notes:note:welcome"}
/quit
```

An empty note has version zero and a null value. `/schema get` prints the description, inputs, output schema, annotations and public tool metadata. If a page has a cursor, `/tools <cursor>` retrieves the next page. Use `/help` for example calls in the current project. The terminal prints the correct record name for a new app id.

## Make a change

Start a new session with local edits enabled.

```sh
npm run dev -- --edit
```

Try this sequence. The second save is intentionally identical to the first.

```text
get {"urn":"urn:admetos:field-notes:note:welcome"}
save {"urn":"urn:admetos:field-notes:note:welcome","version":0,"requestId":"first","value":{"text":"A field observation"}}
save {"urn":"urn:admetos:field-notes:note:welcome","version":0,"requestId":"first","value":{"text":"A field observation"}}
receipt {"urn":"urn:admetos:field-notes:note:welcome","requestId":"first"}
get {"urn":"urn:admetos:field-notes:note:welcome"}
```

Both results and the lookup have the same receipt id. The record is still at version one. Repeat the save with changed text and the old request id to see `conflict`. Use a fresh id but keep version zero to see `precondition_failed`. Read the current value and decide what to keep before making a different edit at version one. Never generalize this deliberate replay to an arbitrary tool.

Close the terminal with `/quit`. A new process starts empty. Neither an empty note in a new process nor a lost connection tells you what an earlier process committed. A live host needs durable records, caller evidence, authorization and the [reconciliation procedure](protocol.md).

## Connect an MCP client

Build first with `npm run build`. Configure a trusted client to run `node` with the **absolute path** to `dev.mjs` and the argument `--stdio`. Use its command and argument settings if its configuration format differs from this example.

```json
{
  "mcpServers": {
    "field-notes-local": {
      "command": "node",
      "args": ["/absolute/path/to/field-notes/dev.mjs", "--stdio"]
    }
  }
}
```

The client owns the subprocess. Invoke Node directly. npm can write build messages to stdout, which is reserved for MCP. Append `"--edit"` only for a new, deliberately writable test session. A client cannot change the mode by sending a message. A development host that opens multiple subprocesses creates multiple independent workspaces. The server itself makes no model request. A connected client may send tool content to its provider.

For the first call, ask the client to read the sample note named in the initialization instructions. A direct app advertises `get`. A real workspace gateway exposes the app through [workspace discovery](discovery.md) and enforces the workspace's policy. This pipe has no gateway approval, cross-product action, bus publisher or login. The local service still verifies its own test issuer, scopes, live agent enrollment and product permission on each use.

If a client requires MCP 2026-07-28, append `"--modern"` to the arguments. The host then accepts either protocol. A pinned client can start with discovery, listing or a direct call. See [MCP revisions](mcp.md) for the client matrix, byte costs and limits.

## Adapt the starter

- `dev.mjs` handles command-line options and the interactive client. `src/local.ts` chooses a scope set at process startup, installs the synthetic workspace and admits the single test agent into the local registry.
- `serveStdioAgent` from `@admetos/conformance/stdio` supplies an isolated issuer, verifier and bounded memory store to the application's `open` callback. Provide `app` and an explicit, nonempty subset of its agent scopes. Use the host's store and verifier to mount an SDK service with test-only authorization. The host code is trusted. It runs with local process privileges. Keep all network adapters, paid actions and real credentials out of it.
- `StdioChannel.input` yields byte arrays. `write` receives one complete JSON-RPC line and must finish or reject before the next command runs. A failed write terminates the session. There is no background retry. The default process reads one message at a time. The opted-in process can look ahead up to eight frames for cancellation while one handler executes. Its queue, retained objects and one input read have additional memory costs. The app's own request deadline still applies.

### Session limits

| Boundary | Behavior |
|---|---|
| Initialization | On the default protocol negotiate one revision. Send `notifications/initialized` before tools. Ping is allowed earlier. |
| Input | UTF-8 with LF or CRLF. A frame can occupy 256 KiB before the terminator. Truncated final input is discarded. Excess bytes are discarded through the next LF. |
| Output | The adapter reads at most 1 MiB of an app reply. Initialization may add up to 4,096 bytes of plain instructions before JSON escaping. |
| Identifiers | A string of up to 256 UTF-16 units or a safe integer, unique per request on the default protocol and per outstanding request on the per-message protocol. Start a new session after 4,096 requests. A tool operation key has its own lifetime. |
| Data | The default store holds at most 10,000 rows and 16 MiB of encoded keys, values and schedule names. Object and runtime overhead is additional. Restarting discards the store. |

The buffer for a partial message holds 256 KiB plus one possible CR. I/O buffers, the current supplied chunk, decoded objects, bounded request id set and application state have their own costs. These bounds describe the MCP transport. A terminal is for trusted developer input.

Run `node checks/sdk-local.mjs field-notes` from the installed kit root to exercise the terminal and pipe. For compatibility results see the [client verification record](verification.md).
