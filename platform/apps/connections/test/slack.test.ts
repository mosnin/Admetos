import { describe, expect, it } from "vitest";
import { checkSlackChannelsChanged } from "@admetos/conformance";
import {
  ACCOUNTS_EVENT_TYPES,
  CONNECTION_GRANT_CAP,
  CONNECTIONS_AUDIENCE,
  CONNECTIONS_EVENT_TYPES,
  SLACK_CHANNEL_CAP,
  SLACK_HISTORY_TOOL,
  SlackChannelsChanged,
  SlackHistoryPage,
  SlackKnowledgeLinkView,
  SlackKnowledgeLinksPage,
  slackKnowledgeRefusal,
  slackKnowledgeToForgetOnEvent,
  type ProviderExecuteInput,
} from "@admetos/contracts";
import { ADMIN, AGENT, ALICE, BOB, CALLBACK, ORG_A, ORG_B, agentToken, gatewayPersonToken, harness, lifecycleToken, manageToken, productPersonToken, productToken } from "./harness.js";
import { SLACK_LIST_TOOL, SLACK_RECHECK_MS, parseChannelPage, recheckSlackChoices } from "../src/slack.js";
import { grant, refresh } from "../src/service.js";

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
    expect(first.json).toMatchObject({ selected: [], readable: [], revision: 1, next: "page_200" });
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
    const r = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(402), ID(3)], revision: 1 });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ selected: [ID(3), ID(402)], readable: [ID(3), ID(402)], revision: 2 });
    expect(chosen(h)).toEqual([
      { channel_id: ID(3), readable: 1 },
      { channel_id: ID(402), readable: 1 },
    ]);
    const changed = outbox(h).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged);
    // One when the link finished connecting, one for the choice.
    expect(changed.map((e) => JSON.parse(e.data).reason)).toEqual(["status", "selected"]);
    expect(changed[1]!.subject).toBe(`urn:admetos:connections:connection:${id}`);
    expect(SlackChannelsChanged.parse(JSON.parse(changed[1]!.data))).toEqual({ toolkit: "slack", owner: { kind: "person", id: ALICE }, revision: 2, selected: [ID(3), ID(402)], readable: [ID(3), ID(402)], apps: [], status: "active", reason: "selected" });
    expect(JSON.stringify(h.raw.prepare("SELECT * FROM outbox").all())).not.toContain("secret-channel-name");
    expect(JSON.stringify(h.raw.prepare("SELECT * FROM slack_channels").all())).not.toContain("secret-channel-name");
    // Choosing nothing again empties it.
    const none = await h.call("PUT", path(id), manageToken(), { channels: [], revision: 2 });
    expect(none.json).toEqual({ selected: [], readable: [], revision: 3 });
    expect(chosen(h)).toEqual([]);
  });

  it("answers not_found to another member, an admin, a product and anything but its owner's own link", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 1 });
    const calls = h.provider.calls.length;
    for (const who of [manageToken({ user: BOB }), manageToken({ user: ADMIN, role: "admin" }), manageToken({ user: ADMIN, role: "owner" })]) {
      expect((await h.call("GET", path(id), who)).json.error).toBe("not_found");
      expect((await h.call("PUT", path(id), who, { channels: [], revision: 2 })).json.error).toBe("not_found");
    }
    // Agents and products never reach the management API at all.
    expect((await h.call("GET", path(id), agentToken({ aud: CONNECTIONS_AUDIENCE }))).status).toBe(401);
    expect((await h.call("PUT", path(id), agentToken(), { channels: [], revision: 2 })).status).toBe(401);
    expect((await h.call("PUT", path(id), productPersonToken(), { channels: [], revision: 2 })).status).toBe(403);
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
    expect((await h.call("PUT", path(org), admin, { channels: [ID(3)], revision: 1 })).json.error).toBe("not_found");
    const gmail = await h.connected("gmail", "person");
    expect((await h.call("PUT", path(gmail), manageToken(), { channels: [ID(3)], revision: 1 })).json.error).toBe("not_found");
    expect(chosen(h)).toEqual([]);
  });

  it("refuses a revoked or unfinished link", async () => {
    const h = harness();
    slackWorkspace(h);
    const pending = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "slack", owner: "person", callbackUrl: "https://accounts.admetos.org/orgs/acme/connections/return" });
    expect((await h.call("PUT", path(pending.json.connection.id), manageToken(), { channels: [], revision: 1 })).json.error).toBe("not_found");
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 1 });
    h.provider.down = true; // the provider removal waits, so the revoked row stays
    expect((await h.call("DELETE", `/v1/manage/connections/${id}`, manageToken())).status).toBe(204);
    h.provider.down = false;
    expect(chosen(h)).toEqual([]);
    expect((await h.call("GET", path(id), manageToken())).json.error).toBe("not_found");
    expect((await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 2 })).json.error).toBe("not_found");
  });

  it("refuses a stale revision, and a choice that lost a race, without writing anything", async () => {
    const h = harness();
    const ws = slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 1 });
    const stale = await h.call("PUT", path(id), manageToken(), { channels: [ID(6)], revision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.json.error).toBe("stale_revision");
    // Another change lands while Slack is being asked: the write is refused whole.
    ws.during = () => {
      h.raw.prepare("UPDATE connections SET choice_revision = choice_revision + 1 WHERE id = ?").run(id);
      ws.during = undefined;
    };
    const events = outbox(h).length;
    const raced = await h.call("PUT", path(id), manageToken(), { channels: [ID(6)], revision: 2 });
    expect(raced.status).toBe(409);
    expect(chosen(h)).toEqual([{ channel_id: ID(3), readable: 1 }]);
    expect(outbox(h).length).toBe(events + 1); // only the call's receipt event
  });

  it("refuses more channels than the cap before asking Slack", async () => {
    const h = harness();
    slackWorkspace(h, { total: 1000, member: () => true });
    const id = await h.connected("slack", "person");
    const calls = h.provider.calls.length;
    const over = await h.call("PUT", path(id), manageToken(), { channels: Array.from({ length: SLACK_CHANNEL_CAP + 1 }, (_, i) => ID(i)), revision: 1 });
    expect(over.status).toBe(400);
    expect(over.json.error).toBe("too_many_channels");
    expect(h.provider.calls.length).toBe(calls);
    const at = await h.call("PUT", path(id), manageToken(), { channels: Array.from({ length: SLACK_CHANNEL_CAP }, (_, i) => ID(i)), revision: 1 });
    expect(at.json.selected).toHaveLength(SLACK_CHANNEL_CAP);
    expect((await h.call("PUT", path(id), manageToken(), { channels: ["#general"], revision: 2 })).status).toBe(400);
    expect((await h.call("PUT", path(id), manageToken(), { channels: ["D00000001"], revision: 2 })).status).toBe(400);
  });

  it("refuses a channel the owner cannot read, and fails closed when Slack does not answer", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    const notMember = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(4)], revision: 1 });
    expect(notMember.status).toBe(400);
    expect(notMember.json.error).toBe("not_readable");
    expect((await h.call("PUT", path(id), manageToken(), { channels: ["C99999999"], revision: 1 })).json.error).toBe("not_readable");
    h.provider.failNext("provider_unavailable");
    expect((await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 1 })).status).toBe(503);
    h.provider.failNext("not_connected");
    const dead = await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 1 });
    expect([dead.status, dead.json.error]).toEqual([409, "not_connected"]);
    expect(chosen(h)).toEqual([]);
    expect(outbox(h).some((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged && JSON.parse(e.data).reason !== "status")).toBe(false);
  });

  it("lets the owner drop or keep a chosen channel they can no longer read, and only adds channels they can read now", async () => {
    const h = harness();
    const ws = slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 1 });
    ws.member = (i) => i % 3 === 0 && i !== 6;
    h.state.clock += SLACK_RECHECK_MS + 1;
    expect(await recheckSlackChoices(h.core)).toBe(1);
    expect(chosen(h)).toEqual([
      { channel_id: ID(3), readable: 1 },
      { channel_id: ID(6), readable: 0 },
    ]);
    // Keeping it while adding another: saved, and it stays unreadable.
    const kept = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6), ID(9)], revision: 3 });
    expect(kept.status).toBe(200);
    expect(kept.json).toEqual({ selected: [ID(3), ID(6), ID(9)], readable: [ID(3), ID(9)], revision: 4 });
    expect(chosen(h)).toContainEqual({ channel_id: ID(6), readable: 0 });
    // Dropping it never asks Slack, so a silent Slack does not block it.
    const calls = h.provider.calls.length;
    h.provider.failNext("provider_unavailable");
    const dropped = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(9)], revision: 4 });
    expect(dropped.status).toBe(200);
    expect(dropped.json).toEqual({ selected: [ID(3), ID(9)], readable: [ID(3), ID(9)], revision: 5 });
    expect(h.provider.calls.length).toBe(calls);
    // The primed failure was never spent: the drop did not ask Slack. Spend it.
    expect((await h.call("GET", path(id), manageToken())).status).toBe(503);
    // Once dropped it is an addition again, and an unreadable addition is refused.
    const readd = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(9), ID(6)], revision: 5 });
    expect([readd.status, readd.json.error]).toEqual([400, "not_readable"]);
    expect(chosen(h).map((c) => c.channel_id)).toEqual([ID(3), ID(9)]);
  });
});

