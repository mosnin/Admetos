import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const owner = as("owner"),
  lena = as("member"),
  tag = randomUUID().slice(0, 6);
const folder = await owner.post("/folders", { name: "Market research " + tag, space: "private" });
const file = await upload("Forecast " + tag + ".txt", Buffer.from("Test the date and the access path"), {
  space: "private",
  folder: folder.id,
});
const user = "usr_lena",
  agent = "agt_writer01";
const year = new Date().getUTCFullYear() + 2;
const sunday = (month, week) =>
  String(1 + ((7 - new Date(Date.UTC(year, month - 1, 1)).getUTCDay()) % 7) + (week - 1) * 7).padStart(2, "0");
const nov = year + "-11-" + sunday(11, 1) + "T01:15";
const gap = year + "-03-" + sunday(3, 2) + "T02:15";
const grants = (id, kind, who, role, expiresAt) => owner.post("/items/" + id + "/shares", { to: { kind, id: who }, role, expiresAt });
await grants(folder.id, "person", user, "commenter", year + "-11-" + sunday(11, 1) + "T08:34:15.321Z");
await grants(folder.id, "agent", agent, "viewer", year + "-12-01T00:00:00.000Z");
const agentExp = year + "-11-" + sunday(11, 1) + "T09:15:13.789Z";
const ag = await grants(file.id, "agent", agent, "commenter", agentExp);
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const p = await browser.newPage({
  timezoneId: "America/Los_Angeles",
  locale: "en-US",
  viewport: { width: 1320, height: 925 },
  reducedMotion: "reduce",
});
const issues = [];
p.setDefaultTimeout(14000);
p.on("pageerror", (e) => issues.push(e.message));
const dialog = p.getByRole("dialog", { name: "Share " + file.name, exact: true });
const btn = (name, scope = dialog) => scope.getByRole("button", { name, exact: true });
const snap = async (n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/expiry-" + engine + "-" + n + ".png", animations: "disabled" });
};
const change = (role) => dialog.getByRole("tab", { name: role, exact: true }).click();
const get = async (id) => (await owner.get("/files/" + file.id)).shares.find((s) => s.id === id);
const field = dialog.getByLabel("Grant expiry", { exact: true });
const submit = btn("Share");
const grantsView = dialog.locator(".files-grant");
const anAgent = grantsView.filter({ hasText: "An agent" });
const human = grantsView.filter({ hasText: "Lena" });
const projected = dialog.locator(".files-access-line .files-expiry-outcome").first();
try {
  await p.goto(origin + "/files?space=private&folder=" + folder.id);
  await btn("Actions for " + file.name, p).click();
  await p.getByRole("menuitem", { name: "Share", exact: true }).click();
  await dialog.getByLabel("Find a person").fill("Lena");
  await dialog.getByRole("option", { name: /Lena/ }).click();
  await change("Can edit");
  await dialog.getByText(/Current access/).waitFor();
  await field.fill(gap);
  await dialog.getByText(/Choose a valid local time/).waitFor();
  assert.equal(await submit.isDisabled(), true);
  await field.fill(nov);
  const offset = dialog.getByLabel("Time offset", { exact: true });
  await offset.waitFor();
  assert.equal(await submit.isDisabled(), true);
  assert.equal(await offset.locator("option").count(), 3);
  await offset.selectOption({ index: 1 });
  await projected.getByText("Can comment", { exact: true }).waitFor();
  await offset.selectOption({ index: 2 });
  await projected.getByText("No access", { exact: true }).waitFor();
  await dialog.locator(".files-access-line summary").click();
  assert.match(await dialog.locator(".files-access-line a").getAttribute("href"), new RegExp(folder.id));
  await field.scrollIntoViewIfNeeded();
  await snap("fall-back");
  await submit.click();
  await human.getByText(/After removal · can comment/).waitFor();
  const h = (await owner.get("/files/" + file.id)).shares.find((s) => s.ref === user);
  assert.equal(h.expiresAt, year + "-11-" + sunday(11, 1) + "T09:15:00.000Z");
  assert.equal(!!(await lena.get("/files/" + file.id)).item.readOnly, false);
  await anAgent.getByText(/After removal · can view/).waitFor();
  await btn("Change", anAgent).click();
  await p.setViewportSize({ width: 320, height: 680 });
  await anAgent.getByLabel("Direct role").selectOption("editor");
  const edit = anAgent.getByLabel("Change expiration", { exact: true });
  assert.equal(await edit.inputValue(), nov);
  assert.equal(await anAgent.getByLabel("Time offset", { exact: true }).inputValue(), agentExp);
  await btn("Save", anAgent).scrollIntoViewIfNeeded();
  assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().bottom <= innerHeight + 1));
  await snap("phone");
  await btn("Save", anAgent).click();
  await anAgent.getByText(/Direct · Can edit/).waitFor();
  assert.equal((await get(ag.share.id)).expiresAt, agentExp);
  await btn("Remove", human).click();
  await human.waitFor({ state: "hidden" });
  const after = await owner.post("/actions", { op: "access", user, id: file.id, explain: true });
  assert.equal(after.role, "commenter");
  assert.equal(after.sources[0].via, "folder");
  assert.equal((await lena.get("/files/" + file.id)).item.readOnly, true);
  await btn("Remove", anAgent).click();
  await anAgent.waitFor({ state: "hidden" });
  await change("Agent");
  await dialog.getByPlaceholder("agt_").fill(agent);
  await dialog.getByText(/Current access · Can view/).waitFor();
  await field.fill(year + "-11-15T11:15");
  await projected.getByText("Can view", { exact: true }).waitFor();
  await change("Can comment");
  await submit.click();
  await anAgent.getByText(/Direct · Can comment/).waitFor();
  assert.deepEqual(issues, []);
  console.log(
    engine,
    "local gap, both offsets of repeated hour, date-aware inherited access, agent reassignment with exact milliseconds, phone layout and role changes passed",
  );
} catch (e) {
  await snap("error");
  console.error((await p.locator("body").innerText()).slice(-1100), issues);
  throw e;
} finally {
  await browser.close();
}
