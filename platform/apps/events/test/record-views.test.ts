import { describe, expect, it } from "vitest";
import { APP_ROLE, EVENTS_AUDIENCE, RECORD_VIEW_PATH, RECORD_VIEW_SCHEMA, type EventEnvelope } from "@admetos/contracts";
import { createEvent, memoryProvider } from "@admetos/sdk";
import { createApp, type QueueMessage } from "../src/app.js";
import { insertEvent } from "../src/chain.js";
import { testD1 } from "./d1.js";

const orgid = "org_example1";
const subject = "urn:admetos:notes:note:17";
const lead = "urn:admetos:sales:lead:7";
const member = "usr_tester01";
const team = "tem_00000000000000000000000001";
const empty = { principals: [], teams: [] };
const source = "adm://notes";
const legacy = "/v1/events";

function view(revision: number, options: { deleted?: boolean; audience?: typeof visible; links?: unknown[] } = {}): EventEnvelope {
  const { deleted, audience, links = [] } = options;
  return createEvent({
    source, type: "com.admetos.notes.note." + (deleted ? "deleted" : "changed"), subject,
    orgid, actorid: "notes", actortype: "system", dataschema: RECORD_VIEW_SCHEMA,
    time: new Date(8000 - revision).toISOString(),
    data: { viewVersion: 1, version: revision < 4 ? revision : revision - 3, revision, links,
      ...(deleted ? { visibility: "deleted", audience: empty } : {
        object: { is: "document", title: "Report " + revision },
        ...(audience ? { visibility: "restricted", audience } : { visibility: "workspace" }),
      }),
    },
  });
}
const visible = { principals: [member], teams: [team] };
const related = { rel: "about", urn: lead, is: "person", title: "Lead" };

function harness() {
  const { d1, raw } = testD1();
  const sent: QueueMessage[] = [];
  const queue = {
    async send(body: QueueMessage) { sent.push(body); },
    async sendBatch(messages: { body: QueueMessage }[]) { sent.push(...messages.map(m => m.body)); },
  } as unknown as Queue<QueueMessage>;
  let installed = true;
  const app = createApp({
    db: d1, queue, realtime: memoryProvider(),
    async secretKey() { throw new Error("no subscription"); },
    async verify(token) {
      const machine = ["notes", "sales", "mcp", "scopeless"].includes(token);
      const app = machine ? token : "accounts";
      return {
        iss: "https://accounts.example", aud: EVENTS_AUDIENCE, sub: token, app, client_id: "client_" + app,
        exp: 2_000_000_000, iat: 1_799_999_000, jti: "audit-01",
        scope: token === "scopeless" ? "events:read" : "events:publish events:read",
        org: { id: token === "remote" ? "org_example2" : orgid, name: "Example", slug: "example",
          role: machine ? APP_ROLE : "member", ...(token === "team" ? { teams: [team] } : {}) },
      };
    },
    installations: {
      async grant() { return installed ? { scopes: ["events:publish"], subscribes: [] } : null; },
      async removedGrant() { return null; },
    },
  });
  const auth = (token: string) => ({ authorization: "Bearer " + token, "content-type": "application/json" });
  const post = (events: EventEnvelope[], path = RECORD_VIEW_PATH as string, token = "notes") =>
    app.request(path, { method: "POST", headers: auth(token), body: JSON.stringify({ events }) });
  const read = (who: string, path = "/v1/objects/" + subject) => app.request(path, { headers: auth(who) });
  const edges = () => raw.prepare("SELECT rel, to_urn FROM links WHERE from_urn = ?").all(subject);
  return { d1, raw, sent, post, read, edges, remove: () => { installed = false; } };
}

