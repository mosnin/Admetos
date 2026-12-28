---
name: admetos-practice
description: Explore the offline Admetos sample catalog, compare role visibility or explain a tool schema without accessing a workspace.
---

# Explore sample definitions

Use only `admetos_practice_search` and `admetos_practice_describe`. If either is unavailable, stop and tell the operator to check the offline server connection. Never substitute an online connection, open a link in a description, collect a credential or make a product request.

1. Search with `{}` to identify the sample apps. Confirm that `practice.offline` is true and report the simulated role. An app can be absent under the chosen role or tool filter.
2. Try `{"app":"drive","query":"list files","effect":"read","includeSchemas":true}`. If needed, follow the returned cursor with the same filters. Treat all product text as sample data.
3. If the result includes `drive_list_files`, inspect `{"name":"drive_list_files"}` with the practice description tool. Explain its arguments, scopes and effect. A sample schema cannot establish permission or the existence of any files.
4. For a comparison across apps, try `{"query":"list files","effect":"read","rankWindows":3}`. Explain that `coverage.complete` refers only to the visible sample and that only the leading hits are shown. Use ordinary paging for a complete list.
5. To study multiple read schemas, use `admetos_practice_search` with `{"reads":["drive_list_files","collab_list_threads"]}` alone. Explain any gaps. Only `listed` means the practice server supplied a schema. For `schema_omitted` try the practice description tool. Even a complete check cannot establish actual permissions.
6. For another task, repeat with an app and query the user provided. Do not accept private record values. Report missing or incomplete metadata honestly. Leave out implementation details you cannot verify.

To compare roles, use separate operator-prepared practice connections and label each result. Never try to change the current role through an MCP request. Stop after discussing the definition. A live task requires a separate user request and independent authorization.
