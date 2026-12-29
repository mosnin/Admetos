# 0212 Generate a private read Worker with D1

29 December 2026. Accepted for the [optional Worker starter](../specs/mcp-worker-starter.md). The gateway and installation registries remain under the release owner's control.

A product owner could already run a typed Node example. Independent D1 deployments also need a Worker entry point, database access discipline and a reproducible way to check the compiled handler. A local example should exercise those conditions without publishing a service or creating a grant.

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1289 | Add an explicit `--init-mcp-worker` command to conformance. | Choose the runtime before creating files. Keep the ordinary and SQLite paths compatible. |
| D1290 | Reuse the slug and destination checks and require a distinct HTTPS issuer. | Separate relying service and authority. Only canonical origins on the ordinary HTTPS port are accepted. |
| D1291 | Write private, exclusive files in a new directory. | Refuse overwrite or installation. Use a trusted parent and verify file permissions on the target system. |
| D1292 | Start with no public routes, development URL, preview, live D1 ID or deployment action. | Operators need explicit control of the data plane and ingress. Validate the real deployed settings separately. |
| D1293 | Allow one untrusted person read with `context:read`, fixed arguments and a one-use ticket. | Limit scope and exercise all admission checks. Adding roles, clients or actions needs a fresh review. |
| D1294 | Share one authority query, typed definition and projection with the SQLite starter. | Two executions of the same policy serve as checks. The adapter must handle asynchronous results. |
| D1295 | Bind the Worker to the reviewed issuer in code and require a matching environment value. | An incorrect environment must stop requests. A change requires a fresh build. |
| D1296 | Request only public signing keys, with bounded time and size and no redirects. | The product requires no gateway exchange capability. The normal issuer retirement window still applies. |
| D1297 | Share verified key material and schema construction within each isolate. | Avoid work on repeat requests. Per-request grants, authorization, data and sessions stay separate. |
| D1298 | Start every read decision on the D1 primary. | A link can change between checks. The cost includes primary latency. |
| D1299 | Reject conflicting grant insertions before replacement and keep tombstones. | Never depend on a connection's recursive trigger setting for identity retention. The writer must manage inactive rows. |
| D1300 | Use one shared D1 writer for the SDK's durable ticket ledger in the example. | Every replica must see spent tickets. Operators must protect that database and its recovery procedure. |
| D1301 | Authorize before redemption and recheck access in the record query. | Unauthorized records remain unopened. Loss after admission can withhold data and consume a ticket. |
| D1302 | Use no-store replies and omit details from unexpected failures. | Avoid retaining data or returning stack traces. Real operators need separate sanitized service monitoring. |
| D1303 | Ship standalone SQLite-backed D1 interface tests and verify the packed CLI. | An owner can validate the starter offline. These tests cannot demonstrate actual Worker execution. |
| D1304 | Compile the newly generated project in a temporary directory and run the resulting module under workerd. | Detect configuration, module, D1 and Worker-specific failures. CI adds a local build. |
| D1305 | Compete two copies, test two withdrawals and use a fresh instance for spent credentials. | Separate issuer, product and delivery outcomes. A replacement isolate checks persistence beyond process memory. |
| D1306 | Document the subject model, live authorization requirement and organization-owned launch checks in the skill. | Test fixtures grant no authority to ship, populate data or alter an existing application. |

See [the compiled checks](../testing/mcp-evidence.md#private-worker-starter) and [mixed workspace rehearsal](../testing/mcp-workspace.md). Verify the owner-specific query, writer, bindings, latency and recovery path independently before opening traffic.
