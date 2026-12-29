// Never run against user storage. This uses a dedicated synthetic person's
// private Trash and checks that it is empty before seeding the test.
import { chromium, firefox, webkit } from "playwright-core";
import assert from "node:assert/strict";
import { as, origin, upload } from "./local-client.mjs";
import { randomUUID } from "node:crypto";

assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const identity = process.env.FILES_TRASH_FIXTURE ?? { chromium: "reader91", firefox: "reader92", webkit: "reader93" }[engine];
assert.match(identity, /^reader[7-9][0-9]$/);
const client = as(identity),
  tag = randomUUID().slice(0, 6);
const list = () => client.get("?space=private&trash=1");
const add = (name) => client.post("/folders", { space: "private", name });
const trash = (d) => client.post("/items/" + d.id + "/trash");
const restore = (d) => client.post("/items/" + d.id + "/restore");
assert.equal((await list()).items.length, 0);
const dir = await add("Records " + tag);
const total = process.env.FILES_TEST_SELECTION === "large" ? 103 : 3;
const later = await add("Added after review " + tag);
const before = await client.get("/usage");
for (let i = 0; i < 15; i += 3)
  await Promise.all(
    Array.from({ length: 3 }, (_, j) =>
      upload("Record " + (i + j) + ".txt", Buffer.from("value " + tag + " " + (i + j)), { folder: dir.id, space: "private" }, client),
    ),
  );
await trash(dir);
let first;
for (let i = 0; i < total; i += 4) {
  await Promise.all(
    Array.from({ length: Math.min(4, total - i) }, async (_, j) => {
      const d = await add("Old " + tag + " " + (i + j));
      if (i + j === 0) first = d;
      await trash(d);
    }),
  );
}
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({
  viewport: { width: 1270, height: 910 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": identity },
});
page.setDefaultTimeout(18000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const click = (root, name) => root.getByRole("button", { name, exact: true }).click();
const dialog = page.getByRole("dialog", { name: "Empty trash?" });
const progress = page.getByRole("region", { name: "Deletion progress" });
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/trash-" + engine + "-" + name + ".png" });
};
try {
  const url = origin + "/files?view=trash&space=private";
  await page.goto(url);
  await click(page, "Empty trash");
  await dialog.getByText(total + 1 + " entries", { exact: true }).waitFor();
  await dialog.getByText("Only me", { exact: true }).waitFor();
  await shot("review");
  await click(dialog, "Cancel");
  await dialog.waitFor({ state: "hidden" });
  await click(page, "Empty trash");
  await dialog.waitFor();
  await restore(first);
  await trash(first);
  await click(dialog, "Delete forever");
  await dialog.getByText(/selection changed or expired/).waitFor();
  await click(dialog, "Review again");
  await dialog.getByText(total + 1 + " entries", { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
  await shot("phone");
  await trash(later);
  const confirmed = page.waitForResponse((res) => res.url().endsWith("/actions") && res.request().postDataJSON()?.op === "trashConfirm");
  await click(dialog, "Delete forever");
  const receipt = await confirmed;
  assert.equal(receipt.ok(), true);
  const job = receipt.request().postDataJSON().id;
  // A previous receipt can have the same count. Wait for this refresh.
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("Added after review " + tag, { exact: true }).first().waitFor();
  await progress
    .getByRole("status")
    .getByText(new RegExp("^Delet(ing|ed) " + (total + 16) + " items$"))
    .waitFor();
  await page.reload();
  await progress
    .getByRole("status")
    .getByText(new RegExp("^Delet(ing|ed) " + (total + 16) + " items$"))
    .waitFor();
  await shot("progress");
  assert.ok(await progress.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  await progress
    .getByRole("status")
    .getByText("Deleted " + (total + 16) + " items", { exact: true })
    .waitFor({ timeout: 40000 });
  assert.deepEqual(
    (await list()).items.map((i) => i.id),
    [later.id],
  );
  const marks = await client.post("/actions", { op: "trashProgress", space: "private" });
  assert.ok(marks.some((m) => m.id === job && m.remaining === 0 && m.roots === total + 1 && m.files === 15));
  assert.equal((await client.get("/usage")).bytes, before.bytes);
  await restore(later);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "reviewed",
    total + 1,
    "roots and 15 files, canceled, invalidated a stale deletion, protected later entries and reopened progress after reload",
  );
} catch (err) {
  await shot("error");
  console.error((await page.locator("body").innerText()).slice(-770), errors);
  throw err;
} finally {
  await browser.close();
}
