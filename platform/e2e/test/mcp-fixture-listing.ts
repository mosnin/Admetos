import { expect } from "vitest";
import inventory from "../../integrations/mcp/inventory.json";
import candor from "../../apps/candor/admetos-app.json";
import drive from "../../apps/drive/admetos.app.json";

const core = [
  "admetos_search", "admetos_describe", "admetos_read", "admetos_read_group", "admetos_change", "admetos_call", "admetos_object",
  "admetos_related", "admetos_brief", "admetos_fitness", "admetos_approval", "admetos_undo",
];
const list = "connections_linear_list_linear_issues";
const create = "connections_linear_create_linear_issue";

// Both agents have one Linear connection. The workerd fixture supplies
// only the list schema. The HTTP harness also supplies the create schema.
// These expectations apply to these fixtures, never to an arbitrary tenant.
const cases = {
  workerOwner: { audience: "owner", linear: [], total: 67 },
  workerAgent: { audience: "agent", linear: [list], total: 60 },
  handlerAgent: { audience: "agent", linear: [list, create], total: 61 },
} as const;

/** A partial listing cannot count as a performance improvement. Check
 * every name against the independent inventory and fixture grants. */
export function checkFixtureListing(names: readonly string[], profile: keyof typeof cases) {
  const { audience, linear, total } = cases[profile];
  const declared = inventory.tools.filter(tool => tool.audiences.includes(audience));
  const reachable = declared.filter(tool => tool.id !== "connections").map(tool => tool.name);
  const granted = declared.filter(tool => tool.id === "connections" && linear.some(t => t === tool.name));
  const expected = [...core, ...reachable, ...granted.map(t => t.name)].sort();
  expect(expected).toHaveLength(total);
  expect(new Set(names).size).toBe(names.length);
  expect([...names].sort()).toEqual(expected);

  if (audience === "owner") return;
  const counts: Record<string, number> = {};
  for (const name of names) {
    const app = name.split("_", 1)[0]!;
    counts[app] = (counts[app] ?? 0) + 1;
  }
  expect(counts).toEqual({
    admetos: core.length, candor: 13, cards: 4, collab: 3, connections: linear.length, drive: 19, messaging: 3, research: 5,
  });
  for (const manifest of [candor, drive]) {
    const prefix = manifest.id + "_";
    const allowed = manifest.mcp.tools.filter(t => t.access.principals.includes("agent"));
    expect(names.filter(n => n.startsWith(prefix)).sort()).toEqual(allowed.map(t => prefix + t.name).sort());
  }
  for (const name of [
    "candor_evidence_set_tier", "candor_review_draft", "candor_review_import", "candor_review_submit",
    "candor_trust_page_rollback", "drive_forget_folder", "drive_remember_folder",
  ]) expect(names).not.toContain(name);
}
