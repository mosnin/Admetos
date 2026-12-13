import { describe, expect, it } from "vitest";
import {
  ACCOUNTS_EVENT_TYPES,
  CONNECTIONS_AUDIENCE,
  CONNECTIONS_EVENT_TYPES,
  SLACK_CHANNEL_CAP,
  SlackChannelsChanged,
  SlackKnowledgeLinkView,
  slackKnowledgeRefusal,
  slackKnowledgeToForgetOnEvent,
  type ProviderExecuteInput,
} from "@admetos/contracts";
import { ADMIN, ALICE, BOB, ORG_A, agentToken, harness, lifecycleToken, manageToken, productPersonToken, productToken } from "./harness.js";
import { SLACK_LIST_TOOL, SLACK_RECHECK_MS, recheckSlackChoices } from "../src/slack.js";

/**
 * A Slack workspace as the fake provider answers it: 450 channels over three
 * pages; the person is in every third one. Names are deliberately distinctive
 * so a test can prove they never leave the owner's screen.
 */
const ID = (i: number) => `C${String(i).padStart(8, "0")}`;
const NAME = (i: number) => `secret-channel-name-${i}`;
function slackWorkspace(h: ReturnType<typeof harness>, opts: { total?: number; member?: (i: number) => boolean } = {}) {
  const total = opts.total ?? 450;
  const state = { member: opts.member ?? ((i: number) => i % 3 === 0), during: undefined as undefined | (() => void) };
  h.provider.answers.set(SLACK_LIST_TOOL, (input: ProviderExecuteInput) => {
    state.during?.();
    const start = typeof input.arguments.cursor === "string" ? Number(input.arguments.cursor.slice("page_".length)) : 0;
    const limit = Number(input.arguments.limit);
    const end = Math.min(total, start + limit);
    const channels = Array.from({ length: end - start }, (_, k) => {
      const i = start + k;
      return { id: ID(i), name: NAME(i), is_private: i % 2 === 1, is_member: state.member(i), is_archived: false };
    });
    return { ok: true, data: { channels, response_metadata: { next_cursor: end < total ? `page_${end}` : "" } } };
  });
  return state;
}

const outbox = (h: ReturnType<typeof harness>) => h.raw.prepare("SELECT type, subject, data FROM outbox ORDER BY created_at, rowid").all() as { type: string; subject: string; data: string }[];
const chosen = (h: ReturnType<typeof harness>) => h.raw.prepare("SELECT channel_id, readable FROM slack_channels ORDER BY chosen_at").all() as { channel_id: string; readable: number }[];
const path = (id: string) => `/v1/manage/connections/${id}/slack/channels`;

