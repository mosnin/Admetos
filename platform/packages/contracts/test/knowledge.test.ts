import { describe, expect, it } from "vitest";
import {
  CONNECTIONS_EVENT_TYPES,
  SLACK_CHANNEL_CAP,
  SlackChannelId,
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
  const changed = (data: Record<string, unknown>) => ({ type: CONNECTIONS_EVENT_TYPES.channelsChanged, subject: connectionsUrn("connection", LINK), data: { toolkit: "slack", owner: { kind: "person", id: ALICE }, revision: 2, reason: "selected", ...data } });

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
