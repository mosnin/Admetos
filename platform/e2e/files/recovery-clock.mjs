import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const tag = randomUUID().slice(0, 8),
  owner = as("owner");
const folder = await owner.post("/folders", { space: "private", name: "Recovery clock " + tag });
const file = await upload("Journal " + tag + ".txt", Buffer.from("Retain these bytes."), { space: "private", folder: folder.id });
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const zones = [
  {
    timezoneId: "America/Los_Angeles",
    gap: "2024-03-10T02:10",
    repeated: "2024-11-03T01:27:05.970",
    first: "2024-11-03T08:27:05.970Z",
    second: "2024-11-03T09:27:05.970Z",
  },
  {
    timezoneId: "Australia/Lord_Howe",
    gap: "2024-10-06T02:15",
    repeated: "2024-04-07T01:37:05.003",
    first: "2024-04-06T14:37:05.003Z",
    second: "2024-04-06T15:07:05.003Z",
  },
];
try {
  for (const { timezoneId, gap, repeated, first, second } of zones) {
    const page = await browser.newPage({ viewport: { width: 1278, height: 898 }, timezoneId, locale: "en-US", reducedMotion: "reduce" });
    page.setDefaultTimeout(18000);
    page.on("pageerror", (e) => errors.push(e.name));
    if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
    const calls = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/actions")) {
        const a = r.postDataJSON();
        if (a.op === "previewRecovery") calls.push(a.at);
        if (a.op === "runRecovery") errors.push("Unexpected restore");
      }
    });
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog", { name: "File recovery", exact: true });
    const field = dialog.getByLabel("Restore as of", { exact: true });
    const offset = dialog.getByLabel("Restore time offset", { exact: true });
    const submit = btn("Preview restore");
    const fill = async (iso) => {
      const canonical = await field.evaluate((f, t) => {
        const clone = f.cloneNode();
        clone.value = t;
        return clone.value;
      }, iso);
      await field.fill(canonical);
    };
    const check = async (name) => {
      await dialog.waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => true));
      assert(
        await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= innerHeight + 1),
        name,
      );
      if (engine === "chromium") {
        const issues = await dialog.evaluate(async (el) =>
          (
            await window.axe.run(el, {
              runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
              resultTypes: ["violations"],
            })
          ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
        );
        assert.deepEqual(issues, []);
      }
      if (process.env.FILES_CAPTURE_DIR)
        await page.screenshot({
          path: process.env.FILES_CAPTURE_DIR + "/restore-clock-" + engine + "-" + timezoneId.split("/")[1] + "-" + name + ".png",
          animations: "disabled",
        });
    };
    await page.goto(origin + "/files?space=private&folder=" + folder.id);
    await page.getByLabel("Select " + file.name, { exact: true }).check();
    await btn("Organize").click();
    await page.getByRole("menuitem", { name: "Restore by time", exact: true }).click();
    await fill(gap);
    await dialog.getByText(/clock may have skipped/).waitFor();
    assert(await submit.isDisabled());
    await fill("2098-09-18T06:20");
    await dialog.getByText(/Choose a time in the past/).waitFor();
    assert(await submit.isDisabled());
    await fill(repeated);
    await offset.waitFor();
    assert.equal(await offset.inputValue(), "");
    assert(await submit.isDisabled());
    assert.deepEqual(await offset.locator("option").evaluateAll((options) => options.map((o) => o.value)), ["", first, second]);
    assert.deepEqual(calls, []);
    assert.deepEqual(
      await offset.locator("option").allTextContents(),
      timezoneId.startsWith("America")
        ? ["Choose a time", "First · UTC−07:00", "Second · UTC−08:00"]
        : ["Choose a time", "First · UTC+11:00", "Second · UTC+10:30"],
    );
    await offset.selectOption(first);
    await check("first");
    await submit.click();
    const summary = dialog.locator(".files-rewind-summary time");
    await summary.waitFor();
    assert.equal(await summary.getAttribute("datetime"), first);
    const label = await summary.textContent();
    await btn("Change time").click();
    await offset.selectOption(second);
    await page.setViewportSize({ width: 320, height: 680 });
    await offset.scrollIntoViewIfNeeded();
    await check("second");
    await submit.click();
    await summary.waitFor();
    assert.equal(await summary.getAttribute("datetime"), second);
    assert.notEqual(await summary.textContent(), label);
    await dialog.getByText("Created after this time", { exact: true }).waitFor();
    await dialog.getByText("No versions to restore").waitFor();
    assert.equal(await btn("Restore 0 files").count(), 0);
    await check("preview");
    assert.deepEqual(calls, [first, second]);
    await btn("Change time").click();
    await btn("An hour ago").click();
    await offset.waitFor({ state: "hidden" });
    assert(await submit.isEnabled());
    await page.close();
    console.log(engine, timezoneId, "skipped and repeated local time, both offsets, millisecond previews, width and preset passed");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
