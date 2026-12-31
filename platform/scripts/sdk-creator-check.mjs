// Run against the unpacked creator in a private temporary directory. No installs.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const kit = fileURLToPath(new URL("../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "review project "));
const cwd = join(scratch, "work");
const copy = join(scratch, "kit");
const frames = [];
const cli = (...args) => new Promise((resolve, reject) => {
  execFile(process.execPath, [join(copy, "create.mjs"), "--json", ...args], {
    cwd, timeout: 60_000, env: { HOME: scratch },
  }, (error, stdout, stderr) => {
    try {
      assert.equal(stderr, "");
      assert(!stdout.includes(scratch) && !stdout.includes("private.invalid"));
      assert.equal(stdout.trim().split("\n").length, 1);
      const frame = JSON.parse(stdout);
      assert.equal(frame.projectVersion, 1);
      assert.equal(error?.code ?? 0, frame.kind === "error" ? 1 : 0, stdout);
      frames.push(frame);
      resolve(frame);
    } catch (e) { reject(e); }
  });
});
const path = name => join(cwd, name);
const refusal = async (code, ...args) => {
  const result = await cli(...args);
  assert.equal(result.kind, "error");
  assert.equal(result.code, code);
  assert.equal(typeof result.message, "string");
};
const hash = body => createHash("sha256").update(body).digest("hex");
function verify(directory, result) {
  const names = readdirSync(path(directory), {recursive:true, withFileTypes:true})
    .filter(entry => entry.isFile()).length;
  assert.equal(names, result.files.length);
  for (const file of result.files) {
    const bytes = readFileSync(join(path(directory), file.path));
    assert.equal(hash(bytes), file.sha256);
    assert.equal(bytes.length, file.bytes);
  }
}
try {
  mkdirSync(cwd);
  for (const name of ["create.mjs", "packs", "checks/sdk-project.mjs", "checks/sdk-starters.json"]) {
    cpSync(join(kit, name), join(copy, name), {recursive:true});
  }
  const help = await cli("--help");
  assert(help.usage.includes("--expect") && help.usage.includes("node create.mjs"));
  assert.deepEqual(await cli("-v"), {projectVersion:1, kind:"info", sdkVersion:help.sdkVersion});
  for (const id of ["a1", "a".repeat(38) + "-2"]) {
    const plan = await cli(id, "--dry-run");
    assert.equal(plan.name, id === "a1" ? "A1" : "A" + "a".repeat(37) + " 2");
    assert.equal(plan.template, "notes");
    assert.equal(plan.origin, "https://" + id + ".example.com");
    assert.equal(plan.mode, "portable");
    assert.equal(plan.files.length, 35);
    assert(plan.files.some(f => f.path === "src/checks.ts"));
    assert(plan.files.some(f => f.path === "webhook-demo.mjs"));
  }
  await refusal("arguments");
  await refusal("arguments", "moving", "--template");
  await refusal("arguments", "moving", "--id", "aa", "--id", "bb");
  await refusal("arguments", "moving", "--packs", join(copy, "packs"));
  await refusal("arguments", "moving", "--portable");
  await refusal("arguments", "moving", "--unknown=private.invalid");
  await refusal("invalid_template", "moving", "--template", "new");
  const { reserved } = JSON.parse(readFileSync(join(copy,"checks/sdk-starters.json")));
  for (const id of [...reserved, "0a", "r", "ab-", "Ab", "r".repeat(41)]) {
    await refusal("invalid_id", "moving", "--id", id);
  }
  for (const origin of ["http://product.invalid", "https://demo@private.invalid", "https://test.invalid/path",
    "https://test.invalid/path/..", "https://test.invalid#top", "https://test.invalid/?q=1", "invalid"]) {
    await refusal("invalid_origin", "moving", "--origin", origin);
  }
  await refusal("parent", join("missing", "moving"));
  const plan = await cli("moving", "--template", "read", "--dry-run");
  assert.equal(plan.kind, "planned");
  assert.equal(plan.files.length, 16);
  await refusal("changed", "moving", "--expect", plan.digest);
  await refusal("changed", "moving", "--template", "read", "--origin", "https://another.invalid", "--expect", plan.digest);
  assert.deepEqual(readdirSync(cwd), []);

  // Every process chooses a different project for one new directory.
  const ids = ["rain", "sun", "cloud", "snow"];
  const race = await Promise.all(ids.map((id, i) =>
    cli("moving", "--id", id, "--template", i % 2 ? "read" : "notes")));
  const winners = race.filter(result => result.kind === "created");
  assert.equal(winners.length, 1);
  assert.equal(race.filter(result => result.code === "exists").length, ids.length - 1);
  assert.equal(winners[0].appId, ids[race.indexOf(winners[0])]);
  await refusal("exists", "moving", "--dry-run");
  await refusal("exists", "moving");
  verify("moving", winners[0]);
  mkdirSync(path("empty"));
  await refusal("exists", "empty");
  assert.deepEqual(readdirSync(path("empty")), []);
  writeFileSync(path("file"), "keep");
  await refusal("exists", "file");
  assert.equal(readFileSync(path("file"), "utf8"), "keep");

  // Copies only. Exercise the three failure classes before any write.
  const notice = join(copy, "packs/vendor/NOTICE.md");
  writeFileSync(notice, readFileSync(notice, "utf8") + "\n");
  await refusal("changed", "moving", "--template", "read", "--expect", plan.digest);
  const archive = join(copy, "packs/vendor/jose.tgz");
  writeFileSync(archive, "partial transfer");
  await refusal("integrity", "damaged");
  rmSync(archive);
  await refusal("unavailable", "damaged");
  cpSync(join(kit, "packs/vendor/jose.tgz"), archive);
  const lock = join(copy, "packs/vendor/project-lock.json");
  const original = JSON.parse(readFileSync(lock));
  original.packages["node_modules/jose"].resolved = "file:other.tgz";
  writeFileSync(lock, JSON.stringify(original));
  await refusal("integrity", "damaged");
  writeFileSync(lock, "{");
  await refusal("integrity", "damaged");
  rmSync(lock);
  await refusal("unavailable", "damaged");
  assert(!existsSync(path("damaged")));
  const result = {projectVersion:1, frames:frames.length, reserved:reserved.length, attempts:race.length,
    winners:winners.length, errors:frames.filter(f => f.kind === "error").reduce((counts, f) => {
      counts[f.code] = 1 + (counts[f.code] ?? 0);
      return counts;
    }, {})};
  console.log(JSON.stringify(process.argv[2] === "--frames" ? frames : result));
} finally {
  rmSync(scratch, {recursive:true, force:true});
}
