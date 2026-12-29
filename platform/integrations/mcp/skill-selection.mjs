import { checksum, registry } from "./guide-registry.mjs";
import { skillSource } from "./skill-source.mjs";
import { products, productSkills, skills, version } from "./render.mjs";
import { checkWorkflows, workflowGuide, workflowSkill } from "./workflows.mjs";

const engineering = ["admetos-onboard", "admetos-mcp-release"];
export const profiles = ["agents", "products", "engineering", "all", "governed", "practice", "ticketed"];

// A review and installation use the same immutable bytes within a run.
// Obtain the approved ID separately. The local destination is never a field.
export async function skillPlan({ set, exact = false, product }) {
  if (!profiles.includes(set) || typeof exact !== "boolean" ||
      (product !== undefined && (!["products", "all"].includes(set) || !product?.length))) {
    throw Error("Invalid skill selection");
  }
  const selected = productSkills(product ?? products);
  const files = new Map();
  const add = async (group, name) => {
    const { size, digest, text } = await skillSource(group, name);
    const bytes = Buffer.from(text);
    if (files.has(name)) throw Error("Repeated skill");
    if (group === "products") await registry.check(name.slice("admetos-app-".length), bytes);
    if (name === workflowSkill) {
      await checkWorkflows();
      if (text !== workflowGuide()) throw Error("Review the generated workflow skill");
    }
    files.set(name, { size, digest, bytes });
  };
  if (set === "agents" || set === "all") for (const name of skills) await add("skills", name);
  if (set === "products" || set === "all") for (const name of selected) await add("products", name);
  if (set === "engineering" || set === "all") for (const name of engineering) await add("engineering", name);
  if (set === "governed") await add("agents", "admetos-agent-reads");
  if (set === "ticketed") await add("agents", "admetos-ticket-reads");
  if (set === "practice") await add("practice", "admetos-practice");
  const entries = [...files.keys()].sort().map(name => {
    const { size, digest } = files.get(name);
    return { name, size, digest };
  });
  const format = "admetos.skill-selection/v1";
  const material = [format, version, set, exact, entries.map(e => [e.name, e.size, e.digest])];
  const id = "sha256:" + await checksum(JSON.stringify(material));
  return { record: { format, version, set, exact, entries, id }, files };
}
