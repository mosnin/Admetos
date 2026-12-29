// UI coverage against the synthetic linked memberships in local-web.ts.
// The real Accounts session and database tests run in files.test.ts.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";

const session = async (person) => (await fetch(origin + "/api/session", { headers: { "x-fixture-person": person } })).json();
const before = await session("owner");
const access = async (who) => (await as(who).get("/workspaces")).workspaces.map((w) => w.id);
assert.deepEqual(await access("owner"), ["org_personal", "org_publishing", "org_studio"]);
assert.deepEqual(await access("member"), ["org_studio"]);
assert.deepEqual(await access("other"), ["org_two"]);
assert.deepEqual(
  (await as("owner").get("/workspaces?current=1")).workspaces.map((w) => w.id),
  ["org_studio"],
);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const page = await browser.newPage({
  viewport: { width: 1366, height: 926 },
  reducedMotion: "reduce",
  extraHTTPHeaders: { "x-fixture-person": "owner" },
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.name));
page.setDefaultTimeout(16000);
await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const btn = (name) => page.getByRole("button", { name, exact: true });
const dialog = page.getByRole("dialog");
const capture = async (name, scope = dialog) => {
  await scope.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(180);
  assert.ok(await scope.evaluate((el) => el.scrollWidth <= el.clientWidth + 2), "No horizontal overflow in " + name);
  const issues = await scope.evaluate(async (el) =>
    (
      await window.axe.run(el, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        resultTypes: ["violations"],
      })
    ).violations.map((v) => [v.id, v.nodes.map((node) => node.failureSummary)]),
  );
  assert.deepEqual(issues, [], name + " " + JSON.stringify(issues));
  if (process.env.FILES_CAPTURE_DIR) await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/workspace-" + name + ".png" });
};
try {
  await page.goto(origin + "/files?view=home");
  await btn("Switch workspace, Studio").click();
  await dialog.getByText("Current").waitFor();
  const list = dialog.getByRole("list", { name: "Your workspaces" });
  assert.equal(await list.getByRole("listitem").count(), 3);
  await capture("choose");
  await list.getByRole("button", { name: /Publishing/ }).press("Enter");
  await dialog.getByText(/Other Files tabs/).waitFor();
  await capture("confirm");
  await btn("Back").click();
  await btn("Done").click();
  await page.setViewportSize({ width: 320, height: 760 });
  await btn("Locations").click();
  await dialog.getByRole("button", { name: "Switch workspace", exact: true }).click();
  await dialog.getByText("Current").waitFor();
  await capture("narrow");
  await list.getByRole("button", { name: /Personal Files/ }).click();
  await dialog.getByText(/your personal Files/).waitFor();
  await capture("narrow-confirm");
  let target;
  await page.route("**/auth/login?**", (route) => {
    target = new URL(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<p>Local sign in</p>" });
  });
  await dialog.getByRole("button", { name: "Switch workspace", exact: true }).click();
  await page.getByText("Local sign in").waitFor();
  assert.equal(target.origin, origin);
  assert.equal(target.searchParams.get("org"), "org_personal");
  assert.equal(target.searchParams.get("return_to"), "/files?workspace=org_personal");
  const link = "/files?workspace=org_publishing&view=recent";
  await page.goto(origin + link);
  const a = page.getByRole("link", { name: "Switch to Publishing and continue" });
  await a.waitFor();
  assert.equal(new URL(await a.getAttribute("href"), origin).searchParams.get("return_to"), link);
  assert.equal(await page.locator(".files-browser").count(), 0);
  await capture("linked", page.locator(".files-access-blocked"));
  await page.getByRole("link", { name: "Stay in Studio" }).click();
  await page.locator(".files-browser").waitFor();
  // Simulate the signed-in cookie changing without foregrounding the tab.
  await btn("New").click();
  await page.getByRole("menuitem", { name: "New folder", exact: true }).click();
  const stale = "Stale-" + randomUUID();
  const name = page.getByLabel("Name", { exact: true });
  await name.fill(stale);
  await page.setExtraHTTPHeaders({ "x-fixture-person": "personal" });
  const stopped = page.waitForResponse((r) => r.url().endsWith("/api/drive/folders"));
  await name.press("Enter");
  const response = await stopped;
  assert.equal(response.status(), 409);
  assert.equal(response.request().headers()["x-files-context"], before.filesContext);
  await page.getByText("Your Admetos workspace changed").waitFor();
  await capture("changed", page.locator(".files-access-blocked"));
  assert.equal(await page.locator(".files-browser").count(), 0);
  for (const who of ["owner", "personal"]) assert.ok(!(await as(who).get("?view=search&q=" + stale)).items.length);
  await page.getByRole("link", { name: "Open current Files" }).click();
  await page.locator(".files-browser").waitFor();
  await page.setExtraHTTPHeaders({ "x-fixture-person": "personal", "x-fixture-membership": "ended" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("Check your access", { exact: true }).waitFor();
  assert.equal(await page.locator(".files-browser").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Linked workspace choice and return link, active grants, stale-tab writes, lost membership and narrow display passed");
} finally {
  await browser.close();
}
