import { readFileSync } from "node:fs";
import { slackKnowledgeToForgetOnEvent } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import { checkSlackChannelsChanged } from "../src/index.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/slack-channels-changed.json", import.meta.url), "utf8")) as { type: string; subject: string; data: Record<string, unknown> };

describe("channels_changed on the bus (ADR 0069)", () => {
  it("passes the whole state of a person's link, ids only", () => {
    expect(checkSlackChannelsChanged(fixture)).toEqual([]);
  });

  it("refuses names, messages, an org's link, a missing field or another subject", () => {
    expect(checkSlackChannelsChanged({ ...fixture, data: { ...fixture.data, names: ["general"] } })).toEqual(["data.names: not part of the link's state; ids only go on the bus"]);
    expect(checkSlackChannelsChanged({ ...fixture, data: { ...fixture.data, selected: ["#general"] } })).toContain("data does not hold to SlackChannelsChanged");
    expect(checkSlackChannelsChanged({ ...fixture, data: { ...fixture.data, owner: { kind: "org" } } })).toEqual(["only a person's Slack link is knowledge"]);
    const { apps: _apps, ...noApps } = fixture.data;
    expect(checkSlackChannelsChanged({ ...fixture, data: noApps })).toContain("data does not hold to SlackChannelsChanged");
    expect(checkSlackChannelsChanged({ ...fixture, subject: "urn:admetos:connections:call:rcp_x" })).toContain("subject names no connection");
    expect(checkSlackChannelsChanged({ ...fixture, type: "com.admetos.connections.connection.grants_changed" })).toHaveLength(1);
  });

  it("is what a product forgets by: everything once its grant is gone", () => {
    const items = [{ id: "k1", connectionId: "con_0123456789abcdefghijklmnop", channel: "C0123ABCD" }];
    expect(slackKnowledgeToForgetOnEvent(items, fixture, { app: "stored" })).toEqual([]);
    expect(slackKnowledgeToForgetOnEvent(items, fixture, { app: "podium" })).toEqual(["k1"]);
  });
});
