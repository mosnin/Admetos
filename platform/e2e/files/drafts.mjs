import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member"),
  token = randomUUID().slice(0, 8);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({ viewport: { width: 1366, height: 910 }, reducedMotion: "reduce" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(9000);
const btn = (name) => page.getByRole("button", { name, exact: true });
const input = (name) => page.getByLabel(name, { exact: true });
const menu = (name) => page.getByRole("menuitem", { name, exact: true });
const lists = () => owner.post("/actions", { op: "drafts" });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
try {
  const name = "Private draft " + token + ".md";
  const doc = await upload(name, Buffer.from("Original\r\nText"), { space: "workspace" });
  await page.goto(origin + "/files?item=" + encodeURIComponent(doc.urn));
  await btn("Edit file").click();
  await input("Document content").fill("Edited\nFrom phone " + token);
  await page.getByText("Private draft saved · 7 days").waitFor();
  const saved = (await lists()).find((d) => d.name === name);
  assert.ok(saved);
  assert.equal(
    (await member.post("/actions", { op: "drafts" })).some((row) => row.id === saved.id),
    false,
  );
  await member.request("/actions", { op: "readDraft", id: saved.id, revision: saved.revision }, 404);
  assert.equal(
    (await owner.post("/actions", { op: "readDraft", id: saved.id, revision: saved.revision })).text,
    "Edited\r\nFrom phone " + token,
  );
  await upload(name, Buffer.from("Third party"), { space: "workspace", replace: doc.id, baseVersionId: doc.versionId });
  await page.goto(origin + "/files");
  await page.getByRole("button", { name: /Continue editing/ }).click();
  const draft = page.locator(".files-working-list section").filter({ hasText: name });
  await draft.getByText(/newer version exists/).waitFor();
  await snap("draft-review");
  await draft.getByRole("button", { name: "Resume editing" }).click();
  await btn("Save copy").waitFor();
  assert.equal(await input("Document content").inputValue(), "Edited\nFrom phone " + token);
  await btn("Save copy").click();
  const viewer = page.locator(".files-viewer");
  await viewer
    .getByText("Copy of " + name, { exact: true })
    .first()
    .waitFor();
  assert.equal(
    (await lists()).some((d) => d.id === saved.id),
    false,
  );
  assert.equal((await owner.get("/files/" + doc.id)).version, 2);
  const copy = (await owner.get("?q=" + token + "&view=search")).items.find((d) => d.name === "Copy of " + name);
  assert.equal(copy.space, "private");
  assert.equal(await (await owner.request("/files/" + copy.id + "/content")).text(), "Edited\r\nFrom phone " + token);
  await btn("Close preview").click();
  await btn("New").click();
  await menu("Code snippet").click();
  const code = "helper-" + token + ".ts";
  await input("File name").fill(code);
  await input("Code snippet content").fill("export const x = 2;");
  await btn("Cancel").click();
  await btn("Keep draft").click();
  await page.locator(".files-window[data-editor=true]").waitFor({ state: "hidden" });
  await page.reload();
  await btn("Files settings").click();
  await menu("Private drafts").click();
  await page.locator(".files-working-list section").filter({ hasText: code }).getByRole("button", { name: "Resume editing" }).click();
  assert.equal(await input("Code snippet content").inputValue(), "export const x = 2;");
  await btn("Cancel").click();
  await btn("Discard").click();
  await page.locator(".files-window[data-editor=true]").waitFor({ state: "hidden" });
  assert.equal(
    (await lists()).some((d) => d.name === code),
    false,
  );
  assert.deepEqual(errors, []);
  console.log("Draft autosave, access, private recovery, stale base, CRLF, keep and discard passed");
} catch (e) {
  console.error(e.message.slice(0, 530), e.stack?.split("\n").at(-1), (await page.locator("body").innerText()).slice(-580), errors.slice(-2));
  await snap("draft-failure");
  process.exitCode = 1;
} finally {
  await browser.close();
}
