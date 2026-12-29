// Isolated loopback quota fixture only. A manager opens a stale form before
// another administrator grants the request, then tries to change the limit.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const person = process.env.FILES_CAPACITY_PERSON || "member";
const GiB = 1024 ** 3;
const owner = as("owner"),
  member = as(person);
const before = await owner.get("/usage");
const prior = Math.max(GiB, Math.ceil((before.bytes + before.reservedBytes) / GiB) * GiB);
const wanted = prior + 4 * GiB;
assert.equal(new URL(origin).hostname, "127.0.0.1");
assert(wanted <= 100 * GiB);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const open = async (testActor, phone = false) => {
  const page = await browser.newPage({
    viewport: phone ? { width: 360, height: 820 } : { width: 1280, height: 875 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": testActor },
  });
  page.setDefaultTimeout(24000);
  page.on("pageerror", (e) => errors.push(e.message));
  return page;
};
const p = await open(person, true);
const manager = await open("owner");
const other = await open("reviewer");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const dialog = (page, title = "Storage requests") => page.getByRole("dialog", { name: title, exact: true });
const submit = async (page, name, op) => {
  const [r] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/actions") && r.request().postDataJSON()?.op === op),
    click(dialog(page, op === "decideCapacity" ? "Review storage request" : "Storage requests"), name),
  ]);
  assert.equal(r.status(), 200);
  return r.json();
};
const snap = async (page, n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.FILES_CAPTURE_DIR, "capacity-" + engine + "-" + n + ".png"), animations: "disabled" });
};
const current = () => member.post("/actions", { op: "capacityRequests" });
const storage = origin + "/files?view=storage";
const inbox = origin + "/files?view=inbox";
try {
  await owner.post("/quota", { bytes: prior });
  await p.goto(storage);
  const ask = p.getByRole("button", { name: /^(Request more storage|Storage requests)$/ });
  await ask.click();
  const d = dialog(p);
  const input = d.getByLabel("Requested total in GiB");
  await input.fill("101");
  assert(await button(p, "Send request").isDisabled());
  await input.fill(String(wanted / GiB));
  await d.getByLabel("What is the space for?").selectOption("media");
  const price = "$" + ((wanted / GiB - 1) * 0.02).toFixed(2) + " / 30 days";
  await d.getByText(price, { exact: true }).waitFor();
  assert(await d.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await snap(p, "request");
  const { id } = await submit(p, "Send request", "askCapacity");
  await d.getByText(/Waiting for a decision/).waitFor();
  await snap(p, "pending");
  assert.equal((await owner.get("/usage")).quota, prior);
  await member.request("/actions", { op: "decideCapacity", accept: true, id, prior, wanted }, 403);
  assert.deepEqual((await as("reader90").post("/actions", { op: "capacityRequests" })).requests, []);
  await other.goto(storage);
  await click(other, "Change storage limit");
  const stale = dialog(other, "Change storage limit");
  await stale.getByLabel("Storage limit in GiB", { exact: true }).fill(String(prior / GiB + 1));
  await manager.goto(inbox);
  await manager.getByText("Review storage requests", { exact: true }).waitFor();
  await snap(manager, "inbox");
  await click(manager, "Storage requests");
  const queue = dialog(manager);
  await queue.getByText("Images or recordings", { exact: false }).first().waitFor();
  if (person === "member") await queue.getByText(/Lena/).first().waitFor();
  await click(queue, "Review");
  const review = dialog(manager, "Review storage request");
  await review.getByText(price, { exact: true }).waitFor();
  await snap(manager, "review");
  await submit(manager, "Raise limit", "decideCapacity");
  await dialog(manager)
    .getByText(/Workspace limit raised/)
    .waitFor();
  assert.equal((await owner.get("/usage")).quota, wanted);
  // The second admin must not replace a newer setting without review.
  if (await button(stale, "Save limit").isEnabled()) await click(stale, "Save limit");
  await stale.getByText(/usage has changed|limit changed/).waitFor();
  assert.equal((await owner.get("/usage")).quota, wanted);
  await p.goto(inbox);
  await p.getByText("Storage request updated", { exact: true }).waitFor();
  await click(p, "Storage requests");
  await d.getByText(/Approved ·/).waitFor();
  await snap(p, "result");
  await submit(p, "Mark as read", "readCapacity");
  assert((await current()).own.seen);
  assert.equal((await owner.get("/usage")).reservedBytes, before.reservedBytes);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Mobile request, ceiling and cost, member privacy, manager inbox, approval, stale admin rejection and acknowledgement passed",
  );
} catch (e) {
  for (const [label, page] of [
    ["requester", p],
    ["owner", manager],
    ["other", other],
  ]) {
    console.error(label, (await page.locator("body").innerText()).slice(-390), errors);
    await snap(page, label + "-failed");
  }
  throw e;
} finally {
  await browser.close();
  const mine = (await current()).own;
  if (mine?.state === "pending") await member.post("/actions", { op: "withdrawCapacity", id: mine.id });
  await owner.post("/quota", { bytes: before.quota });
}
