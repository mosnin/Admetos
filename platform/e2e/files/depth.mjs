// A real webkitdirectory selection with two branches that would otherwise
// merge. The destination already contains 29 levels, leaving room for two.
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin } from "./local-client.mjs";

const owner = as("owner");
const id = randomUUID().slice(0, 6);
let parent = null;
for (let i = 0; i < 29; i++) {
  parent = (
    await owner.post("/folders", {
      name: i === 0 ? "Path test " + id : i === 28 ? "Travel receipts" : "Year " + (1994 + i),
      space: "private",
      parent,
    })
  ).id;
}
const list = async (folder = parent) => (await owner.get("?folder=" + folder)).items;
const read = async (file) => (await owner.request("/files/" + file.id + "/content")).text();
const usage = () => owner.get("/usage");
const before = await usage();
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1410, height: 1000 }, reducedMotion: "reduce" });
page.setDefaultTimeout(18000);
const quiet = [];
page.on("pageerror", (e) => quiet.push(e.message));
let commits = 0;
page.on("response", (r) => {
  if (r.ok() && r.url().endsWith("/complete") && r.request().method() === "POST") commits++;
});
const fileInput = page.getByLabel("Upload folder", { exact: true });
const review = page.getByRole("dialog", { name: "Review upload", exact: true });
const button = (name) => review.getByRole("button", { name, exact: true });
const path = await mkdtemp(join(tmpdir(), "admetos-depth-"));
const root = join(path, "Coast");
const fit = async () =>
  assert.ok(await review.evaluate((d) => d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/depth-" + engine + "-" + name + ".png" });
};
try {
  for (const month of ["April", "June"]) {
    const dir = join(root, month, "Survey", "Marsh");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "Map.txt"), month);
  }
  await writeFile(join(root, "Notes.txt"), "Two trips");
  await page.goto(origin + "/files?space=private&folder=" + parent);
  await fileInput.setInputFiles(root);
  await review.getByText("2 paths are too deep", { exact: true }).waitFor();
  await review.getByText(/4 folder levels selected · 2 available/).waitFor();
  assert.ok(await button("Upload here").isDisabled());
  await review.getByText(/Review path changes/).click();
  const entries = review.getByRole("list", { name: "Affected paths" });
  assert.equal(await entries.getByRole("listitem").count(), 2);
  assert.match(await entries.innerText(), /Survey \(2\)\/Marsh\/Map.txt/);
  assert.match(await entries.innerText(), /April\/Survey\/Marsh/);
  await review.getByRole("radio", { name: /Split into shorter paths/ }).check();
  assert.ok(await button("Upload here").isEnabled());
  await fit();
  await shot("split");
  await review.getByRole("radio", { name: /Only me/ }).check();
  await review.getByText(/4 folder levels selected · 31 available/).waitFor();
  assert.equal(await review.getByText(/too deep/).count(), 0);
  await button("Cancel").click();
  await review.waitFor({ state: "hidden" });
  assert.equal((await list()).length, 0);
  assert.equal((await usage()).reservedBytes, before.reservedBytes);
  assert.equal(commits, 0);
  await fileInput.setInputFiles(root);
  await review.getByText("2 paths are too deep", { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  await review.getByRole("radio", { name: /Skip 2 paths/ }).check();
  await fit();
  await review.getByRole("radio", { name: /Split into shorter paths/ }).check();
  await button("Upload here").click();
  await review.waitFor({ state: "hidden" });
  await page.getByText("3 files uploaded", { exact: true }).waitFor({ timeout: 40000 });
  assert.equal(commits, 3);
  const roots = await list();
  assert.deepEqual(roots.map((d) => d.name).sort(), ["Coast", "Survey", "Survey (2)"]);
  const contents = [];
  for (const name of ["Survey", "Survey (2)"]) {
    const subs = await list(roots.find((d) => d.name === name).id);
    assert.deepEqual(
      subs.map((d) => d.name),
      ["Marsh"],
    );
    const files = await list(subs[0].id);
    assert.equal(files.length, 1);
    contents.push(await read(files[0]));
  }
  assert.deepEqual(contents.sort(), ["April", "June"]);
  assert.equal(await read((await list(roots.find((d) => d.name === "Coast").id))[0]), "Two trips");
  assert.equal((await usage()).reservedBytes, before.reservedBytes);
  assert.deepEqual(quiet, []);
  console.log(
    engine,
    "native directory input, selected depth, reviewed paths, two matching branches, cancellation, private override, small layout and stored bytes passed",
  );
} catch (err) {
  console.error((await page.locator("body").innerText()).slice(-740), quiet);
  await shot("failed");
  throw err;
} finally {
  await browser.close();
  await rm(path, { recursive: true, force: true });
}