describe("choosing Slack channels (ADR 0069)", () => {
  it("chooses nothing by default, and lists only channels the owner can read, a page at a time", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    const first = await h.call("GET", path(id), manageToken());
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ selected: [], readable: [], revision: 0, next: "page_200" });
    expect(first.json.channels).toHaveLength(67);
    expect(first.json.channels[0]).toEqual({ id: ID(0), name: NAME(0), private: false, selected: false });
    const last = await h.call("GET", `${path(id)}?cursor=${first.json.next}`, manageToken());
    expect(last.json.next).toBe("page_400");
    // Asked with the owner's own link, and leaving a receipt like any call.
    expect(h.provider.calls.at(-1)).toMatchObject({ tool: SLACK_LIST_TOOL, userId: `adm:${ORG_A}:${ALICE}` });
    expect((await h.call("GET", `${path(id)}?cursor=${encodeURIComponent("../x?y")}`, manageToken())).status).toBe(400);
  });

  it("stores the owner's choice under a new revision and publishes ids only", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    const r = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(402), ID(3)], revision: 0 });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ selected: [ID(3), ID(402)], readable: [ID(3), ID(402)], revision: 1 });
    expect(chosen(h)).toEqual([
      { channel_id: ID(3), readable: 1 },
      { channel_id: ID(402), readable: 1 },
    ]);
    const changed = outbox(h).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged);
    expect(changed).toHaveLength(1);
    expect(changed[0]!.subject).toBe(`urn:admetos:connections:connection:${id}`);
    expect(SlackChannelsChanged.parse(JSON.parse(changed[0]!.data))).toEqual({ toolkit: "slack", owner: { kind: "person", id: ALICE }, revision: 1, selected: [ID(3), ID(402)], readable: [ID(3), ID(402)], reason: "selected" });
    expect(JSON.stringify(h.raw.prepare("SELECT * FROM outbox").all())).not.toContain("secret-channel-name");
    expect(JSON.stringify(h.raw.prepare("SELECT * FROM slack_channels").all())).not.toContain("secret-channel-name");
    // Choosing nothing again empties it.
    const none = await h.call("PUT", path(id), manageToken(), { channels: [], revision: 1 });
    expect(none.json).toEqual({ selected: [], readable: [], revision: 2 });
    expect(chosen(h)).toEqual([]);
  });

  it("answers not_found to another member, an admin, a product and anything but its owner's own link", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 0 });
    const calls = h.provider.calls.length;
    for (const who of [manageToken({ user: BOB }), manageToken({ user: ADMIN, role: "admin" }), manageToken({ user: ADMIN, role: "owner" })]) {
      expect((await h.call("GET", path(id), who)).json.error).toBe("not_found");
      expect((await h.call("PUT", path(id), who, { channels: [], revision: 1 })).json.error).toBe("not_found");
    }
    // Agents and products never reach the management API at all.
    expect((await h.call("GET", path(id), agentToken({ aud: CONNECTIONS_AUDIENCE }))).status).toBe(401);
    expect((await h.call("PUT", path(id), agentToken(), { channels: [], revision: 1 })).status).toBe(401);
    expect((await h.call("PUT", path(id), productPersonToken(), { channels: [], revision: 1 })).status).toBe(403);
    // The owner in another workspace is someone else.
    expect((await h.call("GET", path(id), manageToken({ orgId: "org_bbbbbbbb" }))).json.error).toBe("not_found");
    expect(h.provider.calls.length).toBe(calls);
    expect(chosen(h)).toEqual([{ channel_id: ID(3), readable: 1 }]);
  });

  it("never stores a choice on an org's Slack connection or another toolkit", async () => {
    const h = harness();
    slackWorkspace(h);
    const org = await h.connected("slack", "org");
    const admin = manageToken({ user: ADMIN, role: "admin" });
    expect((await h.call("GET", path(org), admin)).json.error).toBe("not_found");
    expect((await h.call("PUT", path(org), admin, { channels: [ID(3)], revision: 0 })).json.error).toBe("not_found");
    const gmail = await h.connected("gmail", "person");
    expect((await h.call("PUT", path(gmail), manageToken(), { channels: [ID(3)], revision: 0 })).json.error).toBe("not_found");
    expect(chosen(h)).toEqual([]);
  });

  it("refuses a revoked or unfinished link", async () => {
    const h = harness();
    slackWorkspace(h);
    const pending = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "slack", owner: "person", callbackUrl: "https://accounts.admetos.org/orgs/acme/connections/return" });
    expect((await h.call("PUT", path(pending.json.connection.id), manageToken(), { channels: [], revision: 0 })).json.error).toBe("not_found");
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 0 });
    h.provider.down = true; // the provider removal waits, so the revoked row stays
    expect((await h.call("DELETE", `/v1/manage/connections/${id}`, manageToken())).status).toBe(204);
    h.provider.down = false;
    expect(chosen(h)).toEqual([]);
    expect((await h.call("GET", path(id), manageToken())).json.error).toBe("not_found");
    expect((await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 1 })).json.error).toBe("not_found");
  });

  it("refuses a stale revision, and a choice that lost a race, without writing anything", async () => {
    const h = harness();
    const ws = slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 0 });
    const stale = await h.call("PUT", path(id), manageToken(), { channels: [ID(6)], revision: 0 });
    expect(stale.status).toBe(409);
    expect(stale.json.error).toBe("stale_revision");
    // Another change lands while Slack is being asked: the write is refused whole.
    ws.during = () => {
      h.raw.prepare("UPDATE connections SET choice_revision = choice_revision + 1 WHERE id = ?").run(id);
      ws.during = undefined;
    };
    const events = outbox(h).length;
    const raced = await h.call("PUT", path(id), manageToken(), { channels: [ID(6)], revision: 1 });
    expect(raced.status).toBe(409);
    expect(chosen(h)).toEqual([{ channel_id: ID(3), readable: 1 }]);
    expect(outbox(h).length).toBe(events + 1); // only the call's receipt event
  });

  it("refuses more channels than the cap before asking Slack", async () => {
    const h = harness();
    slackWorkspace(h, { total: 1000, member: () => true });
    const id = await h.connected("slack", "person");
    const calls = h.provider.calls.length;
    const over = await h.call("PUT", path(id), manageToken(), { channels: Array.from({ length: SLACK_CHANNEL_CAP + 1 }, (_, i) => ID(i)), revision: 0 });
    expect(over.status).toBe(400);
    expect(over.json.error).toBe("too_many_channels");
    expect(h.provider.calls.length).toBe(calls);
    const at = await h.call("PUT", path(id), manageToken(), { channels: Array.from({ length: SLACK_CHANNEL_CAP }, (_, i) => ID(i)), revision: 0 });
    expect(at.json.selected).toHaveLength(SLACK_CHANNEL_CAP);
    expect((await h.call("PUT", path(id), manageToken(), { channels: ["#general"], revision: 1 })).status).toBe(400);
    expect((await h.call("PUT", path(id), manageToken(), { channels: ["D00000001"], revision: 1 })).status).toBe(400);
  });

  it("refuses a channel the owner cannot read, and fails closed when Slack does not answer", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    const notMember = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(4)], revision: 0 });
    expect(notMember.status).toBe(400);
    expect(notMember.json.error).toBe("not_readable");
    expect((await h.call("PUT", path(id), manageToken(), { channels: ["C99999999"], revision: 0 })).json.error).toBe("not_readable");
    h.provider.failNext("provider_unavailable");
    expect((await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 0 })).status).toBe(503);
    h.provider.failNext("not_connected");
    expect((await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 0 })).json.error).toBe("not_readable");
    expect(chosen(h)).toEqual([]);
    expect(outbox(h).some((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged)).toBe(false);
  });
});