describe("complete views over the event log", () => {
  it("orders by the permanent subject revision through deletion and a local restart", async () => {
    const h = harness();
    const a = view(1, { links: [related] });
    const b = view(2, { audience: visible, links: [{ ...related, rel: "from" }] });
    const c = view(3, { deleted: true });
    const d = view(4);
    const e = view(5, { links: [related] });
    const first = await h.post([b, a]);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ accepted: [b.id, a.id], viewVersion: 1 });
    expect(h.edges()).toEqual([{ rel: "from", to_urn: lead }]);
    for (const token of [member, "team", "notes"]) {
      expect(await (await h.read(token)).json()).toMatchObject({ card: { title: "Report 2" }, time: b.time });
    }
    for (const token of ["remote", "usr_tester02", "mcp"]) expect((await h.read(token)).status).toBe(404);
    expect((await h.post([c, b, a])).status).toBe(200);
    expect(h.edges()).toEqual([]);
    expect((await h.read(member, "/v1/links?urn=" + subject)).status).toBe(404);
    expect((await h.read("notes", "/v1/links?urn=" + subject)).status).toBe(200);
    expect((await h.post([d, c, a])).status).toBe(200);
    expect(h.edges()).toEqual([]);
    expect(await (await h.read("mcp")).json()).toMatchObject({ card: { title: "Report 4" } });
    expect((await h.post([e])).status).toBe(200);
    expect(h.edges()).toEqual([{ rel: "about", to_urn: lead }]);
    expect(h.sent).toHaveLength(5);
    expect(h.raw.prepare("SELECT id,subject_seq FROM events ORDER BY seq").all()).toEqual(
      [b, a, c, d, e].map((row, i) => ({ id: row.id, subject_seq: i + 1 })));
    expect(h.raw.prepare("SELECT view_revision FROM objects").get()).toEqual({ view_revision: 5 });
  });

  it("reports a recent activity cut only when an eleventh visible event exists", async () => {
    const h = harness();
    const path = "/v1/graph/nodes/" + subject;
    const history = Array.from({ length: 10 }, (_, i) => view(i + 1));
    expect((await h.post(history)).status).toBe(200);
    const node = async () => (await h.read("mcp", path)).json() as Promise<{ recent: unknown[]; truncated?: boolean }>;
    expect((await node()).truncated).toBeUndefined();
    expect((await h.post([view(11)])).status).toBe(200);
    const cut = await node();
    expect(cut.recent).toHaveLength(10);
    expect(cut.truncated).toBe(true);
  });

  it("preserves the other publisher's incoming link and hides its hints behind a tombstone", async () => {
    const h = harness();
    const incoming = createEvent({
      orgid, source: "adm://sales", type: "com.admetos.sales.lead.changed", actorid: "sales",
      actortype: "system", subject: lead, data: { links: [{ rel: "mentions", urn: subject, title: "Read it" }] },
    });
    expect((await h.post([incoming], legacy, "sales")).status).toBe(200);
    const refs = async () => (await h.read("mcp", "/v1/links?urn=" + lead)).json();
    await h.post([view(1)]);
    expect(await refs()).toMatchObject({ outgoing: [{ urn: subject, object: { title: "Report 1" } }] });
    await h.post([view(3, { deleted: true }), view(2)]);
    expect(await refs()).toMatchObject({ outgoing: [] });
    await h.post([view(4)]);
    expect(await refs()).toMatchObject({ outgoing: [{ urn: subject, object: { title: "Report 4" } }] });
  });

  it("can take over a legacy subject once, ignoring additive and deleted events after that", async () => {
    const h = harness();
    const from = (revision: number) => ({
      ...view(revision), time: "2026-01-01T00:00:00Z", dataschema: undefined,
      data: { object: { is: "document", title: "Before" }, links: [related] },
    });
    expect((await h.post([from(1)], legacy)).status).toBe(200);
    expect(h.edges()).toHaveLength(1);
    const win = view(1, { links: [{ ...related, rel: "from" }] });
    expect((await h.post([win])).status).toBe(200);
    const drop = { ...from(2), type: "com.admetos.notes.note.deleted" };
    expect((await h.post([drop, from(3)], legacy)).status).toBe(200);
    expect(await (await h.read("mcp")).json()).toMatchObject({ eventId: win.id });
    expect(h.edges()).toEqual([{ rel: "from", to_urn: lead }]);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 4 });
  });

  it("advances only on an inserted event and rolls the whole view back with the log", async () => {
    const h = harness();
    const a = view(1);
    await h.post([a]);
    const b = view(2, { links: [related] });
    expect((await h.post([{ ...b, id: a.id }])).status).toBe(422);
    expect(h.edges()).toEqual([]);
    await expect(h.d1.batch([
      insertEvent(h.d1, b, orgid, "notes", 2000),
      h.d1.prepare("INSERT INTO objects(urn) VALUES ('missing fields')"),
    ])).rejects.toThrow();
    expect(h.edges()).toEqual([]);
    expect(h.raw.prepare("SELECT id FROM events").all()).toEqual([{ id: a.id }]);
    expect(h.raw.prepare("SELECT view_revision FROM objects").get()).toEqual({ view_revision: 1 });
  });

  it("never emits two different statements for one revision, even after intervening saves", async () => {
    const h = harness();
    const a = view(1);
    const b = view(2);
    const again = { ...a, data: Object.fromEntries(Object.entries(a.data!).reverse()) };
    expect((await h.post([a, b, again])).status).toBe(200);
    const duplicate = await h.post([view(3), view(1, { links: [related] })]);
    expect(duplicate.status).toBe(422);
    expect(await duplicate.json()).toEqual({ error: "record_view_conflict" });
    expect((await h.post([view(4), view(4)])).status).toBe(422);
    expect((await h.post([{ ...a, data: { ...a.data, links: [related] } }])).status).toBe(422);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 2 });
    expect(h.sent).toHaveLength(2);
    expect(h.raw.prepare("SELECT view_revision FROM objects").get()).toEqual({ view_revision: 2 });
  });

  it("admits a whole validated batch at one path only, with installation authority", async () => {
    const h = harness();
    const a = view(1);
    expect((await h.post([a], legacy)).status).toBe(400);
    expect((await h.post([a], RECORD_VIEW_PATH, member)).status).toBe(403);
    expect((await h.post([a], RECORD_VIEW_PATH, "scopeless")).status).toBe(403);
    for (const b of [
      { ...view(2), dataschema: undefined }, { ...view(2), subject: lead }, { ...view(2), orgid: "org_other001" },
      { ...view(2), type: "com.admetos.notes.task.changed" }, { ...view(2), consentid: "unused" },
      { ...view(2), type: "com.admetos.notes.note.deleted" }, view(2, { links: [related, related] }),
      { ...view(2), data: { ...a.data, audience: visible } },
      { ...view(2), data: { ...a.data, visibility: "restricted" } },
      { ...view(2), data: { ...a.data, object: { is: "document", title: "Name", private: 1 } } },
    ]) expect((await h.post([a, b])).status).toBe(400);
    h.remove();
    expect((await h.post([a])).status).toBe(403);
    expect(h.sent).toEqual([]);
    expect(h.raw.prepare("SELECT COUNT(*) AS n FROM events").get()).toEqual({ n: 0 });
  });
});
