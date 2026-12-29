import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const GiB = 1024 ** 3;
try {
  for (const [user, price] of [
    ["owner", "$1.98"],
    ["personal", "$0.18"],
  ]) {
    const account = as(user);
    const before = await account.get("/usage");
    const page = await browser.newPage({
      viewport: { width: user === "personal" ? 390 : 1280, height: 860 },
      extraHTTPHeaders: { "x-fixture-person": user },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(10000);
    const button = (name) => page.getByRole("button", { name, exact: true });
    const capture = async (name) => {
      if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/costs-" + name + ".png" });
    };
    await page.goto(origin + "/files?view=storage");
    const location = page.getByText("Where is my data stored?", { exact: true });
    await location.click();
    await page.getByText(/No specific storage region has been verified/).waitFor();
    if (user === "personal") await capture("storage-location");
    await location.click();
    await button("Storage costs").click();
    const dialog = page.getByRole("dialog", { name: "Storage costs" });
    await dialog.getByText("Today’s peak", { exact: true }).waitFor();
    await capture(user + "-history");
    await dialog.getByRole("button", { name: "Done" }).click();
    // The actual ledger and replay case is in files-settlement.test.ts.
    // Add display-only sample dates so a fresh UTC day has a printable
    // statement and both settled and refused rows on each screen size.
    const actionPath = origin + "/api/drive/actions";
    await page.route(actionPath, async (route) => {
      if (route.request().postDataJSON()?.op !== "storageHistory") return route.continue();
      const response = await route.fetch();
      const data = await response.json();
      const row = { peak: GiB * 31, micros: 20000, estimated: false };
      await route.fulfill({
        response,
        json: {
          ...data,
          rows: [
            { ...row, day: "2026-11-26", state: "pending", estimated: true },
            { ...row, day: "2026-11-25", state: "refused", attempts: 1, refusal: "over_per_action_cap" },
            { ...row, day: "2026-11-24", state: "charged", attempts: 2, receipt: "led_files_example" },
          ],
        },
      });
    });
    await button("Storage costs").click();
    await button("Refresh costs").click();
    await page.getByLabel("Refused on 2026-11-25").click();
    await page.getByText(/exceeded the per-action limit/).waitFor();
    await page.getByLabel("Charged on 2026-11-24").click();
    await page.getByText("led_files_example").waitFor();
    await dialog.getByText(/Confirmed charges on this page · \$0.02\./).waitFor();
    const ledger = dialog.getByRole("table", { name: "Daily storage charges" }).locator("..");
    for (const width of user === "personal" ? [320, 360, 390] : [1280]) {
      await page.setViewportSize({ width, height: 860 });
      assert.ok(await ledger.evaluate((node) => node.scrollWidth <= node.clientWidth + 1), "Storage history fits at " + width);
      await ledger.evaluate((node) => (node.scrollTop = 0));
    }
    await capture(user + "-example");
    const [download] = await Promise.all([page.waitForEvent("download"), button("Export this page as CSV").click()]);
    const csv = await readFile(await download.path(), "utf8");
    assert.equal(csv.split("\r\n").length, 4);
    assert.match(csv, /"0\.020000","no","charged","2","","led_files_example"/);
    assert.match(csv, /over_per_action_cap/);
    await page.unroute(actionPath);
    await dialog.getByRole("button", { name: "Done" }).click();
    await button("Change storage limit").click();
    const cap = page.getByRole("dialog", { name: "Change storage limit" });
    await cap.getByText(price + " / 30 days", { exact: true }).waitFor();
    await capture(user + "-caps");
    if (before.bytes + before.reservedBytes < GiB && before.quota !== GiB) {
      await button("Use included storage only").click();
      assert.equal(await page.getByLabel("Storage limit in GiB", { exact: true }).inputValue(), "1");
      try {
        await button("Save limit").click();
        await page.getByText("Limit saved").waitFor();
        assert.equal((await account.get("/usage")).quota, GiB);
        await account.request("/uploads", { name: "Overflow.bin", bytes: GiB + 1 }, 413);
        const after = await account.get("/usage");
        assert.equal(after.reservedBytes, before.reservedBytes);
      } finally {
        await account.post("/quota", { bytes: before.quota });
      }
    }
    await page.close();
  }
  await as("member").request("/actions", { op: "storageHistory" }, 403);
  console.log("Account and workspace capacity comparison, daily statement privacy, included cap and oversized reservation release passed");
} finally {
  await browser.close();
}
