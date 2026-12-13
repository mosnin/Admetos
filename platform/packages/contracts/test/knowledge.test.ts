import { describe, expect, it } from "vitest";
import {
  CONNECTION_GRANT_CAP,
  CONNECTIONS_EVENT_TYPES,
  SLACK_CHANNEL_CAP,
  SLACK_HISTORY_PAGE_MAX,
  SlackChannelId,
  SlackHistoryArguments,
  SlackHistoryPage,
  SlackKnowledgeLinksPage,
  parseSlackHistoryPage,
  slackHistoryInputSchema,
  SlackChannelsChanged,
  SlackKnowledgeLinkView,
  connectionsUrn,
  mayReadSlackKnowledge,
  slackKnowledgeToForgetOnEvent,
  slackKnowledgeRefusal,
  slackKnowledgeToForget,
  type SlackKnowledgeItem,
  type SlackKnowledgeLink,
} from "../src/index.js";

const ALICE = "usr_alice0001";
const BOB = "usr_bob00001";
const AGENT = "agt_0123456789abcdef";
const OTHER_AGENT = "agt_fedcba9876543210";
const LINK = "con_aaaaaaaaaaaaaaaaaaaaaaaaaa";

const alicesLink = (over: Partial<SlackKnowledgeLink> = {}): SlackKnowledgeLink => ({
  id: LINK,
  toolkit: "slack",
  owner: { kind: "person", id: ALICE },
  status: "active",
  grants: [{ kind: "agent", id: AGENT }, { kind: "app", id: "stored" }],
  selected: ["C_ROADMAP", "C_DESIGN"],
  readable: ["C_ROADMAP", "C_DESIGN", "C_RANDOM"],
  ...over,
});

const viaLink = { via: "link", connectionId: LINK } as const;
const item = (id: string, channel: string): SlackKnowledgeItem => ({ id, connectionId: LINK, channel });

describe("Slack knowledge: what may be kept (ADR 0069)", () => {
  it("keeps a chosen, readable channel from the person's own active link", () => {
    expect(slackKnowledgeRefusal(viaLink, "C_ROADMAP", alicesLink())).toBeUndefined();
  });

  it("never keeps what only the bot saw, whatever links exist", () => {
    expect(slackKnowledgeRefusal({ via: "bot" }, "C_ROADMAP", alicesLink())).toBe("bot");
    expect(slackKnowledgeRefusal({ via: "bot" }, "C_ROADMAP", undefined)).toBe("bot");
  });

  it("does not keep a channel the person did not choose, even one they can read", () => {
    expect(slackKnowledgeRefusal(viaLink, "C_RANDOM", alicesLink())).toBe("not_selected");
    expect(slackKnowledgeRefusal(viaLink, "C_ROADMAP", alicesLink({ selected: [] }))).toBe("not_selected");
  });

  it("does not keep a chosen channel the person can no longer read", () => {
    expect(slackKnowledgeRefusal(viaLink, "C_DESIGN", alicesLink({ readable: ["C_ROADMAP"] }))).toBe("not_readable");
  });

  it("refuses a missing, other, revoked, org-owned or non-Slack link", () => {
    expect(slackKnowledgeRefusal(viaLink, "C_ROADMAP", undefined)).toBe("no_link");
    expect(slackKnowledgeRefusal(viaLink, "C_ROADMAP", alicesLink({ id: "con_bbbbbbbbbbbbbbbbbbbbbbbbbb" }))).toBe("no_link");
    expect(slackKnowledgeRefusal(viaLink, "C_ROADMAP", alicesLink({ status: "revoked" }))).toBe("inactive");
    expect(slackKnowledgeRefusal(viaLink, "C_ROADMAP", alicesLink({ status: "pending" }))).toBe("inactive");
    expect(slackKnowledgeRefusal(viaLink, "C_ROADMAP", alicesLink({ owner: { kind: "org" } }))).toBe("not_a_person");
    expect(slackKnowledgeRefusal(viaLink, "C_ROADMAP", alicesLink({ toolkit: "gmail" }))).toBe("not_slack");
  });
});

