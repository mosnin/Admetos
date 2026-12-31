// Interrupt a real production chunk on a cold page. The signed-in shell
// must stay mounted through both a dismissal and an explicit retry.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { launchPanelBrowser } from "./panel-browser.mjs";
import { as, origin, upload } from "./local-client.mjs";

const viewer = process.env.FILES_TEST_VIEWER;
assert.ok(viewer?.startsWith("assets/"), "Run the Files panel or release profile to supply the exact viewer asset");
const folder = await as("owner").post("/folders", { name: "Load test " + randomUUID().slice(0, 8), space: "private" });
const name = "Cold preview.txt";
await upload(name, Buffer.from("Open this file after reconnecting."), { mediaType: "text/plain", space: "private", folder: folder.id });
const browser = await launchPanelBrowser();
try {
  const page = await browser.newPage({ reducedMotion: "reduce" });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  let blocked = true;
  let attempts = 0;
  const isViewer = (url) => url.origin === origin && url.pathname === "/" + viewer;
  await page.route(isViewer, (route) => {
    attempts++;
    return blocked ? route.abort("failed") : route.continue();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto(origin + "/files?space=private&folder=" + folder.id);
  await button(name).waitFor();
  assert.equal(attempts, 0, "Browsing does not start the viewer");
  await button(name).press("Space");
  const selection = page.getByLabel("Select " + name, { exact: true });
  assert.equal(await selection.isChecked(), true);
  const alert = page.getByRole("alert").filter({ hasText: "Couldn’t load file preview" });
  const restored = async () => {
    // The modal restores focus before React Router may have committed Back.
    await page.waitForURL((url) => !url.searchParams.has("item") && url.searchParams.get("folder") === folder.id);
    await page.waitForFunction((label) => document.activeElement?.getAttribute("aria-label") === label, name);
    assert.equal(await selection.isChecked(), true, "The directory kept its selection");
  };
  await button(name).click();
  await alert.waitFor();
  assert.ok(attempts > 0);
  await page.keyboard.press("Escape");
  await restored();

  await button(name).click();
  await alert.waitFor();
  const offline = attempts;
  const [retry] = await Promise.all([page.waitForRequest((request) => isViewer(new URL(request.url()))), button("Retry").click()]);
  assert.match(new URL(retry.url()).search, /^\?files-retry=\d+$/);
  await alert.waitFor();
  assert.ok(attempts > offline, "An offline retry makes a new request");
  const failed = attempts;
  blocked = false;
  await button("Retry").click();
  await button("Close preview").waitFor();
  assert.ok(attempts > failed);
  await page.getByText("Open this file after reconnecting.", { exact: true }).first().waitFor();
  await button("Close preview").click();
  await restored();
  const loaded = attempts;
  await button(name).click();
  await button("Close preview").waitFor();
  assert.equal(attempts, loaded, "A successful import stays available");
  assert.deepEqual(errors, []);
  console.log("Cold Files viewer, retry, dismissal, retained selection and focus passed.");
} finally {
  await browser.close();
}
