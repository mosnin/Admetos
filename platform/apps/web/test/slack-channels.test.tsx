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
import { slackDraftAfterError, slackDraftChanged, toggleSlackDraft } from "../src/lib/slack-draft";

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

  it("saves a draft under the revision it was started on, so a change made elsewhere meanwhile survives", async () => {
    const c = fakeClient("org");
    // Open the sheet and edit.
    const opened = await c.slackChannels("con_10slack");
    let draft = toggleSlackDraft(null, opened, "C0ROADMAP");
    expect(draft.revision).toBe(opened.revision);
    // The choice changes elsewhere, and the sheet refreshes (a nudge, or a reload).
    await c.chooseSlackChannels("con_10slack", ["C0DESIGNS"], opened.revision);
    const refreshed = await c.slackChannels("con_10slack");
    expect(refreshed.revision).toBe(opened.revision + 1);
    expect(slackDraftChanged(draft, refreshed)).toBe(true);
    // The save sends the draft's revision and is refused as stale.
    const err = await c.chooseSlackChannels("con_10slack", draft.channels, draft.revision).catch((e: unknown) => e);
    expect(err).toEqual(new ClientError("conflict"));
    // The draft is discarded, not merged, and the other change stands.
    expect(slackDraftAfterError(draft, (err as ClientError).code)).toBeNull();
    expect((await c.slackChannels("con_10slack")).selected).toEqual(["C0DESIGNS"]);
    // Any other failure keeps the draft and its base.
    draft = toggleSlackDraft(null, refreshed, "C0RELEASE");
    expect(slackDraftAfterError(draft, "unavailable")).toBe(draft);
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

  it("is live in production through the app's own /api, and a save carries the revision it was made on", async () => {
    expect(SURFACES.connections.status).toBe("live");
    expect(SURFACES.slackChannels.status).toBe("live");
    expect(SURFACES.chooseSlackChannels.status).toBe("live");
    const calls: { url: string; method: string; body: unknown }[] = [];
    const fetcher = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : null });
      return new Response(JSON.stringify(url === "/api/connections" ? [] : { selected: [], readable: [], revision: 4, channels: [], next: null }), { status: 200 });
    }) as typeof fetch;
    const client = composeClient(httpClient(fetcher), null);
    await client.connections();
    await client.slackChannels("con_10slack", "dGVhbTpDMDE=");
    await client.chooseSlackChannels("con_10slack", [], 3);
    expect(calls).toEqual([
      { url: "/api/connections", method: "GET", body: null },
      { url: "/api/connections/con_10slack/slack/channels?cursor=dGVhbTpDMDE%3D", method: "GET", body: null },
      { url: "/api/connections/con_10slack/slack/channels", method: "POST", body: { channels: [], revision: 3 } },
    ]);
  });
});
