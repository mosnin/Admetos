import { describe, expect, expectTypeOf, it } from "vitest";
import { ADMETOS_ISSUER, compareGraphNames, type TaintLabel } from "@admetos/contracts";
import { workspaceGraph, type GraphBrief } from "../src/graph.js";
import type { Gateway, ToolOutcome } from "../src/gateway.js";

const issuer = "https://accounts.example/dev";
const url = (urn: string) => issuer + "/l/" + urn;
const urn = "urn:admetos:operate:task:t1";
const id = "urn:admetos:govern:work:w2";
const other = "urn:admetos:stored:note:2";
const when = "2026-12-22T00:00:00.000Z";
const card = { is: "work", state: "open", title: "Untrusted title" } as const;
const object = { urn, url: url(urn), app: "operate", kind: "task", updated: when, card };
const source = { urn: other, url: url(other), rel: "about" };
const brief = {
  urn, url: url(id), id, card, alsoKnownAs: [urn],
  neighbours: [{ urn: other, url: url(other), depth: 1, card: null }],
  links: [[other, "about", id]], recent: [{ actor: "user", type: "com.admetos.operate.task.changed", time: when }],
  openClaims: [{ urn: "urn:admetos:stored:claim:c1", title: "Ready by Friday", due: when }],
} satisfies GraphBrief;
function label(tool: string): TaintLabel { return { app: "admetos", since: when, tool }; }
function success(tool: string, value: unknown): Extract<ToolOutcome, { kind: "result" }> {
  return { kind: "result", untrusted: label(tool), value, content: [{ type: "text", text: "not the value" }] };
}
function reader(invoke: Gateway["invoke"]) { return workspaceGraph({ invoke }, { issuer: issuer + "/" }); }
const sample = (data: unknown) => reader(async name => success(name, structuredClone(data)));
const invalid = { name: "AdmetosError", code: "invalid_response", sent: true };