describe("when a link or what its owner can read changes", () => {
  const items = (id: string) => [
    { id: "k1", connectionId: id, channel: ID(3) },
    { id: "k2", connectionId: id, channel: ID(6) },
  ];
  const forgottenBy = (h: ReturnType<typeof harness>, id: string) => outbox(h).flatMap((e) => slackKnowledgeToForgetOnEvent(items(id), { type: e.type, subject: e.subject, data: JSON.parse(e.data) }));

  it("tells consumers to forget a deselected channel", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 0 });
    expect(forgottenBy(h, id)).toEqual([]);
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 1 });
    expect(forgottenBy(h, id)).toEqual(["k2"]);
  });

  it("asks Slack again on the cron: a channel the owner left is no longer readable, and one they rejoined is again", async () => {
    const h = harness();
    const ws = slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 0 });
    expect(await recheckSlackChoices(h.core)).toBe(0); // checked at selection, not due yet
    ws.member = (i) => i % 3 === 0 && i !== 6;
    h.state.clock += SLACK_RECHECK_MS + 1;
    expect(await recheckSlackChoices(h.core)).toBe(1);
    expect(chosen(h)).toEqual([
      { channel_id: ID(3), readable: 1 },
      { channel_id: ID(6), readable: 0 },
    ]);
    const last = outbox(h).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged).at(-1)!;
    expect(JSON.parse(last.data)).toMatchObject({ reason: "readability", revision: 2, selected: [ID(3), ID(6)], readable: [ID(3)] });
    expect(forgottenBy(h, id)).toContain("k2");
    // Nothing moved: no event, only the check's time.
    h.state.clock += SLACK_RECHECK_MS + 1;
    const before = outbox(h).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged).length;
    expect(await recheckSlackChoices(h.core)).toBe(0);
    expect(outbox(h).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged).length).toBe(before);
    ws.member = (i) => i % 3 === 0;
    h.state.clock += SLACK_RECHECK_MS + 1;
    expect(await recheckSlackChoices(h.core)).toBe(1);
    expect(chosen(h).every((c) => c.readable === 1)).toBe(true);
    // Slack failing changes nothing; Slack saying the link no longer works makes every channel unreadable.
    h.state.clock += SLACK_RECHECK_MS + 1;
    h.provider.failNext("provider_unavailable");
    expect(await recheckSlackChoices(h.core)).toBe(0);
    h.state.clock += SLACK_RECHECK_MS + 1;
    h.provider.failNext("not_connected");
    expect(await recheckSlackChoices(h.core)).toBe(1);
    expect(chosen(h).every((c) => c.readable === 0)).toBe(true);
  });

  it("forgets the choice and everything it brought in when the link ends, by any lifecycle event", async () => {
    for (const [type, data] of [
      [ACCOUNTS_EVENT_TYPES.memberRemoved, { userId: ALICE, memberId: "mem_1", role: "member", reason: "removed", by: ADMIN }],
      [ACCOUNTS_EVENT_TYPES.personErased, { userId: ALICE, by: ALICE }],
      [ACCOUNTS_EVENT_TYPES.organizationDeleted, {}],
    ] as const) {
      const h = harness();
      slackWorkspace(h);
      const id = await h.connected("slack", "person");
      await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 0 });
      const r = await h.call("POST", "/v1/lifecycle", lifecycleToken(), { events: [{ id: `evt_${type}`, type, orgid: ORG_A, data: { org: ORG_A, ...data } }] });
      expect(r.json.applied, type).toBe(1);
      expect(chosen(h), type).toEqual([]);
      const ended = outbox(h).find((e) => e.type === CONNECTIONS_EVENT_TYPES.disconnected)!;
      expect(JSON.parse(ended.data).reason, type).toBe(type);
      expect(forgottenBy(h, id).sort(), type).toEqual(["k1", "k2"]);
    }
  });
});

