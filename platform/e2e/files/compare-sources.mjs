import { randomUUID } from "node:crypto";
import { chromium, webkit, firefox } from "playwright-core";
import assert from "node:assert/strict";
import { origin, upload, as } from "./local-client.mjs";

const tag = randomUUID().slice(0, 7);
const owner = as("owner");
const word = "Launch";
const equal = "Launch requires sign-off from Operations.";
const shared = async (name, lines) => {
  const file = await upload(name + " " + tag + ".md", Buffer.from(lines.join("\r\n")), { space: "private" });
  const { share } = await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
  return { file, grant: share.id };
};
const north = await shared("North pier", [
  "Launch date is May 12, 2027.",
  "Launch budget is $12,450.50.",
  equal,
  "Training budget is $80.",
]);
const south = await shared("South pier", ["Launch date is 20 June 2027.", equal, "Launch budget is $2,500.", "Travel budget is $30."]);
const draft = await shared("Field guide", ["No related terms here."]);
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const desktop = { width: 1290, height: 890 };
const page = await browser.newPage({ viewport: desktop, reducedMotion: "reduce", extraHTTPHeaders: { "x-fixture-person": "member" } });
page.setDefaultTimeout(17500);
const errors = [],
  messages = [],
  checks = [],
  questions = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  const url = new URL(r.url());
  if (r.method() === "POST" && url.pathname.startsWith("/api/chat")) messages.push(url.pathname);
  if (r.method() !== "POST" || url.pathname !== "/api/drive/actions") return;
  const body = r.postDataJSON();
  if (body.op === "evidence") questions.push(body);
  if (body.op === "sourceAccess") checks.push(body);
});
const button = (name, host = page) => host.getByRole("button", { name, exact: true });
const click = (name, host) => button(name, host).click();
const panel = page.locator(".files-inquiry"),
  dialog = page.getByRole("dialog").filter({ has: panel });
const q = panel.getByLabel("Question for Files");
const result = panel.locator(".files-evidence");
const table = page.getByRole("region", { name: "Source comparison" });
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/answers-" + engine + "-" + name + ".png", animations: "disabled" });
};
const ask = async (text) => {
  await q.fill(text);
  await q.press("Enter");
  await result.waitFor();
};
try {
  await page.goto(origin + "/files?q=" + tag);
  await button(north.file.name).waitFor();
  await click("Review sources");
  await ask(word);
  await result.getByText("2 of 3 sources cited", { exact: false }).waitFor();
  await click("Compare sources", result);
  await table.waitFor();
  assert.equal(await table.getByRole("article").count(), 3);
  const price = table.getByRole("link", { name: /^\$12,450\.50 · North/ });
  const href = new URL(await price.getAttribute("href"), origin);
  assert.equal(href.searchParams.get("line"), "2");
  assert.equal(href.searchParams.get("version"), north.file.versionId);
  assert.equal(await table.getByRole("link", { name: /^20 June 2027 · South/ }).count(), 1);
  assert.equal(await table.getByRole("link", { name: /^May 12, 2027 · North/ }).count(), 1);
  await snap("desktop");
  await table.locator("summary").click();
  await table.locator("details article").getByText(equal, { exact: true }).waitFor();
  assert.equal(await table.locator("details a").count(), 2);
  await snap("same");
  await table.locator("summary").click();
  await page.setViewportSize({ width: 355, height: 783 });
  await table.getByRole("article", { name: north.file.name + " v1" }).scrollIntoViewIfNeeded();
  assert.equal(await panel.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), true);
  await snap("phone");
  await click("Ask a follow-up", result);
  assert.equal(await q.inputValue(), "");
  assert.equal(await panel.getByLabel("Keep previous topic").isChecked(), true);
  await ask("What about budget?");
  const body = await result.innerText();
  assert.ok(body.includes("$12,450.50") && body.includes("$2,500"));
  assert.ok(!body.includes("$30") && !body.includes("$80"));
  assert.equal(questions.at(-1).topic, word);
  await snap("follow");
  await panel.getByLabel("Keep previous topic").uncheck();
  await click("Ask Files", dialog);
  await result.getByText("Travel budget is $30.").waitFor();
  assert.equal(questions.at(-1).topic, undefined);
  await panel.locator(".files-inquiry-history summary").click();
  await panel.locator(".files-inquiry-history button").filter({ hasText: "Topic · Launch" }).click();
  assert.equal(await q.inputValue(), "What about budget?");
  assert.equal(await panel.getByLabel("Keep previous topic").isChecked(), true);
  await page.setViewportSize(desktop);
  await click("Open in Chat", dialog);
  await page.waitForURL("**/chat");
  await q.waitFor();
  assert.equal(await q.inputValue(), "What about budget?");
  assert.equal(await panel.getByLabel("Keep previous topic").isChecked(), true);
  await click("Ask Files", dialog);
  await result.getByText("Launch budget is $2,500.").waitFor();
  assert.ok(!(await result.innerText()).includes("$30"));
  await owner.post("/shares/" + south.grant + "/revoke");
  await click("Compare sources", result);
  await result.getByText(/1 changed or unavailable/).waitFor();
  assert.ok(!(await panel.innerText()).includes(south.file.name));
  assert.ok(!(await panel.innerText()).includes("$2,500"));
  assert.equal(await panel.locator(".files-inquiry-history").count(), 0);
  assert.equal(await table.count(), 0);
  await snap("access");
  await click("Compare sources", result);
  await click("Ask about this file · " + north.file.name, table);
  await ask("Launch");
  assert.equal(questions.at(-1).files.length, 1);
  assert.deepEqual(questions.at(-1).files[0], { id: north.file.id, version: north.file.versionId });
  await upload(north.file.name, Buffer.from("Launch is cancelled."), {
    space: "private",
    replace: north.file.id,
    baseVersionId: north.file.versionId,
  });
  await click("Check again", dialog);
  await result.getByText(/1 changed or unavailable/).waitFor();
  assert.ok(!(await panel.innerText()).includes("$12,450.50"));
  assert.ok(!(await panel.innerText()).includes("cancelled"));
  await click("Done", dialog);
  await click("Ask Files");
  await q.waitFor();
  assert.equal(await q.inputValue(), "");
  assert.equal(await panel.locator(".files-inquiry-history").count(), 0);
  assert.equal(checks.length >= 3, true);
  for (const body of checks) assert.deepEqual(Object.keys(body).sort(), ["actor", "files", "op"]);
  assert.ok(!page.url().includes("Launch") && !page.url().includes(tag));
  assert.deepEqual(messages, []);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Compare exact passages, dates and amounts, single-source and topic follow-ups, Chat handoff, permission-only refresh, replacement, revoked source and no agent transcript passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-940), errors);
  await snap("error");
  throw e;
} finally {
  await browser.close();
}