describe("a link Slack calls dead partway through a walk", () => {
  const killPageTwo = (h: ReturnType<typeof harness>) => {
    const answer = h.provider.answers.get(SLACK_LIST_TOOL)!;
    h.provider.answers.set(SLACK_LIST_TOOL, (input) => (typeof input.arguments.cursor === "string" ? { ok: false, error: "not_connected" } : answer(input)));
  };

  it("answers the owner an error, never the channels from page one", async () => {
    const h = harness();
    slackWorkspace(h, { member: (i) => i >= 200 && i % 3 === 0 });
    const id = await h.connected("slack", "person");
    killPageTwo(h);
    const listed = await h.call("GET", path(id), manageToken());
    expect([listed.status, listed.json.error]).toEqual([409, "not_connected"]);
    expect(JSON.stringify(listed.json)).not.toContain("secret-channel-name");
  });

  it("refuses a save that needs page two", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    killPageTwo(h);
    const r = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(402)], revision: 1 });
    expect([r.status, r.json.error]).toEqual([409, "not_connected"]);
    expect(chosen(h)).toEqual([]);
  });

  it("makes every chosen channel unreadable on the cron, including those page one listed", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(402)], revision: 1 });
    killPageTwo(h);
    h.state.clock += SLACK_RECHECK_MS + 1;
    expect(await recheckSlackChoices(h.core)).toBe(1);
    expect(chosen(h)).toEqual([
      { channel_id: ID(3), readable: 0 },
      { channel_id: ID(402), readable: 0 },
    ]);
  });
});

