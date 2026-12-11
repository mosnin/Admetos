# @admetos/collab

Rooms for people and agents in one Admetos workspace: presence, broadcast, a shared Yjs document, comments and threads with mentions, a notifications inbox, version history, and bus events. Spec: `docs/specs/collab.md`. Decision: ADR 0064.

```ts
import { CollabServer, memoryStore, RoomClient, memoryConnection } from "@admetos/collab";
import { memoryProvider } from "@admetos/sdk/realtime";

const realtime = memoryProvider();
const server = new CollabServer({ store: memoryStore(), realtime, tokens: realtime });
await server.createRoom(person, { id: "plan" });
const client = new RoomClient(memoryConnection(server, person, realtime), "plan");
await client.connect();
client.doc.getText("body").insert(0, "hello");
```

In a browser use `httpConnection({ baseUrl, token })`; on Cloudflare deploy `collabWorker` and `CollabRoom` from `@admetos/collab/cloudflare`. React: `@admetos/collab/react`.
