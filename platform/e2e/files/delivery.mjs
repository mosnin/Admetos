import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { origin, as, upload } from "./local-client.mjs";

const o = as("owner"),
  m = as("member"),
  tag = randomUUID().slice(0, 7);
const name = "Review" + tag + ".txt";
const file = await upload(name, Buffer.from("Editorial memo\n" + "Review this passage.\n".repeat(2500) + "End of memo"), { space: "private" });
const ruleName = "Restricted downloads " + tag;
const api = (body) => o.post("/actions", body);
const label = await api({ op: "defineLabel", name: "Classification " + tag, choices: ["Internal", "Public"] });
assert.equal((await api({ op: "label", id: label.id, value: "Internal", ids: [file.id] })).changed, 1);
await o.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
async function actor(user) {
  const page = await browser.newPage({
    extraHTTPHeaders: { "x-fixture-person": user },
    viewport: { width: 1370, height: 917 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  return page;
}
const owner = await actor("owner"),
  member = await actor("member");
const btn = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => btn(p, name).click();
const snap = async (p, s) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + s + ".png" });
};
const open = async (p) => p.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
const content = "/files/" + file.id + "/content?v=" + file.versionId;
const article = owner.locator(".files-rules article").filter({ hasText: ruleName }).first();
try {
  await owner.goto(origin + "/files?q=Review" + tag);
  await click(owner, "Actions for " + name);
  await owner.getByRole("menuitem", { name: "Share", exact: true }).click();
  await owner.getByText(/Download, copy and print/).click();
  await owner.getByLabel("Download originals").check();
  await owner.getByRole("checkbox", { name: "Print", exact: true }).check();
  assert.ok(await owner.getByLabel("Save offline").isDisabled());
  await snap(owner, "delivery-controls");
  await click(owner, "Save restrictions");
  await owner.getByText("Restrictions saved").waitFor();
  await click(owner, "Done");
  await open(member);
  const view = member.getByLabel("Restricted preview");
  await view.getByText(/Showing the first 32/).waitFor();
  assert.match(await view.innerText(), /Editorial memo/);
  assert.doesNotMatch(await view.innerText(), /End of memo/);
  assert.equal(await btn(member, "Print current preview").count(), 0);
  assert.equal(await member.getByRole("link", { name: /download/i }).count(), 0);
  await snap(member, "delivery-reader");
  await m.request(content, undefined, 403);
  await m.request(content + "&download=1", undefined, 403);
  await owner.addInitScript(() => {
    window.print = () => {
      window.printed = document.querySelector(".files-print-page")?.textContent;
      window.dispatchEvent(new Event("afterprint"));
    };
  });
  await open(owner);
  await owner.locator(".files-stage .files-text").first().waitFor();
  await click(owner, "Print current preview");
  await owner.waitForFunction(() => window.printed?.includes("Editorial memo"), null, { timeout: 4000 });
  assert.equal(await owner.locator(".files-print-page").count(), 0);
  await owner.goto(origin + "/files");
  await click(owner, "Files settings");
  await owner.getByRole("menuitem", { name: "Data protection" }).click();
  await click(owner, "New rule");
  await owner.getByLabel("Rule name").fill(ruleName);
  await owner.getByRole("combobox", { name: /Scope/ }).selectOption(label.id);
  await owner.getByLabel("Label value").selectOption("Internal");
  await owner.getByLabel("Download originals").check();
  await owner.getByRole("combobox", { name: /Mode/ }).selectOption("block");
  await owner.getByLabel(/This affects current/).check();
  await snap(owner, "delivery-admin");
  await click(owner, "Save rule");
  await article.getByText(/Enforcing/).waitFor();
  await o.request(content, undefined, 403);
  await click(article, "Add exception");
  await owner.getByLabel("File or folder ID").fill(file.id);
  await owner.getByLabel("Reason for workspace managers").fill("Final review of the report");
  await click(owner, "Allow temporarily");
  await btn(owner, "End exception").waitFor();
  assert.ok((await (await o.request(content)).text()).endsWith("End of memo"));
  await m.request(content, undefined, 403);
  await snap(owner, "delivery-exception");
  await click(owner, "End exception");
  await btn(owner, "End exception").waitFor({ state: "detached" });
  await o.request(content, undefined, 403);
  await click(article, "Remove");
  await click(owner, "Remove rule");
  await article.waitFor({ state: "detached" });
  await o.request(content);
  await m.request(content, undefined, 403);
  assert.deepEqual(errors, []);
  console.log("Restricted previews, print cleanup, raw content, label policy and a time-limited exception passed");
} catch (error) {
  for (const [p, title] of [
    [owner, "manager"],
    [member, "viewer"],
  ]) {
    console.error((await p.locator("body").innerText()).slice(-430));
    await snap(p, "delivery-" + title + "-error");
  }
  console.error(errors);
  throw error;
} finally {
  await browser.close();
  for (const r of (await api({ op: "dataRules" })).items) if (r.name === ruleName) await api({ op: "removeRule", id: r.id });
}
