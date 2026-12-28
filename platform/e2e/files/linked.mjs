import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { as, origin } from "./local-client.mjs";
import { filesReferenceUrl } from "../../packages/sdk/dist/files.js";

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const ctx = await browser.newContext({ viewport: { width: 1360, height: 930 }, reducedMotion: "reduce" });
const page = await ctx.newPage();
page.setDefaultTimeout(11000);
const title = "River study",
  ref = "urn:admetos:notes:paper:example",
  outside = "https://notes.example.test/paper/example";
const errors = [],
  requests = [];
page.on("pageerror", (e) => errors.push(e.message));
const owner = as("owner"),
  member = as("member");
const button = (n) => page.getByRole("button", { name: n, exact: true });
const snap = async (tag) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/linked-" + tag + ".png" });
};
const pin = page
  .locator(".files-linked")
  .getByRole("button", { name: /River study/ })
  .first();
const list = { op: "linkedItems", location: "private" };
const setCard = (active = true) => page.setExtraHTTPHeaders(active ? {} : { "x-test-card": "removed" });
await ctx.route("https://**/*", (route) => {
  requests.push(route.request().url());
  if (route.request().url() === outside) return route.fulfill({ contentType: "text/html", body: "Notes on River study" });
  return route.abort();
});
try {
  const before = await owner.get("/usage");
  const u = new URL(filesReferenceUrl(ref, "org_studio"));
  await page.goto(origin + u.pathname + u.search);
  assert.equal(await page.getByLabel("Admetos link or record URN").inputValue(), ref);
  await button("Check link").click();
  await page.getByText(title, { exact: true }).first().waitFor();
  await button("Add shortcut").click();
  await pin.waitFor();
  assert.deepEqual(requests, []);
  const first = (await owner.post("/actions", list)).items.find((i) => i.target?.name === title);
  assert.ok(first);
  assert.ok(!JSON.stringify(first).includes(ref));
  assert.ok(!JSON.stringify(first).includes(outside));
  assert.deepEqual(await member.post("/actions", list), { items: [] });
  const gone = await (await owner.request("/actions", list, 200, { "x-test-card": "removed" })).json();
  assert.deepEqual(
    gone.items.find((i) => i.id === first.id),
    { id: first.id },
  );
  await pin.click();
  await snap("confirm");
  await setCard(false);
  await button("Open in Notes").click();
  await page.getByText(/This item changed or is unavailable/).waitFor();
  assert.deepEqual(requests, []);
  await button("Cancel").click();
  await page.reload();
  await page.locator(".files-linked").getByText("Item unavailable", { exact: true }).first().waitFor();
  assert.equal(await pin.count(), 0);
  await setCard();
  await page.reload();
  await pin.click();
  const [tab] = await Promise.all([page.waitForEvent("popup"), button("Open in Notes").click()]);
  await tab.getByText("Notes on River study").waitFor();
  assert.equal(await tab.evaluate(() => window.opener === null), true);
  await tab.close();
  await page.bringToFront();
  assert.deepEqual(requests, [outside]);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Files settings").click();
  await page.getByRole("menuitem", { name: "App shortcuts", exact: true }).click();
  const manager = page.getByRole("dialog", { name: "App shortcuts" });
  await manager.getByRole("button", { name: /River study/ }).click();
  await snap("mobile");
  await button("Remove shortcut").click();
  await manager.getByText(/To link a record/).waitFor();
  await button("Done").click();
  assert.deepEqual(await owner.post("/actions", list), { items: [] });
  await button("New").click();
  await page.getByRole("menuitem", { name: "Add app shortcut" }).click();
  await page.getByLabel("Admetos link or record URN").fill("https://random.invalid/report");
  await button("Check link").click();
  await page.getByText(/Check the link, your access/).waitFor();
  assert.equal((await owner.get("/usage")).bytes, before.bytes);
  assert.deepEqual(errors, []);
  console.log(
    "Personal app link, unavailable record masking, live access recheck, verified external launch, private removal and mobile management passed",
  );
} catch (e) {
  console.error(errors, requests, (await page.locator("body").innerText()).slice(-750));
  await snap("error");
  throw e;
} finally {
  await browser.close();
}
