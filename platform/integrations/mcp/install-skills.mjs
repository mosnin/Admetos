#!/usr/bin/env node
// Copy only audited SKILL.md files to an explicitly chosen local skills
// directory. No account, network access, package install or token required.
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { registry } from "./guide-registry.mjs";
import { products, productSkills, skills } from "./render.mjs";

const engineering = ["admetos-onboard", "admetos-mcp-release"];
const usage = "Usage: node install-skills.mjs --set agents|products|engineering|all --out DIRECTORY [--product drive] [--check]";

async function inspect(path) {
  try { return await lstat(path); } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function run() {
  const { values: { out, set, check, help, product } } = parseArgs({
    options: { product: { type: "string", multiple: true }, out: { type: "string" }, set: { type: "string" }, check: { type: "boolean" }, help: { type: "boolean" } },
  });
  if (help) return console.log(usage);
  if (!out?.trim() || !["agents", "products", "engineering", "all"].includes(set) ||
      (product && !["products", "all"].includes(set))) throw Error(usage);
  const optional = productSkills(product ?? products);
  const names = set === "agents" ? skills : set === "engineering" ? engineering :
    set === "products" ? optional : [...skills, ...optional, ...engineering];
  const root = resolve(out);
  const base = await inspect(root);
  if (base && !base.isDirectory()) throw Error("Choose a local directory without a symbolic link at its root");
  const pending = [];
  for (const name of names) {
    const group = skills.includes(name) ? "skills" : optional.includes(name) ? "products" : "engineering";
    const source = await readFile(new URL("./" + group + "/" + name + "/SKILL.md", import.meta.url));
    if (group === "products") await registry.check(name.slice("admetos-app-".length), source);
    const dir = join(root, name);
    const file = join(dir, "SKILL.md");
    const folder = await inspect(dir);
    if (!folder) {
      pending.push({ dir, file, source, name });
      continue;
    }
    if (!folder.isDirectory() || !(await inspect(file))?.isFile() || !(await readFile(file)).equals(source)) {
      throw Error("Existing skill differs or is not a regular installation: " + name + ". Review it separately. Nothing was overwritten.");
    }
  }
  if (check && pending.length) throw Error("Missing skills: " + pending.map(p => p.name).join(", "));
  if (!check && pending.length) {
    if (!base) await mkdir(root, { recursive: true, mode: 0o700 });
    for (const { dir, file, source } of pending) {
      await mkdir(dir, { mode: 0o700 });
      await writeFile(file, source, { flag: "wx", mode: 0o600 });
    }
  }
  console.log("Verified " + names.length + " skills. Added " + pending.length + ".");
}

run().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
