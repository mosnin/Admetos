import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const owner = as("owner"),
  member = as("member"),
  tag = randomUUID().slice(0, 7);
const act = (a) => owner.post("/actions", a);
const name = "Information " + tag;
const label = await act({ op: "defineLabel", name, choices: ["Internal", "Confidential"] });
const existing = await upload("Prior " + tag + ".txt", Buffer.from("CONFIDENTIAL"), { space: "private" });
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({
  viewport: { width: 1380, height: 926 },
  extraHTTPHeaders: { "x-fixture-person": "owner" },
  reducedMotion: "reduce",
});
page.setDefaultTimeout(14000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const dialog = page.getByRole("dialog", { name: "Label suggestions" });
const shot = async (s) => {
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + s + ".png" });
};
const open = async () => {
  await click("Files settings");
  await page.getByRole("menuitem", { name: "Label suggestions", exact: true }).click();
  await dialog.waitFor();
};
try {
  await page.goto(origin + "/files");
  await page.waitForLoadState("networkidle");
  await open();
  await dialog.getByLabel("Workspace label").selectOption(label.id);
  await dialog.getByLabel("Suggested value").selectOption("Confidential");
  await shot("checks-consent");
  await click("Turn on checks");
  await dialog.getByText("No suggestions waiting for review.").waitFor();
  assert(!(await member.post("/actions", { op: "profile" })).labelWatch);
  await click("Done");
  const a = await upload("Schedule " + tag + ".txt", Buffer.from("Patient ID: EXAMPLE-1234"), { space: "private" });
  const b = await upload("Report " + tag + ".txt", Buffer.from("CONFIDENTIAL\nAnnual figures."), { space: "private" });
  const untouched = await upload("Notes " + tag + ".txt", Buffer.from("Read on Thursday."), { space: "private" });
  await click("Refresh");
  await click("Review suggested labels");
  const row = (f) => dialog.locator("section").filter({ hasText: f.name });
  await row(a).waitFor();
  await row(b).waitFor();
  for (const file of [existing, a, b, untouched]) assert.equal((await act({ op: "metadata", id: file.id })).labels[label.id], undefined);
  assert.equal(await row(existing).count(), 0);
  assert.equal(await row(untouched).count(), 0);
  assert(!(await dialog.innerText()).includes("EXAMPLE-1234"));
  await shot("checks-review");
  await row(a).getByRole("button", { name: "False positive" }).click();
  await dialog.getByText(/1 marked incorrect out of 1/).waitFor();
  await page.setViewportSize({ width: 390, height: 820 });
  await shot("checks-mobile");
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
  await row(b).getByRole("button", { name: "Apply label" }).click();
  await dialog.getByText(/1 marked incorrect out of 2/).waitFor();
  assert.equal((await act({ op: "metadata", id: b.id })).labels[label.id], "Confidential");
  await dialog.getByRole("button", { name: "Undo" }).click();
  await dialog.getByText("Label removed.").waitFor();
  assert.equal((await act({ op: "metadata", id: b.id })).labels[label.id], undefined);
  await click("Turn off");
  await click("Turn off and clear");
  await dialog.getByText("Turn on checks").waitFor();
  assert.equal((await act({ op: "profile" })).labelWatch, undefined);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Personal upload checks, suggestions without text, review, explicit false-positive tally, mobile, confirmation, undo and opt-out passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-900));
  await shot("label-failure-" + engine);
  throw e;
} finally {
  await browser.close();
  const current = (await act({ op: "profile" })).labelWatch;
  if (current?.label === label.id) await act({ op: "stopLabelChecks", watch: current.id });
  await act({ op: "deleteLabel", id: label.id });
}
