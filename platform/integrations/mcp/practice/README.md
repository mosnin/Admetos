# Try Admetos discovery offline

Explore the release definitions on a trusted workstation with Node.js 22 or later. This program uses the gateway's actual search, description, visibility and definition checks. The workspace, actor, installation, issuer and product listings are local fixtures. It cannot fetch records, carry out changes, check an operation, authorize a host or test a deployment.

Verify the archive against the operator's independent digest, then use `sha256sum -c SHA256SUMS` where available. Treat the catalog as internal release material. A connected AI host may send the tool results to its model provider. Only connect it to a host permitted to receive this material. Do not enter real customer names, record identifiers or credentials.

## Start with one definition

```sh
node admetos-practice.mjs --role member --tool drive_list_files --summary
```

The command prints the simulated selection and exits. For a stdio host, use the absolute path on its machine. Do not set an access key. If the host already has other servers, merge this entry carefully. Use a separate test profile with no live integrations.

```json
{
  "mcpServers": {
    "admetos-practice": {
      "command": "node",
      "args": ["/absolute/path/to/admetos-practice.mjs", "--role", "member", "--reads"]
    }
  }
}
```

Try asking the agent to use only the practice tools to explain what inputs the Drive file list accepts. The agent should show the simulated role, explain the schema and stop. It cannot list actual files. The included `SKILL.md` is optional. Install it in a directory named `admetos-practice` in your host's skill search path. Keep the production skills separate.

To inspect several definitions, call `admetos_practice_search` with `{"reads":["drive_list_files","collab_list_threads"]}` alone. Each name has a slot. Look for `listed`, `schema_omitted` or `unavailable`. The one-tool setup above deliberately makes the second read unavailable. Neither the discovery method nor the practice server can open a record.

## Compare the selections

- `--role member` is the default. Other choices are `admin`, `owner` and `agent`. The program applies the declared scope ceiling and role eligibility. Real installations, scopes, links, records and policies can narrow that set.
- `--reads` restricts **definitions** to the read effect. Without it you can study definitions for other effects. There is no dispatcher for any product operation.
- Repeat `--tool` with one exact canonical name each time. The names must be eligible under the selected role and filter. An empty, duplicate, unknown or unavailable name stops startup. These switches are for local study. Anyone with a copy of the file can inspect the entire embedded catalog.
- `--summary` reports counts without opening a transport. Without it the process serves newline-delimited MCP on stdin and stdout. Disconnect to stop. Change roles by starting a fresh process.
- `snapshot.json` identifies the exact reviewed source releases used by the builder. A source review cannot certify a live deployment.

## Rebuild

From the Admetos repository's `platform` directory, install the frozen dependencies and run `pnpm mcp:practice --out /tmp/admetos-practice`. Use a new directory. The build reads the eight local listing renderers and corresponding registration and listing pins. It refuses to package mismatched definitions. No private product worksheet or external service is needed. The resulting program runs without the repository or npm dependencies.