describe("workspace graph", () => {
  it("keeps exact, canonical and related record identities separate with a label on every answer", async () => {
    const asks: unknown[] = [];
    const graph = reader(async (tool, args) => {
      asks.push([tool, args]);
      return success(tool, structuredClone(tool === "admetos_object" ? object : brief));
    });
    const direct = await graph.object(urn);
    const summary = await graph.brief(urn);
    expect(direct).toEqual({ value: object, untrusted: label("admetos_object") });
    expect(summary).toEqual({ value: brief, untrusted: label("admetos_brief") });
    expect(summary.value.urn).toBe(urn);
    expect(summary.value.id).toBe(id);
    expect(Object.isFrozen(summary.untrusted) && Object.isFrozen(summary.value.neighbours[0])).toBe(true);
    expectTypeOf(summary.value.alsoKnownAs).toEqualTypeOf<readonly string[]>();
    expect(asks).toEqual([["admetos_object", { urn }], ["admetos_brief", { urn }]]);
    const byName = ["urn:admetos:agents:member:a", "urn:admetos:aa:note:a", id, urn].sort(compareGraphNames);
    expect(byName).toEqual([id, "urn:admetos:agents:member:a", "urn:admetos:aa:note:a", urn]);
    const standard = workspaceGraph({ async invoke(tool) {
      return success(tool, { ...object, url: ADMETOS_ISSUER + "/l/" + urn });
    } });
    expect((await standard.object(urn)).value.url).toBe(ADMETOS_ISSUER + "/l/" + urn);
  });

  it("binds each opaque continuation to the same client, record, order and page size", async () => {
    const calls: unknown[] = [];
    const graph = reader(async (name, args) => {
      calls.push(args);
      const root = { urn, url: url(urn) };
      if (args.cursor === "o.page") return success(name, { ...root, outgoing: [{ ...source, rel: "blocks", card }] });
      if (args.cursor === "i.page") return success(name, { ...root, incoming: [{ ...source, rel: "from" }] });
      return success(name, { ...root, incoming: [source], outgoing: [{ ...source, is: "person", title: "Hint" }],
        next: { incoming: "i.page", outgoing: "o.page" } });
    });
    const first = await graph.related(urn, { limit: 1 });
    expect(first.untrusted).toEqual(label("admetos_related"));
    expect(JSON.stringify(first)).not.toContain("i.page");
    expect(first.value.outgoing?.[0]?.title).toBe("Hint");
    const out = await first.more.outgoing!();
    const into = await first.more.incoming!();
    expect(out.value.incoming).toBeUndefined();
    expect(out.value.outgoing?.[0]?.card).toEqual(card);
    expect(into.value.incoming?.[0]?.urn).toBe(other);
    expect(into.more).toEqual({});
    expect(calls).toEqual([{ urn, limit: 1, direction: "both" }, { urn, limit: 1, cursor: "o.page" },
      { urn, limit: 1, cursor: "i.page" }]);
  });

  it("refuses cursor loops and unordered, partial or mismatched pages", async () => {
    const base = { urn, url: url(urn), incoming: [], outgoing: [source] };
    for (const patch of [
      { urn: other }, { url: url(other) }, { outgoing: undefined },
      { outgoing: [source, source] }, { outgoing: [{ ...source, rel: "mentions" }, source] },
      { outgoing: [{ ...source, card, is: "work" }] }, { incoming: [{ ...source, title: "Guess" }] },
      { outgoing: [{ ...source, url: url(id) }] }, { incoming: [{ ...source, rel: "custom" }] },
      { next: { outgoing: "i.page" } }, { next: { incoming: "i.page" } }, { next: { outgoing: "o.page" } },
    ]) await expect(sample({ ...base, ...patch }).related(urn)).rejects.toMatchObject(invalid);
    await expect(sample(base).related(urn, { direction: "outgoing" })).rejects.toMatchObject(invalid);
    await expect(sample({ ...base, incoming: [source, source] }).related(urn, { limit: 1 })).rejects.toMatchObject(invalid);
    for (const cursor of ["o.page", "o.fresh"]) {
      const graph = reader(async (tool, args) => success(tool, {
        urn, url: url(urn), outgoing: [{ ...source, rel: args.cursor && cursor === "o.page" ? "from" : "about" }],
        next: { outgoing: args.cursor ? cursor : "o.page" },
      }));
      const page = await graph.related(urn, { limit: 1, direction: "outgoing" });
      await expect(page.more.outgoing!()).rejects.toMatchObject(invalid);
    }
  });

  it("validates the resolver, exact issuer, label and object identity", async () => {
    for (const patch of [
      { app: "other" }, { kind: "note" }, { urn: other }, { url: url(other) }, { card: null },
      { url: "https://elsewhere.example/l/" + urn }, { url: url(urn) + "?next=1" },
      { updated: "today" }, { card: { ...card, state: undefined } },
    ]) await expect(sample({ ...object, ...patch }).object(urn)).rejects.toMatchObject(invalid);
    const normal = success("admetos_object", object);
    for (const patch of [
      { untrusted: undefined }, { untrusted: label("admetos_related") },
      { untrusted: { ...label("admetos_object"), app: "notes" } },
      { untrusted: { ...label("admetos_object"), since: "now" } }, { journal: "j" }, { etag: '"tag"' },
    ]) await expect(reader(async () => ({ ...normal, ...patch })).object(urn)).rejects.toMatchObject(invalid);
  });

  it("accepts a bounded cut but never a changed root, missing identity, duplicate or dangling edge", async () => {
    const cut = await sample({ ...brief, truncated: true }).brief(urn);
    expect(cut.value.truncated).toBe(true);
    for (const patch of [
      { urn: id }, { url: url(urn) }, { alsoKnownAs: [urn, urn] }, { alsoKnownAs: [id] },
      { alsoKnownAs: [], truncated: true }, { alsoKnownAs: [urn, "urn:admetos:govern:a:1"] },
      { neighbours: [{ ...brief.neighbours[0], url: url(id) }] },
      { neighbours: [{ ...brief.neighbours[0], depth: 3 }] }, { neighbours: [...brief.neighbours, ...brief.neighbours] },
      { links: [[id, "same_as", other]] }, { links: [[urn, "from", other]] },
      { links: [...brief.links, ...brief.links] }, { recent: Array(11).fill(brief.recent[0]) },
      { openClaims: [...brief.openClaims, ...brief.openClaims] },
      { recent: Array(10).fill({ ...brief.recent[0], type: "bad" }) },
      { card: { ...card, ignored: "x".repeat(16_000) } },
    ]) await expect(sample({ ...brief, ...patch }).brief(urn)).rejects.toMatchObject(invalid);
  });

  it("refuses invalid arguments before sending and does not expose opaque service error content", async () => {
    let calls = 0;
    const graph = reader(async () => {
      calls++;
      return { kind: "tool_error", content: [{ type: "text", text: "private explanation" }] };
    });
    for (const name of ["", "bad", "urn:admetos:" + "x".repeat(41) + ":note:x"]) {
      await expect(graph.brief(name)).rejects.toMatchObject({ code: "invalid_argument", sent: false });
    }
    for (const limit of [0, 101, NaN, 0.2]) await expect(graph.related(urn, { limit })).rejects.toMatchObject({ code: "invalid_argument" });
    await expect(graph.object(urn, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: "aborted", sent: false });
    expect(calls).toBe(0);
    const error = await graph.object(urn).catch(e => e);
    expect(error).toMatchObject({ code: "unavailable", sent: true });
    expect(JSON.stringify(error)).not.toContain("private explanation");
    expect(calls).toBe(1);
    const abort = new AbortController();
    await expect(reader(async (name) => {
      abort.abort();
      return success(name, object);
    }).object(urn, { signal: abort.signal })).rejects.toMatchObject({ code: "aborted", sent: true });
    await expect(reader(async () => ({ kind: "refused", code: 429, reasons: [], retryAfterMs: 8000 }))
      .object(urn)).rejects.toMatchObject({ code: "rate_limited", retryAfterMs: 8000 });
  });
});
