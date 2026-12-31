// Produce or replay the portable record vocabulary without reading a product's source files.
// With a project path, resolve only the installed public contract modules.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = existsSync(join(root, "packages/contracts/src/placement.ts"));
const file = join(root, source ? "docs/sdk/v1" : "architecture", "record-vocabulary.json");
const [choice, ...extra] = process.argv.slice(2);
if (!choice || extra.length || (choice.startsWith("-") && !(source && ["--check", "--write"].includes(choice)))) {
  throw new TypeError("Pass one built application path or use --check or --write in the SDK repository");
}
const development = choice === "--check" || choice === "--write";
const project = resolve(choice);
const library = createRequire(join(project, "package.json"));
function entry(name) {
  if (development) return pathToFileURL(join(root, "packages/contracts/dist", name + ".js")).href;
  const path = library.resolve("@admetos/contracts" + (name === "index" ? "" : "/" + name));
  assert(path.startsWith(join(project, "node_modules/@admetos/contracts") + sep), "Use a local installation");
  return pathToFileURL(path).href;
}
const contracts = await import(entry("index"));
const placement = await import(entry("placement"));
const { UNIVERSAL_KINDS, LINK_RELATIONS, MAX_LINKS, OBJECT_URN_PATTERN, EVENT_TYPE_PATTERN } = contracts;
assert.equal(OBJECT_URN_PATTERN.source, placement.OBJECT_URN_PATTERN.source);
for (const grammar of [EVENT_TYPE_PATTERN, OBJECT_URN_PATTERN]) assert.equal(grammar.flags, "");
const samples = [];
function check(subject, parts) {
  const accepted = parts !== null;
  assert.equal(OBJECT_URN_PATTERN.test(subject), accepted);
  assert.equal(contracts.ObjectUrn.safeParse(subject).success, accepted);
  for (const parse of [contracts.parseUrn, placement.parseUrn]) assert.deepEqual(parse(subject), parts);
  if (parts) assert.equal(contracts.formatUrn(parts.app, parts.kind, parts.id), subject);
  samples.push({ subject, parts });
}
for (const a of [1, 2, 40, 41]) {
  for (const k of [0, 1, 40, 41]) {
    for (const n of [0, 1, 128, 129]) {
      const app = "a".repeat(a), kind = "k".repeat(k), id = "i".repeat(n);
      const valid = a >= 2 && a <= 40 && k >= 1 && k <= 40 && n >= 1 && n <= 128;
      check(`urn:admetos:${app}:${kind}:${id}`, valid ? { app, kind, id } : null);
    }
  }
}
for (const [app, kind, id] of [["field-notes", "note_item2", "A_b.-~2"], ["x1", "a", "."], ["ab", "record", ".."]]) {
  check(`urn:admetos:${app}:${kind}:${id}`, { app, kind, id });
}
for (const bad of [
  "urn:admetos:app:notes", "urn:admetos:Aa:task:1", "urn:admetos:a-:task:1", "urn:admetos:a_b:task:1",
  "urn:admetos:ab:Task:1", "urn:admetos:ab:task:id:1", "urn:admetos:ab:task:a/b", "urn:admetos:ab:task:%2F",
  " urn:admetos:ab:task:1", "urn:admetos:ab:task:1\n", "urn:admetos:ab:task:café",
]) check(bad, null);

const vocabulary = {
  vocabularyVersion: 1,
  UNIVERSAL_KINDS, LINK_RELATIONS, MAX_LINKS,
  OBJECT_URN_PATTERN: OBJECT_URN_PATTERN.source,
  EVENT_TYPE_PATTERN: EVENT_TYPE_PATTERN.source,
  samples,
};
const serialized = JSON.stringify(vocabulary, null, 2) + "\n";
if (choice === "--write") writeFileSync(file, serialized);
assert.equal(readFileSync(file, "utf8"), serialized, "Record vocabulary changed. Review the protocol first.");
console.log("Checked %d object kinds, %d link relations and %d record names.",
  UNIVERSAL_KINDS.length, LINK_RELATIONS.length, samples.length);