describe("Slack knowledge: what must be forgotten", () => {
  const stored = [item("k1", "C_ROADMAP"), item("k2", "C_DESIGN"), item("k3", "C_ROADMAP")];

  it("forgets nothing while the link and choices stand", () => {
    expect(slackKnowledgeToForget(stored, [alicesLink()])).toEqual([]);
  });

  it("forgets everything from a revoked or removed link", () => {
    expect(slackKnowledgeToForget(stored, [alicesLink({ status: "revoked" })])).toEqual(["k1", "k2", "k3"]);
    expect(slackKnowledgeToForget(stored, [])).toEqual(["k1", "k2", "k3"]);
  });

  it("forgets only a deselected channel's content", () => {
    expect(slackKnowledgeToForget(stored, [alicesLink({ selected: ["C_ROADMAP"] })])).toEqual(["k2"]);
  });

  it("forgets a channel the person left", () => {
    expect(slackKnowledgeToForget(stored, [alicesLink({ readable: ["C_DESIGN"] })])).toEqual(["k1", "k3"]);
  });
});

describe("Slack knowledge: who may read it", () => {
  const k = item("k1", "C_ROADMAP");

  it("lets the owner read it, and agents and products only through the owner's grants", () => {
    expect(mayReadSlackKnowledge(k, [alicesLink()], { kind: "person", id: ALICE })).toBe(true);
    expect(mayReadSlackKnowledge(k, [alicesLink()], { kind: "agent", id: AGENT })).toBe(true);
    expect(mayReadSlackKnowledge(k, [alicesLink()], { kind: "agent", id: OTHER_AGENT })).toBe(false);
    expect(mayReadSlackKnowledge(k, [alicesLink()], { kind: "app", id: "stored", actor: { kind: "person", id: ALICE } })).toBe(true);
    expect(mayReadSlackKnowledge(k, [alicesLink()], { kind: "app", id: "stored" })).toBe(false);
    expect(mayReadSlackKnowledge(k, [alicesLink()], { kind: "app", id: "stored", actor: { kind: "person", id: BOB } })).toBe(false);
  });

  it("never lets another member read it", () => {
    expect(mayReadSlackKnowledge(k, [alicesLink()], { kind: "person", id: BOB })).toBe(false);
  });

  it("stops every read the moment the link is revoked or the channel deselected, before anything is deleted", () => {
    expect(mayReadSlackKnowledge(k, [alicesLink({ status: "revoked" })], { kind: "agent", id: AGENT })).toBe(false);
    expect(mayReadSlackKnowledge(k, [alicesLink({ selected: ["C_DESIGN"] })], { kind: "person", id: ALICE })).toBe(false);
    expect(mayReadSlackKnowledge(k, [alicesLink({ readable: [] })], { kind: "person", id: ALICE })).toBe(false);
  });
});

describe("Slack knowledge: forgetting when the stored choice changes", () => {
  const OTHER = "con_bbbbbbbbbbbbbbbbbbbbbbbbbb";
  const stored = [item("k1", "CROADMAP1"), item("k2", "CDESIGN01"), { id: "k3", connectionId: OTHER, channel: "CROADMAP1" }];
  const changed = (data: Record<string, unknown>) => ({ type: CONNECTIONS_EVENT_TYPES.channelsChanged, subject: connectionsUrn("connection", LINK), data: { toolkit: "slack", owner: { kind: "person", id: ALICE }, revision: 2, apps: ["stored"], status: "active", reason: "selected", ...data } });

  it("forgets a deselected channel, and only that link's items", () => {
    expect(slackKnowledgeToForgetOnEvent(stored, changed({ selected: ["CROADMAP1"], readable: ["CROADMAP1"] }))).toEqual(["k2"]);
  });

  it("forgets a chosen channel the owner can no longer read", () => {
    expect(slackKnowledgeToForgetOnEvent(stored, changed({ selected: ["CROADMAP1", "CDESIGN01"], readable: ["CDESIGN01"], reason: "readability" }))).toEqual(["k1"]);
  });

  it("forgets everything a disconnected link brought in, whatever the reason", () => {
    for (const reason of ["disconnected", "com.admetos.accounts.member.removed", "com.admetos.accounts.person.erased", "com.admetos.accounts.organization.deleted"]) {
      expect(slackKnowledgeToForgetOnEvent(stored, { type: CONNECTIONS_EVENT_TYPES.disconnected, subject: connectionsUrn("connection", LINK), data: { toolkit: "slack", owner: { kind: "person", id: ALICE }, reason } })).toEqual(["k1", "k2"]);
    }
  });

  it("forgets nothing for other events, other subjects or data that does not parse", () => {
    expect(slackKnowledgeToForgetOnEvent(stored, { type: CONNECTIONS_EVENT_TYPES.called, subject: connectionsUrn("connection", LINK) })).toEqual([]);
    expect(slackKnowledgeToForgetOnEvent(stored, { type: CONNECTIONS_EVENT_TYPES.disconnected, subject: "urn:admetos:connections:call:rcp_x" })).toEqual([]);
    expect(slackKnowledgeToForgetOnEvent(stored, changed({ selected: "everything" }))).toEqual([]);
  });

  it("an org-owned link's choice forgets everything, as the refusal does", () => {
    expect(slackKnowledgeToForgetOnEvent(stored, changed({ owner: { kind: "org" }, selected: ["CROADMAP1"], readable: ["CROADMAP1"] }))).toEqual(["k1", "k2"]);
  });

  it("carries ids only and a bounded choice", () => {
    expect(SlackChannelId.safeParse("C0123ABCD").success).toBe(true);
    expect(SlackChannelId.safeParse("D0123ABCD").success).toBe(false);
    expect(SlackChannelId.safeParse("#general").success).toBe(false);
    const many = Array.from({ length: SLACK_CHANNEL_CAP + 1 }, (_, i) => `C${String(i).padStart(8, "0")}`);
    expect(SlackChannelsChanged.safeParse(changed({ selected: many, readable: [] }).data).success).toBe(false);
    expect(SlackChannelsChanged.safeParse({ ...changed({ selected: [], readable: [] }).data, name: "general" }).data).not.toHaveProperty("name");
    const view = { id: LINK, toolkit: "slack", owner: { kind: "person", id: ALICE }, status: "active", grants: [], selected: ["C0123ABCD"], readable: ["C0123ABCD"], revision: 1 };
    expect(slackKnowledgeRefusal(viaLink, "C0123ABCD", SlackKnowledgeLinkView.parse(view))).toBeUndefined();
  });
});

