import inventory from "../../../integrations/mcp/inventory.json" with { type: "json" };


export const out = (tag, data) => console.log(tag + " " + JSON.stringify(data, (_, v) => typeof v === "bigint" ? v.toString() : v));
export const actors = ["owner", "admin", "member", "agent"];
export const eligible = (actor, lists) => inventory.tools.filter(t =>
  t.effect === "read" && t.audiences.includes(actor) && (!lists || t.readList));

export function forEachSelection(actor, lists, use) {
  const tools = eligible(actor, lists);
  const index = Map.groupBy(tools, t => t.id);
  const apps = [...index.keys()].sort();
  const choices = apps.map(app => {
    const names = index.get(app).map(t => t.name).sort();
    let weight = 1n;
    return Array.from({ length: names.length + 1 }, (_, k) => {
      if (k) weight = weight * BigInt(names.length + 1 - k) / BigInt(k);
      return { reads: names.slice(0, k), weight };
    });
  });
  const names = [];
  function visit(i, weight) {
    if (i !== apps.length) {
      const size = names.length;
      for (const choice of choices[i]) {
        names.push(...choice.reads);
        visit(i + 1, weight * choice.weight);
        names.length = size;
      }
      return;
    }
    use(names, weight);
  }
  visit(0, 1n);
  return { apps, sizes: apps.map(a => index.get(a).length) };
}