describe("what keeps the recheck honest", () => {
  it("is never postponed by saving: a channel the owner left becomes unreadable however often they save", async () => {
    const h = harness();
    const ws = slackWorkspace(h);
    const id = await h.connected("slack", "person");
    const checked = () => (h.raw.prepare("SELECT choice_checked_at AS at FROM connections WHERE id = ?").get(id) as { at: number | null }).at;
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 1 });
    expect(checked()).toBeNull();
    await recheckSlackChoices(h.core);
    const first = checked();
    expect(first).toBe(h.state.clock);
    ws.member = (i) => i % 3 === 0 && i !== 6;
    // Save over and over, past the interval, each save keeping the channel they left.
    let revision = 2;
    for (const extra of [ID(9), ID(12), ID(15)]) {
      h.state.clock += SLACK_RECHECK_MS + 1;
      const r = await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6), extra], revision });
      expect(r.status).toBe(200);
      revision = r.json.revision;
      expect(checked()).toBe(first);
    }
    expect(await recheckSlackChoices(h.core)).toBe(1);
    expect(chosen(h)).toContainEqual({ channel_id: ID(6), readable: 0 });
    expect(checked()).toBe(h.state.clock);
  });

  it("leaves a choice saved while Slack was being asked due, rather than marking it checked", async () => {
    const h = harness();
    const ws = slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 1 });
    let once = true;
    ws.during = () => {
      if (!once) return;
      once = false;
      h.raw.prepare("UPDATE connections SET choice_revision = choice_revision + 1 WHERE id = ?").run(id);
    };
    expect(await recheckSlackChoices(h.core)).toBe(0);
    expect((h.raw.prepare("SELECT choice_checked_at AS at FROM connections WHERE id = ?").get(id) as { at: number | null }).at).toBeNull();
  });
});

describe("an answer that could hide a page", () => {
  it("is unreadable, never the end: a bad cursor or an overlong page changes nothing on the cron", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(402)], revision: 1 });
    expect(parseChannelPage({ channels: [], response_metadata: { next_cursor: "../not a cursor" } })).toBeUndefined();
    expect(parseChannelPage({ channels: Array.from({ length: 201 }, (_, i) => ({ id: ID(i), is_member: true })) })).toBeUndefined();
    expect(parseChannelPage({ channels: [], response_metadata: { next_cursor: "" } })).toEqual({ channels: [], next: null });
    const answer = h.provider.answers.get(SLACK_LIST_TOOL)!;
    h.provider.answers.set(SLACK_LIST_TOOL, (input) => {
      const a = answer(input) as { ok: true; data: { channels: unknown[]; response_metadata: { next_cursor: string } } };
      return a.data.response_metadata.next_cursor ? { ok: true, data: { ...a.data, response_metadata: { next_cursor: "../elsewhere" } } } : a;
    });
    h.state.clock += SLACK_RECHECK_MS + 1;
    expect(await recheckSlackChoices(h.core)).toBe(0);
    expect(chosen(h).every((c) => c.readable === 1)).toBe(true);
    expect((await h.call("GET", path(id), manageToken())).status).toBe(503);
  });
});

describe("listing channels the owner can read", () => {
  it("reads on past pages that hold none of the owner's channels", async () => {
    const h = harness();
    slackWorkspace(h, { member: (i) => i >= 400 });
    const id = await h.connected("slack", "person");
    const r = await h.call("GET", path(id), manageToken());
    expect(r.status).toBe(200);
    expect(r.json.channels).toHaveLength(50);
    expect(r.json.channels[0].id).toBe(ID(400));
    expect(r.json.next).toBeNull();
  });

  it("answers an empty page with where to go on when the walk runs out of pages first", async () => {
    const h = harness();
    slackWorkspace(h, { total: 4000, member: () => false });
    const id = await h.connected("slack", "person");
    const r = await h.call("GET", path(id), manageToken());
    expect(r.json.channels).toEqual([]);
    expect(r.json.next).toBe("page_2000");
    const end = await h.call("GET", `${path(id)}?cursor=${r.json.next}`, manageToken());
    expect(end.json).toMatchObject({ channels: [], next: null });
  });
});