describe("Slack knowledge: forgetting when grants or status change", () => {
  const OTHER = "con_bbbbbbbbbbbbbbbbbbbbbbbbbb";
  const stored = [item("k1", "CROADMAP1"), item("k2", "CDESIGN01"), { id: "k3", connectionId: OTHER, channel: "CROADMAP1" }];
  const changed = (data: Record<string, unknown>) => ({
    type: CONNECTIONS_EVENT_TYPES.channelsChanged,
    subject: connectionsUrn("connection", LINK),
    data: { toolkit: "slack", owner: { kind: "person", id: ALICE }, revision: 3, selected: ["CROADMAP1", "CDESIGN01"], readable: ["CROADMAP1", "CDESIGN01"], apps: ["stored", "podium"], status: "active", reason: "grants", ...data },
  });

  it("forgets everything from the link for a product that lost its grant, and nothing for one that kept it", () => {
    const withdrawn = changed({ apps: ["podium"] });
    expect(slackKnowledgeToForgetOnEvent(stored, withdrawn, { app: "stored" })).toEqual(["k1", "k2"]);
    expect(slackKnowledgeToForgetOnEvent(stored, withdrawn, { app: "podium" })).toEqual([]);
    expect(slackKnowledgeToForgetOnEvent(stored, changed({ apps: [] }), { app: "podium" })).toEqual(["k1", "k2"]);
    // A consumer that is not a product (the platform) forgets by the choice alone.
    expect(slackKnowledgeToForgetOnEvent(stored, changed({ apps: [] }))).toEqual([]);
  });

  it("forgets everything from a link whose status is no longer active", () => {
    expect(slackKnowledgeToForgetOnEvent(stored, changed({ status: "failed", reason: "status" }), { app: "stored" })).toEqual(["k1", "k2"]);
    expect(slackKnowledgeToForgetOnEvent(stored, changed({ status: "pending", reason: "status" }))).toEqual(["k1", "k2"]);
  });

  it("refuses an event without the products granted or the status, so it forgets nothing rather than guess", () => {
    const { apps: _a, ...noApps } = changed({}).data;
    expect(slackKnowledgeToForgetOnEvent(stored, { ...changed({}), data: noApps }, { app: "stored" })).toEqual([]);
    expect(SlackChannelsChanged.safeParse({ ...changed({}).data, apps: ["Not A Slug!"] }).success).toBe(false);
  });
});