describe("the choice as products read it", () => {
  it("answers the links a product may use for the actor, in the shape the ADR 0069 functions take", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.connected("slack", "org");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:stored`, manageToken());
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 0 });
    const asAlice = await h.call("GET", `/v1/slack/links?actor=person:${ALICE}`, productToken({ app: "stored" }));
    expect(asAlice.status).toBe(200);
    expect(asAlice.json.links).toHaveLength(1);
    const link = SlackKnowledgeLinkView.parse(asAlice.json.links[0]);
    expect(link).toMatchObject({ id, owner: { kind: "person", id: ALICE }, selected: [ID(3)], readable: [ID(3)], revision: 1 });
    expect(slackKnowledgeRefusal({ via: "link", connectionId: id }, ID(3), link)).toBeUndefined();
    expect(slackKnowledgeRefusal({ via: "link", connectionId: id }, ID(6), link)).toBe("not_selected");
    // No actor, another person, another product: nothing.
    expect((await h.call("GET", "/v1/slack/links", productToken({ app: "stored" }))).json.links).toEqual([]);
    expect((await h.call("GET", `/v1/slack/links?actor=person:${BOB}`, productToken({ app: "stored" }))).json.links).toEqual([]);
    expect((await h.call("GET", `/v1/slack/links?actor=person:${ALICE}`, productToken({ app: "podium" }))).json.links).toEqual([]);
    expect((await h.call("GET", "/v1/slack/links", productToken({ app: "stored", scope: "connections:use" }))).status).toBe(403);
  });
});