describe("when a link or what its owner can read changes", () => {
  const items = (id: string) => [
    { id: "k1", connectionId: id, channel: ID(3) },
    { id: "k2", connectionId: id, channel: ID(6) },
  ];
  // What a consumer holding these items forgets from the events published after it stored them (the `from`th event on).
  const forgottenBy = (h: ReturnType<typeof harness>, id: string, from: number) =>
    outbox(h)
      .slice(from)
      .flatMap((e) => slackKnowledgeToForgetOnEvent(items(id), { type: e.type, subject: e.subject, data: JSON.parse(e.data) }));

  it("tells consumers to forget a deselected channel", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 1 });
    const from = outbox(h).length;
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 2 });
    expect(forgottenBy(h, id, from)).toEqual(["k2"]);
  });

  it("asks Slack again on the cron: a channel the owner left is no longer readable, and one they rejoined is again", async () => {
    const h = harness();
    const ws = slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 1 });
    expect(await recheckSlackChoices(h.core)).toBe(0); // a new choice is due at once; nothing moved
    expect(await recheckSlackChoices(h.core)).toBe(0); // and is now checked, so not due again yet
    ws.member = (i) => i % 3 === 0 && i !== 6;
    h.state.clock += SLACK_RECHECK_MS + 1;
    expect(await recheckSlackChoices(h.core)).toBe(1);
    expect(chosen(h)).toEqual([
      { channel_id: ID(3), readable: 1 },
      { channel_id: ID(6), readable: 0 },
    ]);
    const last = outbox(h).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged).at(-1)!;
    expect(JSON.parse(last.data)).toMatchObject({ reason: "readability", revision: 3, selected: [ID(3), ID(6)], readable: [ID(3)] });
    expect(forgottenBy(h, id, 0)).toContain("k2");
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
      await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 1 });
      const from = outbox(h).length;
      const r = await h.call("POST", "/v1/lifecycle", lifecycleToken(), { events: [{ id: `evt_${type}`, type, orgid: ORG_A, data: { org: ORG_A, ...data } }] });
      expect(r.json.applied, type).toBe(1);
      expect(chosen(h), type).toEqual([]);
      const ended = outbox(h).find((e) => e.type === CONNECTIONS_EVENT_TYPES.disconnected)!;
      expect(JSON.parse(ended.data).reason, type).toBe(type);
      expect(forgottenBy(h, id, from).sort(), type).toEqual(["k1", "k2"]);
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
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 2 });
    const asAlice = await h.call("GET", `/v1/slack/links?actor=person:${ALICE}`, productToken({ app: "stored" }));
    expect(asAlice.status).toBe(200);
    expect(asAlice.json.links).toHaveLength(1);
    const link = SlackKnowledgeLinkView.parse(asAlice.json.links[0]);
    expect(link).toMatchObject({ id, owner: { kind: "person", id: ALICE }, selected: [ID(3)], readable: [ID(3)], revision: 3 });
    expect(slackKnowledgeRefusal({ via: "link", connectionId: id }, ID(3), link)).toBeUndefined();
    expect(slackKnowledgeRefusal({ via: "link", connectionId: id }, ID(6), link)).toBe("not_selected");
    // Another person, another product: nothing.
    expect((await h.call("GET", `/v1/slack/links?actor=person:${BOB}`, productToken({ app: "stored" }))).json.links).toEqual([]);
    expect((await h.call("GET", `/v1/slack/links?actor=person:${ALICE}`, productToken({ app: "podium" }))).json.links).toEqual([]);
    expect((await h.call("GET", "/v1/slack/links", productToken({ app: "stored", scope: "connections:use" }))).status).toBe(403);
  });
});

