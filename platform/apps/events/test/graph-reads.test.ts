import { describe, expect, it } from "vitest";
import { readNeighbours, searchNodes } from "../src/node.js";
import { testD1 } from "./d1.js";
import type { Reader } from "../src/audience.js";

const MEMBER: Reader = { app: "accounts", principals: ["usr_member01"], teams: [] };

const ORG = "org_graph";
const card = (title: string) => JSON.stringify({ is: "work", title, state: "open" });

function seed() {
  const { d1, raw } = testD1();
  const obj = raw.prepare("INSERT INTO objects (orgid, urn, app, is_kind, card, deleted, event_id, event_time, updated_at) VALUES (?, ?, 'operate', 'work', ?, 0, 'e', ?, 0)");
  const link = raw.prepare("INSERT INTO links (orgid, from_urn, rel, to_urn, event_id, event_time) VALUES (?, ?, ?, ?, 'e', 0)");
  return { d1, obj: (urn: string, title: string, t: number) => obj.run(ORG, urn, card(title), t), link: (f: string, rel: string, t: string) => link.run(ORG, f, rel, t) };
}

describe("graph reads at D1's limits", () => {
  it("walks a frontier wider than D1's 100 parameters a query", async () => {
    const g = seed();
    const root = "urn:admetos:operate:project:p1";
    g.obj(root, "Launch", 1);
    for (let i = 0; i < 60; i++) {
      const task = `urn:admetos:operate:task:t${i}`;
      g.obj(task, `Task ${i}`, 1);
      g.link(task, "part_of", root);
      g.link(`urn:admetos:operate:comment:c${i}`, "part_of", task);
    }
    const n = (await readNeighbours(g.d1, ORG, root, 2, 200, MEMBER))!;
    expect(n.nodes.filter((x) => x.depth === 1)).toHaveLength(60);
    expect(n.nodes.filter((x) => x.depth === 2)).toHaveLength(60);
    expect(n.truncated).toBe(false);
  });

  it("keeps searching when one identity's records fill the first page", async () => {
    const g = seed();
    const many = Array.from({ length: 7 }, (_, i) => `urn:admetos:app${i}:contact:ada`);
    many.forEach((u, i) => g.obj(u, "Ada deck", 100 + i));
    for (let i = 1; i < many.length; i++) g.link(many[0]!, "same_as", many[i]!);
    g.obj("urn:admetos:operate:task:old", "Old deck", 1);
    const found = await searchNodes(g.d1, ORG, { text: "deck", limit: 2 }, MEMBER);
    expect(found).toHaveLength(2);
    expect(found[1]!.urns).toContain("urn:admetos:operate:task:old");
  });
});
