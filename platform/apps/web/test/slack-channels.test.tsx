// Choosing which Slack channels become knowledge (ADR 0069): only on the viewer's own active Slack link, nothing
// chosen until they choose, and a change made on an older revision is refused.
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { App, preloadScreens } from "../src/app";
import { fakeClient } from "../src/client/fake";
import { httpClient } from "../src/client/http";
import { ClientError, composeClient, SURFACES } from "../src/client/port";
import { DataProvider } from "../src/lib/data";

async function render(path: string): Promise<string> {
  const c = fakeClient("org");
  const seed = new Map<string, unknown>([
    ["viewer", await c.viewer()],
    ["connections", await c.connections()],
    ["slack-channels:con_10slack", await c.slackChannels("con_10slack")],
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
    expect(own).toContain("2 selected");
    expect(own).toContain("#product");
    expect(own).toContain("Selected");
    expect(own).toContain("Show more");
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
