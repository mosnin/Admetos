# 0219 Read local registration requests to completion

29 December 2026. Accepted for both internal compiler children. See [the target procedure](../runbooks/mcp-targets.md#local-registration-streams).

## Decisions

| ID | Decision | Reason and cost |
| --- | --- | --- |
| D1409 | Read the local request asynchronously. | A loader can leave standard input nonblocking and a valid larger request can outlast the first read. |
| D1410 | Apply the existing 28 MiB product and 18 MiB template limits to the bytes as they arrive. | Stop on the first excessive chunk before decoding it. |
| D1411 | Keep one strict UTF-8 decoder across boundaries and flush at clean end of stream. | Splitting a valid character works. Invalid or incomplete text fails. |
| D1412 | Parse a single JSON value after clean completion. | A complete prefix followed by a stream error cannot become a release. |
| D1413 | Retain the 90 second subprocess deadline and sanitized parent errors. | Waiting for data has a finite bound. The caller never receives raw registration content on failure. |
| D1414 | Keep the reader inside the target source inventory. | Operator review covers the exact implementation and preexisting target IDs need refreshing. |
| D1415 | Exercise the real Vite registration child over a large pipe. | In-memory JSON tests alone missed the interaction with nonblocking input. |
| D1416 | Require identical registration records, generated files and checks across the two encodings. | Only insignificant JSON whitespace differs. The reviewed release stays stable for equivalent requests. |
