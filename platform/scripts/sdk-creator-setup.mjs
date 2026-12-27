// Assemble the kit entry point from the installed release, including the id rules.
// A workspace path or dependency update must not select a different template.
import assert from "node:assert/strict";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const bootstrap = resolve(process.argv[2]), dest = resolve(process.argv[3]);
const dependency = createRequire(join(bootstrap, "package.json"));
const load = file => import(pathToFileURL(file));
const { RESERVED_APP_IDS: reserved } = await load(dependency.resolve("@admetos/contracts"));
const { SLUG_PATTERN_SOURCE: pattern, MAX_SLUG_LENGTH: max } = await load(dependency.resolve("@admetos/contracts/placement"));
const pkg = join(bootstrap, "node_modules/@admetos/conformance");
const read = file => readFileSync(file, "utf8");
const { version, dependencies } = JSON.parse(read(join(pkg, "package.json")));
const project = join(pkg, "dist/project.js");
const { templateFiles } = await load(project);
const paths = ["notes/tsconfig.json", ...templateFiles("notes"), ...templateFiles("read")];
const files = Object.fromEntries(paths.map(path => [path, read(join(pkg, "templates", path))]));
assert.equal(paths.length, Object.keys(files).length);
assert(pattern && max && reserved.length && dependencies.zod);
const data = { version, zod: dependencies.zod, max, pattern, reserved, files };

function lock(example) {
  const file = join(dest, example, "package-lock.json");
  const lock = JSON.parse(read(file));
  assert.equal(lock.name, example);
  assert.equal(lock.packages[""].name, example);
  lock.name = lock.packages[""].name = "application";
  return lock;
}
const shared = lock("job-desk");
assert.deepEqual(shared, lock(process.argv[4] ?? "field-notes"));
const save = (name, body) => writeFileSync(join(dest, name), JSON.stringify(body, null, 2) + "\n", { flag: "wx" });
save("packs/vendor/project-lock.json", shared);
save("checks/sdk-starters.json", data);
copyFileSync(project, join(dest, "checks/sdk-project.mjs"));
copyFileSync(new URL("./sdk-create.mjs", import.meta.url), join(dest, "create.mjs"));