describe("grants and status reach consumers as channels_changed (ADR 0069)", () => {
  const states = (h: ReturnType<typeof harness>, id: string) =>
    outbox(h)
      .filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged && e.subject === `urn:admetos:connections:connection:${id}`)
      .map((e) => SlackChannelsChanged.parse(JSON.parse(e.data)));
  const grants = (id: string, grantee: string) => `/v1/manage/connections/${id}/grants/${grantee}`;
  const stored = (id: string) => [
    { id: "k1", connectionId: id, channel: ID(3) },
    { id: "k2", connectionId: id, channel: ID(6) },
  ];

  it("publishes a grant and a withdrawal each exactly once, with the next revision and the products granted", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 1 });
    expect((await h.call("PUT", grants(id, "app:stored"), manageToken())).status).toBe(200);
    // Granting again changes nothing, so publishes nothing; an agent's grant is not a product's.
    await h.call("PUT", grants(id, "app:stored"), manageToken());
    await h.call("PUT", grants(id, `agent:${AGENT}`), manageToken());
    let all = states(h, id);
    expect(all.map((d) => [d.reason, d.revision])).toEqual([
      ["status", 1],
      ["selected", 2],
      ["grants", 3],
    ]);
    expect(all.at(-1)).toEqual({ toolkit: "slack", owner: { kind: "person", id: ALICE }, revision: 3, selected: [ID(3), ID(6)], readable: [ID(3), ID(6)], apps: ["stored"], status: "active", reason: "grants" });
    await h.call("PUT", grants(id, "app:podium"), manageToken());
    expect((await h.call("DELETE", grants(id, "app:stored"), manageToken())).status).toBe(200);
    await h.call("DELETE", grants(id, "app:stored"), manageToken());
    all = states(h, id);
    expect(all.slice(3).map((d) => [d.reason, d.revision, d.apps])).toEqual([
      ["grants", 4, ["podium", "stored"]],
      ["grants", 5, ["podium"]],
    ]);
    // The revision moved with it: a choice made on the old one is refused.
    expect((await h.call("PUT", path(id), manageToken(), { channels: [ID(3)], revision: 2 })).json.error).toBe("stale_revision");
    expect(JSON.stringify(outbox(h))).not.toContain("secret-channel-name");
    // Every one holds to the conformance kit's rule for the event.
    for (const e of outbox(h).filter((x) => x.type === CONNECTIONS_EVENT_TYPES.channelsChanged)) expect(checkSlackChannelsChanged({ ...e, data: JSON.parse(e.data) })).toEqual([]);
  });

  it("tells a product that lost its grant to forget everything from the link, and one that kept it nothing", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", grants(id, "app:stored"), manageToken());
    await h.call("PUT", grants(id, "app:podium"), manageToken());
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 3 });
    const from = outbox(h).length;
    await h.call("DELETE", grants(id, "app:stored"), manageToken());
    const events = outbox(h).slice(from);
    const forgotten = (app: string) => events.flatMap((e) => slackKnowledgeToForgetOnEvent(stored(id), { type: e.type, subject: e.subject, data: JSON.parse(e.data) }, { app }));
    expect(forgotten("stored")).toEqual(["k1", "k2"]);
    expect(forgotten("podium")).toEqual([]);
  });

  it("publishes a status change once: a link that finishes connecting, and one that fails", async () => {
    const h = harness();
    const id = await h.connected("slack", "person");
    expect(states(h, id)).toEqual([{ toolkit: "slack", owner: { kind: "person", id: ALICE }, revision: 1, selected: [], readable: [], apps: [], status: "active", reason: "status" }]);
    // Refreshing an active link changes nothing.
    await h.call("POST", `/v1/manage/connections/${id}/refresh`, manageToken());
    expect(states(h, id)).toHaveLength(1);
    const started = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "slack", owner: "person", callbackUrl: CALLBACK });
    const failing = started.json.connection.id as string;
    h.provider.fail([...h.provider.accounts.values()].at(-1)!.id);
    await h.call("POST", `/v1/manage/connections/${failing}/refresh`, manageToken());
    await h.call("POST", `/v1/manage/connections/${failing}/refresh`, manageToken());
    const failed = states(h, failing);
    expect(failed.map((d) => [d.status, d.revision, d.reason])).toEqual([["failed", 1, "status"]]);
    expect(slackKnowledgeToForgetOnEvent([{ id: "k1", connectionId: failing, channel: ID(3) }], { type: CONNECTIONS_EVENT_TYPES.channelsChanged, subject: `urn:admetos:connections:connection:${failing}`, data: failed[0] })).toEqual(["k1"]);
  });

  it("treats a status change as a transition: of two refreshes that read the same pending link, only the first lands", async () => {
    const h = harness();
    const started = await h.call("POST", "/v1/manage/connections", manageToken(), { toolkit: "slack", owner: "person", callbackUrl: CALLBACK });
    const id = started.json.connection.id as string;
    // Both refreshes read the link as pending before either writes; the provider then answers active, then failed.
    const answers: ("active" | "failed")[] = ["active", "failed"];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let asked = 0;
    const provider = h.core.provider!;
    h.core.provider = {
      ...provider,
      async account(accountId) {
        const a = await provider.account(accountId);
        const status = answers[asked++]!;
        if (asked === 2) release();
        await gate;
        // The first answer writes before the second.
        if (status === "failed") await new Promise((r) => setTimeout(r, 5));
        return a ? { ...a, status } : a;
      },
    };
    const v = { id: ALICE, admin: false };
    await Promise.all([refresh(h.core, ORG_A, v, id), refresh(h.core, ORG_A, v, id)]);
    expect(asked).toBe(2);
    expect((h.raw.prepare("SELECT status, choice_revision AS revision FROM connections WHERE id = ?").get(id) as { status: string; revision: number })).toEqual({ status: "active", revision: 1 });
    expect(states(h, id).map((d) => [d.status, d.revision])).toEqual([["active", 1]]);
    expect(outbox(h).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.connected && e.subject.endsWith(id))).toHaveLength(1);
  });

  it("writes no grant whose revision and event did not land", async () => {
    const h = harness();
    const id = await h.connected("slack", "person");
    // The link is revoked after the grant read it and before its batch runs: nothing is granted and nothing published.
    const db = h.core.db;
    h.core.db = {
      ...db,
      prepare: db.prepare.bind(db),
      batch: async (stmts: D1PreparedStatement[]) => {
        h.raw.prepare("UPDATE connections SET status = 'revoked' WHERE id = ?").run(id);
        h.core.db = db;
        return db.batch(stmts);
      },
    } as D1Database;
    await grant(h.core, ORG_A, { id: ALICE, admin: false }, id, { kind: "app", id: "stored" });
    expect(h.core.db).toBe(db);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM grants WHERE connection_id = ?").get(id)).toEqual({ n: 0 });
    expect(states(h, id).map((d) => d.reason)).toEqual(["status"]);
  });

  it("publishes for every person's link a removed product held, and never for an org's link or another toolkit", async () => {
    const h = harness();
    slackWorkspace(h);
    const alice = await h.connected("slack", "person");
    const bob = await h.connected("slack", "person", { user: BOB });
    const org = await h.connected("slack", "org");
    const gmail = await h.connected("gmail", "person");
    const admin = manageToken({ user: ADMIN, role: "admin" });
    for (const id of [alice, org, gmail]) await h.call("PUT", grants(id, "app:stored"), admin);
    expect(states(h, org)).toEqual([]);
    expect(states(h, gmail)).toEqual([]);
    const from = outbox(h).length;
    const r = await h.call("POST", "/v1/lifecycle", lifecycleToken(), { events: [{ id: "evt_uninstall_stored", type: ACCOUNTS_EVENT_TYPES.installationRemoved, orgid: ORG_A, data: { org: ORG_A, appId: "stored" } }] });
    expect(r.json.applied).toBe(1);
    const after = outbox(h).slice(from).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged);
    expect(after.map((e) => e.subject)).toEqual([`urn:admetos:connections:connection:${alice}`]);
    expect(JSON.parse(after[0]!.data)).toMatchObject({ reason: "grants", revision: 3, apps: [] });
    expect(states(h, bob).map((d) => d.reason)).toEqual(["status"]);
  });
});

