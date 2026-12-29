#!/usr/bin/env node
// Install approved SKILL.md files without a network, project installer,
// access token or update operation. Run from trusted local release code.
import { lstat, mkdir, opendir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { readSkillBytes } from "./skill-source.mjs";
import { profiles, skillPlan } from "./skill-selection.mjs";

const usage = "Usage: node install-skills.mjs --set " + profiles.join("|") +
  " [--product drive] [--exact] [--expect sha256:…] (--plan | --out DIRECTORY [--check])";

async function inspect(path) {
  try { return await lstat(path); } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

async function checkPath(root) {
  const parts = [];
  for (let parent = dirname(root); parent !== dirname(parent); parent = dirname(parent)) parts.push(parent);
  for (const path of parts.reverse()) {
    const folder = await inspect(path);
    if (!folder) return;
    if (!folder.isDirectory()) throw Error("Choose a directory with no links in its path");
  }
}

function directory(info, exact) {
  if (!info.isDirectory() || (exact && process.platform !== "win32" && (info.mode & 0o022))) {
    throw Error("Use a regular directory. Exact installs require private write access.");
  }
}

async function only(path, allowed) {
  for await (const entry of await opendir(path)) {
    if (!allowed.has(entry.name)) throw Error("Unexpected files in the exact skill installation");
  }
}

// Verify every existing selected skill before adding anything. In a
// shared tree unrelated sibling skills are left alone.
async function checkTree(root, files, exact) {
  if (exact) await checkPath(root);
  const base = await inspect(root);
  if (base) {
    directory(base, exact);
    if (exact) await only(root, files);
  }
  const pending = [];
  for (const [name, source] of files) {
    const dir = join(root, name);
    const file = join(dir, "SKILL.md");
    const folder = base && await inspect(dir);
    if (!folder) {
      pending.push({ name, dir, file, source });
      continue;
    }
    directory(folder, exact);
    if (exact) await only(dir, new Set(["SKILL.md"]));
    if (!(await readSkillBytes(file, exact)).equals(source.bytes)) {
      throw Error("The installed copy of " + name + " differs. Review it separately.");
    }
  }
  return pending;
}

async function run() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      product: { type: "string", multiple: true }, out: { type: "string" }, set: { type: "string" },
      expect: { type: "string" }, exact: { type: "boolean" }, plan: { type: "boolean" },
      check: { type: "boolean" }, help: { type: "boolean" },
    },
  });
  const { out, set, check, help, product, plan, expect, exact = false } = values;
  if (help) return console.log(usage);
  const options = tokens.filter(t => t.kind === "option" && t.name !== "product").map(t => t.name);
  if (new Set(options).size !== options.length || !profiles.includes(set) ||
      (plan ? check || out !== undefined : !out?.trim())) throw Error(usage);
  const { record, files } = await skillPlan({ set, product, exact });
  if (expect !== undefined && expect !== record.id) throw Error("The selection differs from the reviewed ID");
  if (plan) return console.log(JSON.stringify(record));

  const root = resolve(out);
  const pending = await checkTree(root, files, exact);
  if (check && pending.length) throw Error("Missing skills: " + pending.map(p => p.name).join(", "));
  if (pending.length) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (exact) await checkPath(root);
    directory(await lstat(root), exact);
    for (const { dir, file, source } of pending) {
      await mkdir(dir, { mode: 0o700 });
      await writeFile(file, source.bytes, { flag: "wx", mode: 0o600 });
    }
    if ((await checkTree(root, files, exact)).length) throw Error("Installation incomplete");
  }
  console.log("Verified " + files.size + (files.size === 1 ? " skill." : " skills.") + " Added " + pending.length + ".");
}

run().catch(error => {
  console.error(error.code ? "Check installer options and protected local files. " + error.code : error.message);
  process.exitCode = 1;
});
