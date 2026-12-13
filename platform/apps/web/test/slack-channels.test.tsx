// Choosing which Slack channels become knowledge (ADR 0069): only on the viewer's own active Slack link, nothing
// chosen until they choose, and a change made on an older revision is refused.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { App, preloadScreens } from "../src/app";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { ClientError, composeClient, SURFACES } from "../src/client/port";
import type { SlackChannelsPage } from "../src/client/types";
import { DataProvider } from "../src/lib/data";

async function render(path: string, page?: (p: SlackChannelsPage) => SlackChannelsPage): Promise<string> {
  const c = fakeClient("org");
  const first = await c.slackChannels("con_10slack");
  const seed = new Map<string, unknown>([
    ["viewer", await c.viewer()],
    ["connections", await c.connections()],
    ["slack-channels:con_10slack", page ? page(first) : first],
  ]);
  await preloadScreens();
  const html = renderToString(
    <MemoryRouter initialEntries={[path]}>
      <DataProvider client={c} seed={seed}>
        <App />
      </DataProvider>
    </MemoryRouter>,
  );
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ");
}

describe("Slack channel choice", () => {
  it("shows on the viewer's own active Slack link, with what is chosen", async () => {
    const own = await render("/connections?connection=con_10slack");
    expect(own).toContain("Channels");
    expect(own).toContain("3 selected");
    expect(own).toContain("#product");
    expect(own).toContain("Selected");
    expect(own).toContain("Show more");
  });

  it("lists a chosen channel the owner can no longer read as Unavailable, to drop", async () => {
    const own = await render("/connections?connection=con_10slack");
    expect(own.match(/Unavailable/g)).toHaveLength(1);
    expect(own).not.toContain("C0OLDTEAM");
  });

  it("offers more while Slack has more, even on a page with none of the owner's channels", async () => {
    const empty = await render("/connections?connection=con_10slack", (p) => ({ ...p, selected: [], readable: [], channels: [], next: "5" }));
    expect(empty).toContain("Show more");
    expect(empty).not.toContain("You are in no Slack channels.");
    const end = await render("/connections?connection=con_10slack", (p) => ({ ...p, selected: [], readable: [], channels: [], next: null }));
    expect(end).toContain("You are in no Slack channels.");
    expect(end).not.toContain("Show more");
  });

  it("drops or keeps an unavailable channel, and refuses to add one", async () => {
    const c = fakeClient("org");
    const first = await c.slackChannels("con_10slack");
    const kept = await c.chooseSlackChannels("con_10slack", ["C0PRODUCT", "C0OLDTEAM"], first.revision);
    expect(kept).toEqual({ selected: ["C0PRODUCT", "C0OLDTEAM"], readable: ["C0PRODUCT"], revision: first.revision + 1 });
    const dropped = await c.chooseSlackChannels("con_10slack", ["C0PRODUCT"], kept.revision);
    expect(dropped.selected).toEqual(["C0PRODUCT"]);
    await expect(c.chooseSlackChannels("con_10slack", ["C0PRODUCT", "C0OLDTEAM"], dropped.revision)).rejects.toEqual(new ClientError("invalid"));
  });

  it("never shows on the workspace's Slack link or another tool", async () => {
    expect(await render("/connections?connection=con_07slack")).not.toContain("selected");
    expect(await render("/connections?connection=con_02gmail")).not.toContain("Channels");
  });

  it("pages, saves under the revision it saw, and refuses a stale one", async () => {
    const c = fakeClient("org");
    const first = await c.slackChannels("con_10slack");
    expect(first.channels).toHaveLength(5);
    const rest = await c.slackChannels("con_10slack", first.next!);
    expect(rest.next).toBeNull();
    const saved = await c.chooseSlackChannels("con_10slack", ["C0ROADMAP"], first.revision);
    expect(saved).toEqual({ selected: ["C0ROADMAP"], readable: ["C0ROADMAP"], revision: first.revision + 1 });
    await expect(c.chooseSlackChannels("con_10slack", [], first.revision)).rejects.toEqual(new ClientError("conflict"));
    await expect(c.slackChannels("con_07slack")).rejects.toEqual(new ClientError("not_found"));
  });

  it("is pending in production until Accounts reaches it for a person, and a save goes through the app's own /api", async () => {
    expect(SURFACES.slackChannels.status).toBe("pending");
    expect(SURFACES.chooseSlackChannels.status).toBe("pending");
    await expect(composeClient(httpClient(), null).slackChannels("con_10slack")).rejects.toMatchObject({ code: "pending" });
    const calls: { url: string; body: unknown }[] = [];
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body as string) : null });
      return new Response(JSON.stringify({ selected: [], readable: [], revision: 4 }), { status: 200 });
    }) as typeof fetch;
    await httpClient(fetcher).chooseSlackChannels("con_10slack", [], 3);
    expect(calls).toEqual([{ url: "/api/connections/con_10slack/slack/channels", body: { channels: [], revision: 3 } }]);
  });
});
