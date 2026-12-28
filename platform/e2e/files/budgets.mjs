import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { as, origin } from "./local-client.mjs";
const owner = as("owner"),
  member = as("member");
const area = "team:tem_0123456789abcdefghijklmnop";
const headers = { "x-fixture-person": "owner", "x-fixture-team": "design" };
assert.ok((await fetch(origin + "/api/test-only/team", { method: "POST", headers })).ok);
const row = async () => (await owner.post("/actions", { op: "storageBudgets" })).items.find((t) => t.area === area);
const initial = await row();
assert.ok(initial && !initial.archived);
const MiB = 1024 ** 2;
const size = Math.ceil((initial.used + initial.reserved) / MiB) + 1;
const cap = size * MiB;
const reserve = cap - initial.used - initial.reserved - 256;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
const page = async (who, width) => {
  const p = await browser.newPage({
    viewport: { width, height: 900 },
    extraHTTPHeaders: { ...headers, "x-fixture-person": who },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(13000);
  p.on("pageerror", (e) => errors.push(e.message));
  return p;
};
const admin = await page("owner", 1366),
  person = await page("member", 390);
const click = async (p, name) => p.getByRole("button", { name, exact: true }).click();
const shot = async (p, label) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/budgets-" + label + ".png", animations: "disabled" });
};
const open = async () => {
  await admin.goto(origin + "/files?view=storage");
  await click(admin, "Storage budgets");
  await admin.getByText("Design studio", { exact: false }).first().waitFor();
};
const edit = () => click(admin, "Budget for Design studio");
let handle;
try {
  await open();
  await edit();
  await admin.getByRole("combobox", { name: "Unit" }).selectOption(String(MiB));
  await admin.getByLabel("Library limit").fill(String(size));
  await admin.getByLabel("Alert at (%)").fill("85");
  await shot(admin, "edit");
  await click(admin, "Save budget");
  await admin.getByText("Design studio budget saved.").waitFor();
  assert.equal((await row()).ceiling, cap);
  await member.request("/actions", { op: "storageBudgets" }, 403);
  const before = await owner.get("/usage");
  handle = (await member.post("/uploads", { space: area, name: "Reserve.txt", bytes: reserve })).handle;
  assert.equal((await row()).status, "warning");
  const clean = await owner.get("/usage");
  assert.equal(clean.reservedBytes, before.reservedBytes + reserve);
  await member.request("/uploads", { space: area, name: "Excess.txt", bytes: 257 }, 413);
  assert.equal((await owner.get("/usage")).reservedBytes, clean.reservedBytes);
  await open();
  await admin.getByText("Near limit", { exact: true }).waitFor();
  await shot(admin, "all");
  await click(admin, "Alerts (1)");
  await admin.getByText("Show all").waitFor();
  await admin.setViewportSize({ width: 390, height: 840 });
  const modal = admin.getByRole("dialog", { name: "Storage budgets" });
  assert.ok(await modal.evaluate((d) => d.scrollWidth <= d.clientWidth + 1));
  await shot(admin, "phone");
  await person.goto(origin + "/files?space=" + encodeURIComponent(area));
  await person
    .locator(".files-allowance")
    .getByText(/Near limit/)
    .or(person.locator(".files-allowance").filter({ hasText: "Near limit" }))
    .first()
    .waitFor();
  await person
    .getByLabel("Upload files", { exact: true })
    .setInputFiles({ name: "Excess.txt", mimeType: "text/plain", buffer: Buffer.alloc(257) });
  const check = person.getByRole("dialog", { name: "Check storage" });
  await check.getByText(/would exceed the library budget/).waitFor();
  assert.ok(await check.getByRole("button", { name: "Continue", exact: true }).isDisabled());
  await shot(person, "upload");
  await click(check, "Cancel");
  await member.post("/uploads/" + handle + "/abort");
  handle = undefined;
  assert.equal((await row()).reserved, initial.reserved);
  await edit();
  await click(admin, "Remove budget");
  await admin.getByText("Design studio budget removed.").waitFor();
  assert.equal((await row()).ceiling, null);
  assert.deepEqual(errors, []);
  console.log(
    "Library budgets, manager settings and alerts, member upload review, phone layout, Worker enforcement and reservation rollback passed",
  );
} catch (e) {
  await shot(admin, "fail-admin");
  await shot(person, "fail-member");
  throw e;
} finally {
  if (handle) await member.post("/uploads/" + handle + "/abort");
  const last = await row();
  if (initial.ceiling !== last.ceiling || initial.warning !== last.warning)
    await owner.post("/actions", { op: "setBudget", area, revision: last.revision, warning: initial.warning, ceiling: initial.ceiling });
  await browser.close();
}
