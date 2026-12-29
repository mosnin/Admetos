// The Worker serves only the reviewed files selected here. No runtime
// filesystem access, product results, provider templates or remote URLs.
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { registry } from "./guide-registry.mjs";
import { checkWorkflows, workflowGuide, workflowSkill } from "./workflows.mjs";
import { products, productSkills, skills } from "./render.mjs";

async function source(group, name) {
  if (!/^admetos-(?:app-)?[a-z][a-z0-9-]{1,44}$/.test(name)) throw Error("Invalid guide name");
  const bytes = await readFile(new URL("./" + group + "/" + name + "/SKILL.md", import.meta.url));
  if (bytes.length > 16 * 1024) throw Error("Guide exceeds 16 KiB");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const meta = /^---\nname: ([^\n]+)\ndescription: ([^\n]+)\n---\n\n# ([^\n]+)\n/.exec(text);
  // A deliberately small YAML subset, two plain scalar strings. The
  // published frontmatter must match exactly and carry no tool grants.
  if (!meta || meta[1] !== name || !/^[A-Z][A-Za-z0-9, .'()-]{1,510}\.$/.test(meta[2]) || meta[3].length > 128 ||
      !Buffer.from(text).equals(bytes)) throw Error("Check front matter and heading for " + name);
  const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
  return { name, title: meta[3], description: meta[2], size: bytes.length, digest, text };
}

await checkWorkflows();
const plan = new URL("./skills/" + workflowSkill + "/SKILL.md", import.meta.url);
if (process.argv.length === 3 && process.argv[2] === "--write") await writeFile(plan, workflowGuide());
else if (await readFile(plan, "utf8") !== workflowGuide()) throw Error("Review the generated workflow skill");

const docs = await Promise.all(skills.map(name => source("skills", name)));
const optional = await Promise.all(productSkills(products).map(async (name, i) => {
  const guide = await source("products", name);
  const app = products[i];
  const { mode } = await registry.check(app, Buffer.from(guide.text));
  const reference = guide.text.split("\n## Release reference\n")[1];
  if (!reference) throw Error("Missing guide reference for " + name);
  const rows = reference.split("\n").filter(line => line.startsWith("| `"));
  if (mode === "summary" ? rows.length || !reference.includes("Summary only.")
    : !rows.length || rows.some(line => !line.startsWith("| `" + app + "_"))) throw Error("Check the approved tool table for " + name);
  return { app, ...guide };
}));
const agents = [await source("agents", "admetos-agent-reads")];
const all = [...docs, ...optional, ...agents];
if (docs.length !== 7 || new Set(all.map(d => d.name)).size !== all.length) throw Error("Unexpected agent skill set");
for (const [file, set] of [["guides.json", docs], ["product-guides.json", optional], ["agent-guides.json", agents]]) {
  const path = new URL("../../apps/mcp/src/" + file, import.meta.url);
  const json = JSON.stringify(set, null, 2) + "\n";
  if (process.argv.length === 3 && process.argv[2] === "--write") await writeFile(path, json);
  else if (process.argv.length !== 2 || json !== await readFile(path, "utf8")) {
    throw Error("Run pnpm mcp:guides and review the changed Worker resources.");
  }
}
console.log("Checked " + docs.length + " shared and " + optional.length + " product guides and " + agents.length + " agent guide (" + all.reduce((n, d) => n + d.size, 0) + " bytes).");
