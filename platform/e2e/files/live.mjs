import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member");
const name = "Field notes " + randomUUID().slice(0, 6) + ".md";
const original =
  "# Field notes\r\n\r\n## Route\r\n\r\nWalk the river path.\r\n\r\n" +
  String.fromCharCode(96).repeat(3) +
  "js\r\nconst trail = 4;\r\n" +
  String.fromCharCode(96).repeat(3);
const doc = await upload(name, Buffer.from(original), { space: "private" });
const grant = (await owner.post("/items/" + doc.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "editor" })).share.id;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
async function page(user, width) {
  const p = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce", extraHTTPHeaders: { "x-fixture-person": user } });
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(12000);
  return p;
}
const a = await page("owner", 1366),
  b = await page("member", 405);
const button = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => button(p, name).click();
const area = (p) => p.getByLabel("Shared text", { exact: true });
const lines = (p) =>
  area(p)
    .locator(".cm-line")
    .allTextContents()
    .then((ls) => ls.join("\n"));
const synced = (p) => p.getByText("Synced with editors", { exact: true }).waitFor();
const snap = async (p, s) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + s + ".png" });
};
const waitText = async (p, s) =>
  p.waitForFunction((value) => document.querySelector(".files-live-document .cm-content")?.textContent?.includes(value), s, { timeout: 12000 });
const join = async (p) => {
  await p.goto(origin + "/files?item=" + encodeURIComponent(doc.urn));
  await click(p, "Edit file");
  await click(p, "Edit together");
  await click(p, "Join session");
  await area(p).waitFor();
  await synced(p);
};
const add = async (p, at, str) => {
  await area(p).focus();
  await p.keyboard.press(at === "end" ? "Control+End" : "Control+Home");
  await p.keyboard.insertText(str);
};
try {
  await Promise.all([join(a), join(b)]);
  await a.locator(".files-live-people span").nth(1).waitFor();
  await Promise.all([add(a, "start", "Updates for the team\n\n"), add(b, "end", "\n\nBring boots.")]);
  await Promise.all([waitText(b, "Updates for the team"), waitText(a, "Bring boots.")]);
  await Promise.all([synced(a), synced(b)]);
  assert.equal(await lines(a), await lines(b));
  await a.locator(".files-live-caret").first().waitFor({ state: "attached" });
  await snap(a, "live-shared");
  await snap(b, "live-mobile");
  assert.equal(
    await b
      .locator(".files-window-frame")
      .last()
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    true,
  );
  await b.context().setOffline(true);
  await b.getByText(/Disconnected/).waitFor();
  await add(b, "end", "\nCheck the bridge.");
  await add(a, "start", "Saturday\n");
  await synced(a);
  await b.context().setOffline(false);
  await Promise.all([waitText(b, "Saturday"), waitText(a, "Check the bridge.")]);
  await Promise.all([synced(a), synced(b)]);
  assert.equal(await lines(a), await lines(b));
  await click(a, "Undo");
  await b.waitForFunction(() => !document.querySelector(".files-live-document").textContent.includes("Saturday"));
  assert.match(await lines(b), /Check the bridge/);
  await click(a, "Redo");
  await waitText(b, "Saturday");
  await Promise.all([synced(a), synced(b)]);
  await click(a, "Publish version");
  await add(b, "end", "\nAfter review.");
  await a.getByText(/text changed while you were reviewing/).waitFor();
  assert.ok(await button(a, "Publish").isDisabled());
  await click(a, "Cancel");
  await waitText(a, "After review.");
  await Promise.all([synced(a), synced(b)]);
  const expected = (await lines(a)).replaceAll("\n", "\r\n");
  assert.ok(expected.includes(original));
  assert.equal((await member.get("/files/" + doc.id)).versions.length, 1);
  await click(a, "Publish version");
  await click(a, "Publish");
  await b.getByText("A newer version is available", { exact: true }).waitFor();
  const result = await owner.get("/files/" + doc.id);
  assert.equal(result.versions.length, 2);
  const read = async (id) => (await owner.request("/files/" + doc.id + "/content?v=" + id)).text();
  assert.equal(await read(result.item.versionId), expected);
  assert.equal(await read(doc.versionId), original);
  await click(b, "Open latest");
  await button(b, "Edit file").waitFor();
  await join(b);
  await b.context().setOffline(true);
  await b.getByText(/Disconnected/).waitFor();
  await add(b, "end", "\nMy unsent note.");
  const replacement = await upload(name, Buffer.from("Replaced by another editor"), {
    space: "private",
    replace: doc.id,
    baseVersionId: result.item.versionId,
  });
  await b.context().setOffline(false);
  await b.getByText("A newer version is available", { exact: true }).waitFor();
  await click(b, "Keep a copy");
  await click(b, "Continue privately");
  assert.match(await b.getByLabel("Document content", { exact: true }).inputValue(), /My unsent note/);
  await click(b, "Save copy");
  await button(b, "Save copy").waitFor({ state: "detached" });
  const matches = (await member.get("?space=private")).items;
  assert.ok(matches.some((row) => row.name === "Copy of " + name && row.id !== doc.id));
  assert.equal(await read(replacement.versionId), "Replaced by another editor");
  await join(b);
  await add(b, "end", "\nDo not publish this.");
  await synced(b);
  await owner.post("/shares/" + grant + "/revoke");
  await b.getByText("Editing access ended", { exact: true }).waitFor();
  assert.equal(await area(b).isVisible(), false);
  assert.equal(await button(b, "Keep a copy").count(), 0);
  await member.request("/files/" + doc.id, undefined, 404);
  assert.equal(await read(result.item.versionId), expected);
  assert.deepEqual(errors, []);
  console.log(
    "Live desktop and phone cursors, concurrent Markdown, offline rebase, local Undo, CRLF, single publication, offline conflict recovery and editor revocation passed",
  );
} catch (e) {
  for (const [p, title] of [
    [a, "a"],
    [b, "b"],
  ]) {
    console.error((await p.locator("body").innerText()).slice(-550));
    await snap(p, "live-" + title + "-error");
  }
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