describe("every list in channels_changed is bounded by the limit its write enforces", () => {
  const events = (h: ReturnType<typeof harness>, id: string) =>
    outbox(h).filter((e) => e.type === CONNECTIONS_EVENT_TYPES.channelsChanged && e.subject === `urn:admetos:connections:connection:${id}`);
  const accepted = (e: { type: string; subject: string; data: string }) => {
    const data = JSON.parse(e.data);
    expect(SlackChannelsChanged.safeParse(data).success).toBe(true);
    expect(checkSlackChannelsChanged({ ...e, data })).toEqual([]);
    return SlackChannelsChanged.parse(data);
  };
  const grants = (id: string, grantee: string) => `/v1/manage/connections/${id}/grants/${grantee}`;
  const app = (i: number) => `product-${i}`;

  it("selected and readable: the most channels a choice may hold make an event the schema accepts", async () => {
    const h = harness();
    slackWorkspace(h, { total: 1000, member: () => true });
    const id = await h.connected("slack", "person");
    const all = Array.from({ length: SLACK_CHANNEL_CAP }, (_, i) => ID(i));
    expect((await h.call("PUT", path(id), manageToken(), { channels: all, revision: 1 })).status).toBe(200);
    const last = accepted(events(h, id).at(-1)!);
    expect(last.selected).toHaveLength(SLACK_CHANNEL_CAP);
    expect(last.readable).toHaveLength(SLACK_CHANNEL_CAP);
  });

  it("apps: a link holds at most the cap, a grant past it is refused with nothing written, and a withdrawal from the cap tells that product to forget", async () => {
    const h = harness();
    slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 1 });
    for (let i = 0; i < CONNECTION_GRANT_CAP; i++) expect((await h.call("PUT", grants(id, `app:${app(i)}`), manageToken())).status).toBe(200);
    const full = accepted(events(h, id).at(-1)!);
    expect(full.apps).toHaveLength(CONNECTION_GRANT_CAP);
    const revision = full.revision;

    // At the cap: a further product's grant, or an agent's, is refused; nothing changes and nothing is published.
    const before = outbox(h).length;
    const over = await h.call("PUT", grants(id, `app:${app(CONNECTION_GRANT_CAP)}`), manageToken());
    expect(over.status).toBe(409);
    expect(over.json.error).toBe("too_many_grants");
    expect((await h.call("PUT", grants(id, `agent:${AGENT}`), manageToken())).json.error).toBe("too_many_grants");
    // A grant the link already holds is not a new one.
    expect((await h.call("PUT", grants(id, `app:${app(0)}`), manageToken())).status).toBe(200);
    expect(outbox(h).length).toBe(before);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM grants WHERE connection_id = ?").get(id)).toEqual({ n: CONNECTION_GRANT_CAP });
    expect((h.raw.prepare("SELECT choice_revision AS r FROM connections WHERE id = ?").get(id) as { r: number }).r).toBe(revision);

    // A withdrawal from the cap publishes, and the withdrawn product's forget call acts on it.
    expect((await h.call("DELETE", grants(id, `app:${app(0)}`), manageToken())).status).toBe(200);
    const after = outbox(h).slice(before);
    expect(after).toHaveLength(1);
    const withdrawn = accepted(after[0]!);
    expect(withdrawn).toMatchObject({ reason: "grants", revision: revision + 1 });
    expect(withdrawn.apps).toHaveLength(CONNECTION_GRANT_CAP - 1);
    const items = [
      { id: "k1", connectionId: id, channel: ID(3) },
      { id: "k2", connectionId: id, channel: ID(6) },
    ];
    const forgotten = (a: string) => slackKnowledgeToForgetOnEvent(items, { type: after[0]!.type, subject: after[0]!.subject, data: JSON.parse(after[0]!.data) }, { app: a });
    expect(forgotten(app(0))).toEqual(["k1", "k2"]);
    expect(forgotten(app(1))).toEqual([]);
    // There is room again.
    expect((await h.call("PUT", grants(id, `app:${app(CONNECTION_GRANT_CAP)}`), manageToken())).status).toBe(200);
  });

  it("holds an org's connection to the same cap", async () => {
    const h = harness();
    const id = await h.connected("slack", "org");
    const admin = manageToken({ user: ADMIN, role: "admin" });
    for (let i = 0; i < CONNECTION_GRANT_CAP; i++) expect((await h.call("PUT", grants(id, `app:${app(i)}`), admin)).status).toBe(200);
    const over = await h.call("PUT", grants(id, "members"), admin);
    expect(over.status).toBe(409);
    expect(over.json.error).toBe("too_many_grants");
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM grants WHERE connection_id = ?").get(id)).toEqual({ n: CONNECTION_GRANT_CAP });
  });
});

