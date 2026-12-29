import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";
import assert from "node:assert/strict";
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
    const location=page.getByText("Where is my data stored?",{exact:true});
    await location.click();
    await page.getByText(/No specific storage region has been verified/).waitFor();
    if(user==="personal")await capture("storage-location");
    await location.click();
    await button("Storage costs").click();
    const dialog = page.getByRole("dialog", { name: "Storage costs" });
    await dialog.getByText("Today’s peak", { exact: true }).waitFor();
    await capture(user + "-history");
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