describe("Slack knowledge: the links page and the history tool", () => {
  it("pins the links page: at most 50, an opaque cursor", () => {
    const view = { id: LINK, toolkit: "slack", owner: { kind: "person", id: ALICE }, status: "active", grants: [], selected: [], readable: [], revision: 1 };
    expect(SlackKnowledgeLinksPage.safeParse({ links: [view], next: "MTc2NTAwMDAwMDAwMC5jb25fYWFh" }).success).toBe(true);
    expect(SlackKnowledgeLinksPage.safeParse({ links: Array.from({ length: 51 }, () => view), next: null }).success).toBe(false);
    expect(SlackKnowledgeLinksPage.safeParse({ links: [], next: "../x" }).success).toBe(false);
  });

  it("accepts exactly the history arguments Admetos takes", () => {
    expect(SlackHistoryArguments.safeParse({ channel: "C0123ABCD", oldest: "1765000000.000100", inclusive: false, limit: SLACK_HISTORY_PAGE_MAX, cursor: "bmV4dA==" }).success).toBe(true);
    expect(SlackHistoryArguments.safeParse({ channel: "D0123ABCD" }).success).toBe(true);
    for (const bad of [{}, { channel: "#general" }, { channel: "C0123ABCD", limit: 201 }, { channel: "C0123ABCD", oldest: "now" }, { channel: "C0123ABCD", latest: "1" }, { channel: "C0123ABCD", cursor: "a b" }]) {
      expect(SlackHistoryArguments.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    const schema = slackHistoryInputSchema();
    expect(schema).toMatchObject({ type: "object", additionalProperties: false, required: ["channel"] });
  });

  it("reads the provider's answer into the pinned page, whatever its envelope", () => {
    const messages = [
      { ts: "1765000000.000200", user: "U0123ABC", text: "hello", files: [{ name: "x" }], thread_ts: "1765000000.000100" },
      { ts: "1765000000.000100", bot_id: "B0123ABC", subtype: "bot_message", text: 7, user: "eve" },
      { text: "no ts" },
    ];
    const expected = {
      messages: [
        { ts: "1765000000.000200", user: "U0123ABC", text: "hello", thread_ts: "1765000000.000100" },
        { ts: "1765000000.000100", bot_id: "B0123ABC", text: "", subtype: "bot_message" },
      ],
      has_more: false,
      next_cursor: null,
    };
    for (const wrap of [(b: object) => b, (b: object) => ({ data: b }), (b: object) => ({ response_data: b })]) {
      expect(parseSlackHistoryPage(wrap({ ok: true, messages, has_more: false, response_metadata: { next_cursor: "" } }))).toEqual(expected);
    }
    expect(SlackHistoryPage.parse(expected)).toEqual(expected);
    expect(parseSlackHistoryPage({ messages: [], has_more: true, response_metadata: { next_cursor: "bmV4dA==" } })).toEqual({ messages: [], has_more: true, next_cursor: "bmV4dA==" });
  });

  it("calls an answer that could hide a page unreadable, never short", () => {
    expect(parseSlackHistoryPage({ ok: false, error: "channel_not_found" })).toBeUndefined();
    expect(parseSlackHistoryPage({ messages: [], has_more: true })).toBeUndefined();
    expect(parseSlackHistoryPage({ messages: [], has_more: false, response_metadata: { next_cursor: "../x" } })).toBeUndefined();
    expect(parseSlackHistoryPage({ messages: Array.from({ length: SLACK_HISTORY_PAGE_MAX + 1 }, (_, i) => ({ ts: `${i}.1`, text: "" })), has_more: false })).toBeUndefined();
  });
});

describe("the bounds of channels_changed are the limits the service writes to", () => {
  const event = (n: { selected: number; apps: number }) => ({
    toolkit: "slack",
    owner: { kind: "person", id: ALICE },
    revision: 1,
    selected: Array.from({ length: n.selected }, (_, i) => `C${String(i).padStart(8, "0")}`),
    readable: Array.from({ length: n.selected }, (_, i) => `C${String(i).padStart(8, "0")}`),
    apps: Array.from({ length: n.apps }, (_, i) => `product-${i}`),
    status: "active",
    reason: "grants",
  });

  it("accepts the most channels a choice holds and the most grants a link holds, and nothing past either", () => {
    expect(SlackChannelsChanged.safeParse(event({ selected: SLACK_CHANNEL_CAP, apps: CONNECTION_GRANT_CAP })).success).toBe(true);
    expect(SlackChannelsChanged.safeParse(event({ selected: SLACK_CHANNEL_CAP + 1, apps: 0 })).success).toBe(false);
    expect(SlackChannelsChanged.safeParse(event({ selected: 0, apps: CONNECTION_GRANT_CAP + 1 })).success).toBe(false);
  });
});
