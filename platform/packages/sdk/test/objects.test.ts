import { describe, expect, it } from "vitest";
import { EventEnvelope, EventObjectData } from "@admetos/contracts";
import { link, objectEvent, openUrl, ref, resolveUrn, urn } from "../src/index.js";

const call = "urn:admetos:podium:call:c_9";

describe("refs and links", () => {
  it("builds a ref and a link, keeping hints only when given", () => {
    expect(ref(call)).toEqual({ urn: call });
    expect(ref(call, { is: "meeting", title: "Weekly sync" })).toEqual({ urn: call, is: "meeting", title: "Weekly sync" });
    expect(link("from", call, { is: "meeting" })).toEqual({ urn: call, is: "meeting", rel: "from" });
    expect(link("about", ref(call, { title: "Sync" }))).toEqual({ urn: call, title: "Sync", rel: "about" });
  });
  it("refuses what is not a urn, an open relation or kind", () => {
    expect(() => ref("https://podium.example/c/9")).toThrow();
    expect(() => ref("urn:admetos:app:podium")).toThrow();
    expect(() => link("likes" as never, call)).toThrow();
    expect(() => ref(call, { is: "widget" as never })).toThrow();
    expect(() => urn("operate", "task", "a b")).toThrow();
  });
});

describe("object events", () => {
  it("builds an envelope whose subject is the record's urn and whose data holds", () => {
    const e = objectEvent({
      app: "operate",
      kind: "task",
      id: "t_1",
      verb: "created",
      orgid: "org_workspace01",
      actor: { type: "agent", id: "agt_0123456789" },
      object: { is: "work", title: "Send the deck", state: "open" },
      links: [link("from", "urn:admetos:podium:action_item:a_3", { is: "work" }), link("part_of", call, { is: "meeting" })],
      data: { priority: "high" },
    });
    expect(EventEnvelope.parse(e)).toBeTruthy();
    expect(e.subject).toBe("urn:admetos:operate:task:t_1");
    expect(e.type).toBe("com.admetos.operate.task.created");
    expect(e.source).toBe("adm://operate");
    expect(e.orgid).toBe("org_workspace01");
    expect(e.actortype).toBe("agent");
    expect(e.data?.priority).toBe("high");
    expect(EventObjectData.parse(e.data).links?.[0]?.rel).toBe("from");
  });
  it("leaves the shared fields out when there are none", () => {
    const e = objectEvent({ app: "operate", kind: "task", id: "t_1", verb: "deleted", orgid: "org_workspace01", actor: { type: "user", id: "usr_12345678" } });
    expect(e.data).toEqual({});
  });
  it("refuses a bad card, too many links, and shared fields smuggled through data", () => {
    const base = { app: "operate", kind: "task", id: "t_1", verb: "created", orgid: "org_workspace01", actor: { type: "user" as const, id: "usr_12345678" } };
    expect(() => objectEvent({ ...base, object: { is: "work", title: "x", state: "maybe" } as never })).toThrow();
    expect(() => objectEvent({ ...base, links: Array.from({ length: 21 }, (_, i) => link("mentions", `urn:admetos:operate:task:${i}`)) })).toThrow();
    expect(() => objectEvent({ ...base, data: { links: [] } })).toThrow(/object and links/);
    expect(() => objectEvent({ ...base, kind: "Task" })).toThrow();
  });
});

describe("opening a record", () => {
  it("goes through the issuer's resolver", () => {
    expect(openUrl(call)).toBe(`https://accounts.admetos.org/l/${call}`);
    expect(openUrl(call, "http://localhost:8787/")).toBe(`http://localhost:8787/l/${call}`);
    expect(() => openUrl("not-a-urn")).toThrow();
  });
  it("reads the resolver's answer, and null when no app opens it", async () => {
    const seen: string[] = [];
    const fake: typeof fetch = async (input) => {
      seen.push(String(input));
      return String(input).includes("call")
        ? Response.json({ urn: call, app: "podium", kind: "call", is: "meeting", url: "https://podium.example/c/c_9" })
        : Response.json({ error: "not_found" }, { status: 404 });
    };
    expect((await resolveUrn(call, { fetch: fake }))?.url).toBe("https://podium.example/c/c_9");
    expect(await resolveUrn("urn:admetos:podium:note:1", { fetch: fake })).toBeNull();
    expect(seen[0]).toBe(`https://accounts.admetos.org/v1/resolve?urn=${encodeURIComponent(call)}`);
  });
});

describe("the worked example (docs/specs/shared-model.md)", () => {
  it("turns a call's action item into a task linked from it", () => {
    const incoming = objectEvent({
      app: "podium", kind: "action_item", id: "a_3", verb: "created",
      orgid: "org_acme", actor: { type: "user", id: "usr_8Hq2LmX4" },
      object: { is: "work", title: "Send Acme the revised deck", state: "open" },
      links: [link("part_of", "urn:admetos:podium:call:c_9", { is: "meeting", title: "Weekly sync" })],
    });
    expect(incoming.subject).toBe("urn:admetos:podium:action_item:a_3");
    const task = objectEvent({
      app: "operate", kind: "task", id: "t_7", verb: "created",
      orgid: incoming.orgid,
      actor: { type: "system", id: "operate" },
      object: { is: "work", title: "Send Acme the revised deck", state: "open" },
      links: [link("from", incoming.subject!, { is: "work", title: "Send Acme the revised deck" })],
      causationid: incoming.id,
    });
    expect(task.orgid).toBe("org_acme");
    expect(task.subject).toBe("urn:admetos:operate:task:t_7");
    expect(task.data).toEqual({
      object: { is: "work", title: "Send Acme the revised deck", state: "open" },
      links: [{ rel: "from", urn: "urn:admetos:podium:action_item:a_3", is: "work", title: "Send Acme the revised deck" }],
    });
    expect(openUrl((task.data!.links as { urn: string }[])[0]!.urn)).toBe("https://accounts.admetos.org/l/urn:admetos:podium:action_item:a_3");
  });
});
