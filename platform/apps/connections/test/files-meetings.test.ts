import { describe, expect, it } from "vitest";
import { fileMeetingReply, FileMeetingDay, type ProviderExecuteInput } from "@admetos/contracts";
import { ADMIN, ALICE, BOB, ORG_A, ORG_B, harness, manageToken, productPersonToken, productToken, agentToken } from "./harness.js";
import { MEETINGS_LIST_TOOL } from "../src/files-meetings.js";
const day = FileMeetingDay.parse({ from: "2026-12-29T00:00:00Z", until: "2026-12-30T00:00:00Z", consent: "primary-calendar-day" });
const entry = (extra: Record<string, unknown> = {}) => ({
  id: "remote-meeting",
  status: "confirmed",
  etag: "external-key",
  description: "private description",
  summary: "Field\u202estudy",
  start: { dateTime: "2026-12-29T08:00:00-04:00" },
  end: { dateTime: "2026-12-29T09:00:00-04:00" },
  attendees: [
    { email: "owner@example.test", self: true },
    { email: "AVAILABLE@Example.test" },
    { email: "room@example.test", resource: true },
    { email: "declined@example.test", responseStatus: "declined" },
    { email: "available@example.test" },
    { email: "!!" },
    { email: "second@example.test", responseStatus: "tentative" },
  ],
  ...extra,
});
const path = (id: string) => "/v1/manage/connections/" + id + "/files/meetings";
describe("sharing Files from the personal calendar", () => {
  it("shows only summaries, rechecks the selected participant set and retains no calendar content", async () => {
    const h = harness();
    const id = await h.connected("googlecalendar", "person");
    let event = entry();
    h.provider.answers.set(MEETINGS_LIST_TOOL, () => ({
      ok: true,
      data: {
        items: [
          event,
          entry({ id: "old", status: "cancelled" }),
          entry({ id: "room", attendeesOmitted: true }),
          entry({ id: "hidden", guestsCanSeeOtherGuests: false }),
          entry({ id: "passed", attendees: [{ email: "me@example.test", self: true, responseStatus: "declined" }] }),
        ],
      },
    }));
    const ask = (pick?: string) => h.call("POST", path(id), manageToken(), { ...day, pick });
    const list = await ask();
    expect(list.status).toBe(200);
    expect(list.json).toMatchObject({ kind: "meetings", skipped: 4, meetings: [{ title: "Field study", count: 2 }] });
    const pick = list.json.meetings[0].ref;
    expect(pick).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(list.json)).not.toMatch(/@|external-key|description|remote-meeting/);
    expect(h.provider.calls.at(-1)).toMatchObject({
      tool: MEETINGS_LIST_TOOL,
      userId: "adm:" + ORG_A + ":" + ALICE,
      arguments: { calendarId: "primary", timeMin: day.from, timeMax: day.until, singleEvents: true, maxResults: 50, showDeleted: false },
    });
    const answer = await ask(pick);
    expect(answer.json).toMatchObject({ kind: "attendees", attendees: ["available@example.test", "second@example.test"], ignored: 4 });
    expect(fileMeetingReply({ ...day, pick }, answer.json)).toEqual(answer.json);
    expect(fileMeetingReply(day, answer.json)).toBeNull();
    expect(fileMeetingReply({ ...day, pick }, list.json)).toBeNull();
    expect(fileMeetingReply({ ...day, pick }, { ...answer.json, secret: "extra" })).toBeNull();
    event = entry({ attendees: [{ email: "someoneelse@example.test" }] });
    expect((await ask(pick)).status).toBe(409);
    const persisted = JSON.stringify([h.raw.prepare("SELECT * FROM calls").all(), h.raw.prepare("SELECT * FROM outbox").all()]);
    expect(persisted).not.toMatch(/@example.test|Field study|external-key|description|remote-meeting/);
  });
  it("refuses administrators, other workspaces, org links and custom provider arguments", async () => {
    const h = harness(),
      mine = await h.connected("googlecalendar", "person");
    for (const token of [
      manageToken({ user: BOB }),
      manageToken({ user: ADMIN, role: "admin" }),
      manageToken({ orgId: ORG_B }),
      productToken(),
      productPersonToken(),
      agentToken(),
    ]) {
      expect([401, 403, 404]).toContain((await h.call("POST", path(mine), token, day)).status);
    }
    for (const other of [await h.connected("googlecalendar", "org"), await h.connected("gmail", "person")])
      expect((await h.call("POST", path(other), manageToken(), day)).status).toBe(404);
    for (const override of [
      { from: day.until },
      { until: "2027-04-10T00:00:00Z" },
      { calendarId: "someone@example.test" },
      { pageToken: "client" },
      { consent: null },
      { pick: "not-a-ref" },
    ]) {
      expect((await h.call("POST", path(mine), manageToken(), { ...day, ...override })).status).toBe(400);
    }
    expect(h.provider.calls).toHaveLength(0);
  });
  it("does not expose an event after a simultaneous disconnect", async () => {
    const h = harness(),
      id = await h.connected("googlecalendar", "person");
    h.provider.answers.set(MEETINGS_LIST_TOOL, () => {
      h.raw.prepare("UPDATE connections SET status = 'revoked' WHERE id=?").run(id);
      return { ok: true, data: { items: [entry()] } };
    });
    const r = await h.call("POST", path(id), manageToken(), day);
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.json)).not.toContain("Field");
  });
  it("bounds page walks, rejects malformed replies and never forwards a provider cursor", async () => {
    const h = harness(),
      id = await h.connected("googlecalendar", "person");
    const list = () => h.call("POST", path(id), manageToken(), day);
    h.provider.answers.set(MEETINGS_LIST_TOOL, (i: ProviderExecuteInput) => ({
      ok: true,
      data: JSON.stringify(
        i.arguments.pageToken ? { items: [entry()], nextPageToken: "later-token" } : { items: [], nextPageToken: "server-token" },
      ),
    }));
    const r = await list();
    expect(r.json).toMatchObject({ truncated: true, meetings: [{ count: 2 }] });
    expect(JSON.stringify(r.json)).not.toContain("token");
    expect(h.provider.calls).toHaveLength(2);
    expect(h.provider.calls[1]?.arguments.pageToken).toBe("server-token");
    for (const data of [{ nextPageToken: "../", items: [] }, { items: Array(51).fill({}) }, "invalid-json", { error: "none" }]) {
      h.provider.answers.set(MEETINGS_LIST_TOOL, () => ({ ok: true, data }));
      expect((await list()).status).toBe(503);
    }
  });
});
