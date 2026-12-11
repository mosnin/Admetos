import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { RoomClient, memoryConnection } from "../src/client.js";
import { Composer, InboxList, RoomClientProvider, Thread, useOthers, useStatus, useStorage } from "../src/react.js";
import { ada, bo, setup } from "./helpers.js";

function Status() {
  const status = useStatus();
  const others = useOthers();
  const title = useStorage((doc) => doc.getMap("meta").get("title") as string | undefined);
  return (
    <p>
      {status} {others.length} {title}
    </p>
  );
}

describe("react bindings", () => {
  it("render the room's state and unstyled thread, composer and inbox", async () => {
    const { server, realtime } = setup();
    await server.createRoom(ada, { id: "x" });
    const other = new RoomClient(memoryConnection(server, bo, realtime), "x", { heartbeatMs: 0 });
    await other.connect();
    const client = new RoomClient(memoryConnection(server, ada, realtime), "x", { heartbeatMs: 0 });
    await client.connect();
    client.doc.getMap("meta").set("title", "Plan");
    const t = await server.createThread(bo, "x", { body: "Hi @[Ada](usr_ada) <b>not html</b>" });
    const inbox = await server.inbox(ada);
    const html = renderToStaticMarkup(
      <RoomClientProvider client={client}>
        <Status />
        <Thread thread={t} />
        <Composer />
        <InboxList notifications={inbox} />
      </RoomClientProvider>,
    );
    expect(html).toContain("<p>connected 1 Plan</p>");
    expect(html).toContain('<span data-mention="usr_ada">@Ada</span>');
    expect(html).toContain("&lt;b&gt;not html&lt;/b&gt;");
    expect(html).toContain(">Resolve</button>");
    expect(html).toContain('aria-label="Comment"');
    expect(html).toContain("data-unread");
    expect(html).toContain("Mentioned you (1)");
    expect(html).not.toMatch(/class=|style=/);
  });
});
