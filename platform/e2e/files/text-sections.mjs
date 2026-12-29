import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const tag = randomUUID().slice(0, 8),
  owner = as("owner"),
  member = as("member");
const KiB = 1024,
  MiB = 1024 * KiB;
const early = "first" + tag,
  late = "after" + tag,
  tail = "dunes" + tag,
  split = "summit" + tag,
  outside = "hidden" + tag;
const content = Buffer.alloc(8 * MiB + 2048, 32);
content.write("Survey measurements " + early + "\n");
content.write(late + " area\n", 40960);
content.write("Early warning " + split + " landscape tree\n", 512 * KiB - 18);
content.write("West station — " + tail + " and valley floor", 8 * MiB - 146);
content.write("Unindexed " + outside, 8 * MiB + 64);
const mark = performance.now();
const file = await upload("Survey " + tag + ".txt", content, { space: "private" });
const index = async () => owner.post("/actions", { op: "index", id: file.id });
const official = await index();
const find = async (text, actor = owner) =>
  (await actor.get("?view=search&q=" + encodeURIComponent(text))).items.filter((v) => v.id === file.id);
const deadline = Date.now() + 45000;
let result = official;
while (result.status === "pending" && Date.now() < deadline) {
  await pause(200);
  result = await index();
}
console.log("long document", file.id, "from", official, "to", result, Math.round(performance.now() - mark), "ms");
assert.equal(result.bytes, 8 * MiB);
assert.equal(result.status, "partial");
assert.equal(result.interrupted, false);
for (const term of [early, late, tail, early + " " + tail, '"' + split + ' landscape"']) {
  const matches = await find(term);
  assert.equal(matches.length, 1, term);
  assert.ok(
    matches[0].snippet?.includes(term.includes(tail) ? tail : term.includes(split) ? split : term),
    term + " expected a matching excerpt, got " + matches[0].snippet,
  );
}
assert.deepEqual(await find(early + " -" + tail), []);
assert.deepEqual(await find(outside), []);
assert.deepEqual(await find(tail, member), []);
const share = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
assert.equal((await find(tail, member)).length, 1);
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const p = await browser.newPage({
  viewport: { width: 1320, height: 889 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": "member" },
});
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
p.setDefaultTimeout(14000);
const snap = async (n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/sections-" + engine + "-" + n + ".png", animations: "disabled" });
};
try {
  await p.goto(origin + "/files?q=" + tail);
  await p
    .getByText(tail + " and valley floor", { exact: false })
    .first()
    .waitFor();
  await p.getByText(file.name, { exact: true }).first().hover();
  await p.getByRole("button", { name: "Inspect " + file.name, exact: true }).click();
  await p.getByText(/Search limit reached/).waitFor();
  await snap("details");
  await owner.post("/shares/" + share.share.id + "/revoke");
  await p.reload();
  await p.getByRole("heading", { name: "Search results" }).waitFor();
  await p
    .getByText(/No results|No matches|No files found|No matching|No items/)
    .first()
    .waitFor();
  assert.ok(!(await p.locator("body").innerText()).includes("valley floor"));
  assert.deepEqual(await find(tail, member), []);
  await upload(file.name, Buffer.from("Fresh survey"), { space: "private", replace: file.id, baseVersionId: file.versionId });
  assert.deepEqual(await find(tail), []);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "8 MiB search, split phrase, disjoint terms, exclusions, coverage, named access, loss on revoke and replacement passed",
  );
} catch (e) {
  await snap("error");
  console.error((await p.locator("body").innerText()).slice(-800), errors);
  throw e;
} finally {
  await browser.close();
}
