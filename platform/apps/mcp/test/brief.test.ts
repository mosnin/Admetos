import { describe, expect, it } from "vitest";
import { MAX_BRIEF_CHARS, assembleBrief, type GraphNeighbourhood, type GraphNodeView } from "../src/brief.js";

const open = (urn: string) => `https://accounts.test/l/${urn}`;
const ROOT = "urn:admetos:operate:task:t1";

function node(extra: Partial<GraphNodeView> = {}): GraphNodeView {
  return { urn: ROOT, id: ROOT, urns: [ROOT], card: { is: "work", title: "Send the deck", state: "open" }, recent: [], claims: [], ...extra };
}

function around(n: number, depth: (i: number) => number): GraphNeighbourhood {
  const ids = Array.from({ length: n }, (_, i) => `urn:admetos:operate:task:n${String(i).padStart(3, "0")}`);
  return {
    root: ROOT,
    nodes: [{ id: ROOT, urns: [ROOT], depth: 0 }, ...ids.map((id, i) => ({ id, urns: [id], depth: depth(i), card: { is: "work", title: "x".repeat(180), state: "open" } }))],
    edges: ids.map((id) => ({ from: id, rel: "part_of", to: ROOT })),
    truncated: false,
  };
}

describe("admetos_brief's shape", () => {
  it("names the node by its canonical URN and lists the others it is known as", () => {
    const b = assembleBrief(node({ urn: "urn:admetos:scalar:contact:ada", id: "urn:admetos:podium:person:ada", urns: ["urn:admetos:podium:person:ada", "urn:admetos:scalar:contact:ada"] }), null, open);
    expect(b).toMatchObject({ urn: "urn:admetos:scalar:contact:ada", id: "urn:admetos:podium:person:ada", alsoKnownAs: ["urn:admetos:scalar:contact:ada"], neighbours: [], links: [] });
    expect(b.truncated).toBeUndefined();
  });

  it("stays under its ceiling by dropping the farthest neighbours first, and their links with them", () => {
    const claims = [{ urn: "urn:admetos:operate:claim:k1", card: { is: "claim", title: "Out by Friday", state: "open", due: "2026-12-18T00:00:00.000Z" }, time: "2026-12-07T12:00:00.000Z" }];
    const b = assembleBrief(node({ claims }), around(300, (i) => (i < 20 ? 1 : 2)), open);
    expect(JSON.stringify(b).length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
    expect(b.truncated).toBe(true);
    // Every depth-1 neighbour survives before any depth-2 one, and no link names a neighbour that was dropped.
    expect(b.neighbours.slice(0, 20).every((n) => n.depth === 1)).toBe(true);
    const kept = new Set([ROOT, ...b.neighbours.map((n) => n.urn)]);
    for (const [f, , t] of b.links) expect(kept.has(f) && kept.has(t)).toBe(true);
    // The record and its open claims always stay.
    expect(b.card).toMatchObject({ title: "Send the deck" });
    expect(b.openClaims).toEqual([{ urn: "urn:admetos:operate:claim:k1", title: "Out by Friday", due: "2026-12-18T00:00:00.000Z" }]);
  });

  it("keeps the requested alias when other names must go and refuses an impossible limit", () => {
    const ask = "urn:admetos:workshop:note:z";
    const id = "urn:admetos:govern:person:1";
    const aliases = Array.from({ length: 30 }, (_, n) => "urn:admetos:workshop:note:" + n);
    const current = node({ urn: ask, id, urns: [id, ...aliases, ask] });
    const brief = assembleBrief(current, null, open, 400);
    expect(brief).toMatchObject({ urn: ask, id, truncated: true });
    expect(brief.alsoKnownAs).toContain(ask);
    expect(JSON.stringify(brief).length).toBeLessThanOrEqual(400);
    expect(() => assembleBrief(current, null, open, 20)).toThrow(/fit/);
    expect(() => assembleBrief(current, null, open, NaN)).toThrow();
  });

  it("refuses to combine a card from one root with another root's links", () => {
    const a = around(3, () => 1);
    expect(() => assembleBrief(node(), { ...a, root: a.nodes[1]!.id }, open)).toThrow(/identity/);
    expect(() => assembleBrief(node({ urns: [ROOT, "urn:admetos:another:issue:1"] }), a, open)).toThrow(/identity/);
    expect(() => assembleBrief(node({ urn: "urn:admetos:another:issue:1" }), a, open)).toThrow(/identity/);
  });

  it("accepts a projected neighbourhood and requires the complete root identity in both formats", () => {
    const full = around(3, () => 1);
    const projected = { ...full, nodes: full.nodes.map(({ id, urns, depth, card }) =>
      depth ? { id, depth, card } : { id, depth, urns }) };
    expect(assembleBrief(node(), projected, open)).toEqual(assembleBrief(node(), full, open));
    for (const nodes of [
      [{ id: ROOT, depth: 0 }],
      [{ id: ROOT, depth: 0, urns: [ROOT, ROOT] }],
      [{ id: ROOT, depth: 0, urns: [ROOT] }, { id: ROOT, depth: 0, urns: [ROOT] }],
    ]) {
      expect(() => assembleBrief(node(), { ...full, nodes }, open)).toThrow(/identity/);
    }
    const alias = "urn:admetos:some:task:t2";
    expect(() => assembleBrief(node({ urns: [ROOT, alias] }),
      { ...full, nodes: [{ id: ROOT, depth: 0, urns: [ROOT, ROOT] }] }, open)).toThrow(/identity/);
  });

  it("says when the Graph itself cut the walk", () => {
    expect(assembleBrief(node(), { ...around(1, () => 1), truncated: true }, open).truncated).toBe(true);
  });

  it("never exceeds its ceiling, even when the record and its claims alone would", () => {
    const loud = "\u0001".repeat(200);
    const claims = Array.from({ length: 10 }, (_, i) => ({ urn: `urn:admetos:operate:claim:k${i}`, card: { is: "claim", title: loud, state: "open" }, time: "2026-12-07T12:00:00.000Z" }));
    const b = assembleBrief(node({ card: { is: "document", title: loud, excerpt: "\u0001".repeat(500) }, claims }), null, open);
    expect(JSON.stringify(b).length).toBeLessThanOrEqual(MAX_BRIEF_CHARS);
    expect(b.truncated).toBe(true);
    expect(b.card).toMatchObject({ is: "document" });
  });
});

describe("brief removal accounting", () => {
  // Deliberately recalculate the whole encoded document for every cut.
  function slow(initial: ReturnType<typeof assembleBrief>, max: number) {
    const current = structuredClone(initial);
    function done() { return JSON.stringify(current).length <= max; }
    while (!done()) {
      current.truncated = true;
      const gone = current.neighbours.pop();
      if (gone) {
        current.links = current.links.filter(([f, , t]) => f !== gone.urn && t !== gone.urn);
      } else if (current.recent.length) current.recent.pop();
      else if (current.openClaims.length) current.openClaims.pop();
      else {
        const removable = current.alsoKnownAs.filter(id => id !== current.urn).at(-1);
        if (!removable) break;
        current.alsoKnownAs = current.alsoKnownAs.filter(id => id !== removable);
      }
    }
    if (!done() && current.card) {
      current.card = { is: current.card.is, title: String(current.card.title).slice(0, 120) };
    }
    if (!done()) current.card = null;
    return done() ? JSON.stringify(current) : null;
  }

  it("matches full re-encoding at every budget through all removal stages", { timeout: 30_000 }, () => {
    let cases = 0;
    const alias = "urn:admetos:stored:note:other";
    const extra = "urn:admetos:projects:item:another";
    const time = "2026-12-01T00:00:00Z";
    for (const [n, requested, cut] of [[0, ROOT, false], [2, alias, true], [4, extra, false]] as const) {
      const a = around(n, i => i < 2 ? 1 : 2);
      a.truncated = cut;
      a.nodes[0]!.urns = [ROOT, extra, alias];
      if (n) {
        const from = a.nodes[n]!.id, to = a.nodes[1]!.id;
        a.edges.push({ from, rel: "part_of", to }, { from, rel: "about", to }, { from: to, rel: "from", to: from });
        a.nodes[1]!.card = { is: "meeting", title: "\t\u0001📝\"\\" };
      }
      const root = node({
        urn: requested, urns: [ROOT, extra, alias],
        card: { is: "document", title: "🧭".repeat(90), excerpt: "a\\\n\"".repeat(15) },
        claims: [{ urn: extra, time, card: { is: "claim", title: "Report\n\"✓\"", due: time } }],
        recent: [{ id: "e", actortype: "user", type: "com.admetos.notes.created", source: "adm://notes", time }],
      });
      const full = assembleBrief(root, a, open);
      const high = JSON.stringify(full).length + 1;
      for (let max = 1; max <= high; max++) {
        const expected = slow(full, max);
        let actual = null;
        try { actual = JSON.stringify(assembleBrief(root, a, open, max)); }
        catch (error) { if (!(error instanceof RangeError)) throw error; }
        if (actual !== expected) throw new Error("Mismatch at " + n + " neighbours and " + max + " characters");
        cases++;
      }
    }
    expect(cases).toBeGreaterThan(4_000);
  });
});