describe("a product listing the org's links granted to it (ADR 0069)", () => {
  const list = (h: ReturnType<typeof harness>, query: string, token: string | Promise<string> = productToken({ app: "stored" })) => h.call("GET", `/v1/slack/links${query}`, token);

  it("answers every person's link granted to it in its own org, and nothing else", async () => {
    const h = harness();
    const alice = await h.connected("slack", "person");
    const bob = await h.connected("slack", "person", { user: BOB });
    const ungranted = await h.connected("slack", "person", { user: BOB });
    const org = await h.connected("slack", "org");
    const other = await h.connected("slack", "person", { orgId: ORG_B });
    await h.call("PUT", `/v1/manage/connections/${alice}/grants/app:stored`, manageToken());
    await h.call("PUT", `/v1/manage/connections/${bob}/grants/app:stored`, manageToken({ user: BOB }));
    await h.call("PUT", `/v1/manage/connections/${bob}/grants/app:podium`, manageToken({ user: BOB }));
    await h.call("PUT", `/v1/manage/connections/${org}/grants/app:stored`, manageToken({ user: ADMIN, role: "admin" }));
    await h.call("PUT", `/v1/manage/connections/${other}/grants/app:stored`, manageToken({ orgId: ORG_B }));
    const r = await list(h, "");
    expect(r.status).toBe(200);
    const page = SlackKnowledgeLinksPage.parse(r.json);
    expect(page.links.map((l) => l.id).sort()).toEqual([alice, bob].sort());
    expect(page.next).toBeNull();
    expect(page.links.map((l) => l.id)).not.toContain(ungranted);
    // The other org's product sees only its own org's link; podium sees only Bob's.
    expect((await list(h, "", productToken({ app: "stored", orgId: ORG_B }))).json.links.map((l: { id: string }) => l.id)).toEqual([other]);
    expect((await list(h, "", productToken({ app: "podium" }))).json.links.map((l: { id: string }) => l.id)).toEqual([bob]);
    // A revoked link drops out.
    await h.call("DELETE", `/v1/manage/connections/${alice}`, manageToken());
    expect((await list(h, "")).json.links.map((l: { id: string }) => l.id)).toEqual([bob]);
  });

  it("pages oldest first with an opaque cursor, completely and stably", async () => {
    const h = harness();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      // Two links share each instant, so the order falls back to the id.
      if (i % 2 === 0) h.state.clock += 1000;
      const id = await h.connected("slack", "person", { user: i % 2 ? BOB : ALICE });
      await h.call("PUT", `/v1/manage/connections/${id}/grants/app:stored`, manageToken({ user: i % 2 ? BOB : ALICE }));
      ids.push(id);
    }
    const seen: string[] = [];
    const cursors: (string | null)[] = [];
    let next: string | null = null;
    do {
      const r = await list(h, `?limit=3${next ? `&cursor=${next}` : ""}`);
      expect(r.status).toBe(200);
      const page = SlackKnowledgeLinksPage.parse(r.json);
      expect(page.links.length).toBeLessThanOrEqual(3);
      seen.push(...page.links.map((l) => l.id));
      next = page.next;
      cursors.push(next);
    } while (next && seen.length < 20);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect(seen.sort()).toEqual([...ids].sort());
    expect(cursors.at(-1)).toBeNull();
    // The same cursor answers the same page.
    const again = await list(h, `?limit=3&cursor=${cursors[0]}`);
    const twice = await list(h, `?limit=3&cursor=${cursors[0]}`);
    expect(again.json).toEqual(twice.json);
    // The default page is at most 50; anything outside 1 to 50, or a cursor it did not answer, is refused.
    expect((await list(h, "")).json.links).toHaveLength(7);
    for (const q of ["?limit=51", "?limit=0", "?limit=x", "?cursor=../x", `?cursor=${btoa("1.nope")}`]) expect((await list(h, q)).status, q).toBe(400);
  });

  it("refuses agents, and has nothing for an agent actor", async () => {
    const h = harness();
    const id = await h.connected("slack", "person");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:stored`, manageToken());
    await h.call("PUT", `/v1/manage/connections/${id}/grants/agent:${AGENT}`, manageToken());
    expect((await list(h, "", agentToken({ aud: CONNECTIONS_AUDIENCE }))).status).toBe(401);
    expect((await list(h, "", agentToken())).status).toBe(401);
    expect((await list(h, `?actor=agent:${AGENT}`)).json).toEqual({ links: [], next: null });
    // A person's own token through a product lists only that person's links.
    expect((await list(h, "", productPersonToken({ app: "stored", user: BOB }))).json.links).toEqual([]);
    expect((await list(h, "", productPersonToken({ app: "stored" }))).json.links.map((l: { id: string }) => l.id)).toEqual([id]);
  });
});

describe("reading a channel's history (ADR 0069)", () => {
  const execute = (h: ReturnType<typeof harness>, args: Record<string, unknown>, opts: { app?: string; actor?: string } = {}) =>
    h.call("POST", "/v1/execute", productToken({ app: opts.app ?? "stored" }), { tool: SLACK_HISTORY_TOOL, arguments: args, actor: { kind: "person", id: opts.actor ?? ALICE } });
  const historyCalls = (h: ReturnType<typeof harness>) => h.provider.calls.filter((c) => c.tool === SLACK_HISTORY_TOOL);

  async function ready() {
    const h = harness();
    const ws = slackWorkspace(h);
    const id = await h.connected("slack", "person");
    await h.call("PUT", `/v1/manage/connections/${id}/grants/app:stored`, manageToken());
    await h.call("PUT", path(id), manageToken(), { channels: [ID(3), ID(6)], revision: 2 });
    h.provider.answers.set(SLACK_HISTORY_TOOL, () => ({
      ok: true,
      data: {
        successful: true,
        data: {
          ok: true,
          messages: [
            { type: "message", ts: "1765000000.000200", user: "U0123ABC", text: "shipping today", reactions: [{ name: "tada" }], blocks: [{}], thread_ts: "1765000000.000200" },
            { type: "message", ts: "1765000000.000100", bot_id: "B0123ABC", subtype: "bot_message", text: "deploy done", user: "not a user id" },
            { type: "message", text: "no ts, no id" },
          ],
          has_more: true,
          response_metadata: { next_cursor: "bmV4dF90czoxNzY1" },
        },
      },
    }));
    return { h, id, ws };
  }

  it("reads a chosen, readable channel and answers the pinned page", async () => {
    const { h } = await ready();
    const r = await execute(h, { channel: ID(3), oldest: "1764000000.000000", inclusive: true, limit: 200 });
    expect(r.json.ok).toBe(true);
    expect(SlackHistoryPage.parse(r.json.data)).toEqual({
      messages: [
        { ts: "1765000000.000200", user: "U0123ABC", text: "shipping today", thread_ts: "1765000000.000200" },
        { ts: "1765000000.000100", bot_id: "B0123ABC", text: "deploy done", subtype: "bot_message" },
      ],
      has_more: true,
      next_cursor: "bmV4dF90czoxNzY1",
    });
    expect(historyCalls(h).at(-1)!.arguments).toEqual({ channel: ID(3), oldest: "1764000000.000000", inclusive: true, limit: 200 });
  });

  it("refuses a channel its owner did not choose, or chose and can no longer read, without asking Slack", async () => {
    const { h, ws } = await ready();
    const unchosen = await execute(h, { channel: ID(9) });
    expect([unchosen.json.ok, unchosen.json.error.code]).toEqual([false, "not_permitted"]);
    expect((await execute(h, { channel: "D0123ABCD" })).json.error.code).toBe("not_permitted");
    ws.member = (i) => i % 3 === 0 && i !== 6;
    h.state.clock += SLACK_RECHECK_MS + 1;
    expect(await recheckSlackChoices(h.core)).toBe(1);
    expect((await execute(h, { channel: ID(6) })).json.error.code).toBe("not_permitted");
    // Another person's actor never reaches Alice's link at all.
    expect((await execute(h, { channel: ID(3) }, { actor: BOB })).json.error.code).toBe("not_connected");
    expect(historyCalls(h)).toEqual([]);
    // Every refusal still left its receipt.
    expect((h.raw.prepare("SELECT COUNT(*) AS n FROM calls WHERE tool = ? AND outcome = 'not_permitted'").get("slack_fetch_conversation_history") as { n: number }).n).toBe(3);
  });

  it("refuses arguments Admetos does not accept", async () => {
    const { h } = await ready();
    for (const args of [{}, { channel: "#general" }, { channel: ID(3), limit: 201 }, { channel: ID(3), limit: 0 }, { channel: ID(3), oldest: "yesterday" }, { channel: ID(3), latest: "1765000000.000000" }, { channel: ID(3), cursor: "../x" }]) {
      const r = await execute(h, args);
      expect(r.json.error?.code, JSON.stringify(args)).toBe("invalid_arguments");
    }
    expect(historyCalls(h)).toEqual([]);
  });

  it("answers an unreadable page as an error, never a short one", async () => {
    const { h } = await ready();
    h.provider.answers.set(SLACK_HISTORY_TOOL, () => ({ ok: true, data: { messages: [], has_more: true, response_metadata: { next_cursor: "" } } }));
    expect((await execute(h, { channel: ID(3) })).json.error.code).toBe("provider_error");
    h.provider.answers.set(SLACK_HISTORY_TOOL, () => ({ ok: true, data: { ok: false } }));
    expect((await execute(h, { channel: ID(3) })).json.error.code).toBe("provider_error");
  });

  it("leaves a person's own reading through the gateway to their grants, and advertises the pinned arguments", async () => {
    const { h } = await ready();
    const r = await h.rpc(gatewayPersonToken(), "tools/call", { name: "slack_fetch_conversation_history", arguments: { channel: ID(9) } });
    expect(r.json.result.isError).not.toBe(true);
    const listed = (await h.rpc(gatewayPersonToken(), "tools/list")).json.result.tools.find((t: { name: string }) => t.name === "slack_fetch_conversation_history");
    expect(listed.inputSchema).toMatchObject({ type: "object", additionalProperties: false, required: ["channel"] });
    expect(Object.keys(listed.inputSchema.properties).sort()).toEqual(["channel", "cursor", "inclusive", "limit", "oldest"]);
    const tools = await h.call("GET", "/v1/tools?toolkits=slack", productPersonToken({ app: "stored" }));
    expect(tools.json.tools.find((t: { slug: string }) => t.slug === SLACK_HISTORY_TOOL).inputSchema).toEqual(listed.inputSchema);
  });
});
