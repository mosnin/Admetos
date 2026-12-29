// Real production UI, Worker, device registration and service worker. The
// synthetic PushManager and loopback receiver keep this test completely local.
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
const tag = randomUUID().slice(0, 7),
  headers = { "x-fixture-person": "owner", "x-files-device": "local" };
const owner = as("owner"),
  other = as("other");
const file = await upload("Private " + tag + ".md", Buffer.from("Confidential"), { space: "private" });
await other.post("/actions", { op: "askAccess", id: file.id, role: "viewer", note: "Please share " + tag });
const status = async () => (await fetch(origin + "/api/drive/file-alerts", { headers })).json();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const ctx = await browser.newContext({
  extraHTTPHeaders: headers,
  permissions: ["notifications"],
  viewport: { width: 390, height: 837 },
  reducedMotion: "reduce",
});
const page = await ctx.newPage();
page.setDefaultTimeout(12000);
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await ctx.addInitScript(() => {
  let subscribed = false;
  const mock = {
    expirationTime: null,
    toJSON: () => ({
      endpoint: "https://fcm.googleapis.com/wp/send/" + "a".repeat(60),
      keys: { auth: "a".repeat(22), p256dh: "B" + "A".repeat(86) },
    }),
    unsubscribe: async () => {
      subscribed = false;
      return true;
    },
  };
  const manager = {
    getSubscription: async () => (subscribed ? mock : null),
    subscribe: async (options) => {
      if (!options.userVisibleOnly || options.applicationServerKey.length !== 65) throw new Error("Bad configuration");
      subscribed = true;
      return mock;
    },
  };
  if (!("PushManager" in window)) Object.defineProperty(window, "PushManager", { value: function () {} });
  Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", { get: () => manager });
});
const snap = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png", animations: "disabled" });
};
const click = (name) => page.getByRole("button", { name, exact: true }).click();
const panel = async () => {
  await click("Notifications");
  await page.locator(".files-device-alerts summary").click();
};
const link = (path, h = headers) => fetch(origin + path, { headers: h, redirect: "manual" }).then((r) => r.headers.get("location"));
try {
  assert.equal((await status()).available, true);
  const refused = await fetch(origin + "/api/drive/file-alerts", {
    method: "POST",
    headers: { ...headers, origin: "https://wrong.example.test" },
    body: "{}",
  });
  assert.equal(refused.status, 403);
  await page.goto(origin + "/files?view=inbox");
  await panel();
  await page.getByLabel(/Mute from/).uncheck();
  await click("Turn on device alerts");
  await page.getByText(/Device alerts saved/).waitFor();
  await snap("device");
  const enrolled = await status();
  assert.ok(enrolled.settings.requests);
  assert.equal(enrolled.settings.quiet, false);
  assert.equal(JSON.stringify(enrolled).includes("fcm"), false);
  const { ticket } = await (await fetch(origin + "/api/test-only/alerts", { headers })).json();
  assert.ok(ticket);
  const sw = ctx.serviceWorkers().find((w) => w.url().endsWith("/files-notifications/alerts.js"));
  assert.ok(sw);
  const devtools = await ctx.newCDPSession(page);
  let reg;
  devtools.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
    for (const r of registrations) if (r.scopeURL === origin + "/files-notifications/" && !r.isDeleted) reg = r.registrationId;
  });
  await devtools.send("ServiceWorker.enable");
  for (let i = 0; i < 100 && !reg; i++) await page.waitForTimeout(50);
  assert(reg, "Expected the Files service worker to be active.");
  const push = (data) => devtools.send("ServiceWorker.deliverPushMessage", { origin, registrationId: reg, data: JSON.stringify(data) });
  const request = page.waitForResponse((r) => r.url() === origin + "/api/drive/file-alerts" && r.request().method() === "POST");
  await click("Send test now");
  const { test } = await (await request).json();
  assert.equal(test.status, "sent");
  assert.notEqual(ticket, test.ticket);
  const openTest = origin + "/api/drive/file-alerts/open?ticket=" + test.ticket;
  assert.equal(await link(new URL(openTest).pathname + new URL(openTest).search), "/files?workspace=org_studio&view=inbox");
  await push({ ticket: test.ticket, test: true });
  await page.getByText("Test alert reached this browser.", { exact: true }).waitFor();
  await snap("device-check");
  await click("Send test now");
  await page.getByText(/You can send another test after/).waitFor();
  await push({ ticket });
  await page.waitForFunction(async () => {
    const reg = await navigator.serviceWorker.getRegistration("/files-notifications/");
    return (await reg.getNotifications({ tag: "admetos-files" })).length === 1;
  });
  const result = await sw.evaluate(async () => {
    let target, promise;
    const [notice] = await self.registration.getNotifications({ tag: "admetos-files" });
    const [test] = await self.registration.getNotifications({ tag: "admetos-files-test" });
    const sample = test.body;
    test.close();
    const posted = { title: notice.title, options: { body: notice.body, data: notice.data, actions: notice.actions } };
    // Simulate just the physical click so no native notification interaction is needed.
    Object.defineProperty(self.clients, "openWindow", {
      value: async (url) => {
        target = url;
      },
    });
    const e = new Event("notificationclick");
    Object.assign(e, {
      notification: notice,
      waitUntil: (p) => {
        promise = p;
      },
    });
    self.dispatchEvent(e);
    await promise;
    return { posted, target, sample };
  });
  await devtools.detach();
  assert.equal(result.sample, "This is a test alert from Files.");
  assert.equal(result.posted.title, "Admetos");
  assert.equal(result.posted.options.body, "You have new activity in Files.");
  assert.deepEqual(result.posted.options.data, { ticket });
  for (const hidden of [file.name, file.id, tag, "org_studio", "usr_robin"]) assert.equal(JSON.stringify(result).includes(hidden), false);
  const path = result.target;
  assert.equal(await link(path), "/files?workspace=org_studio&view=inbox&activity=attention");
  assert.match(await link(path, { ...headers, "x-fixture-person": "member" }), /activity=expired/);
  await page.goto(origin + path);
  await page.getByText("Please share " + tag).waitFor();
  await panel();
  // Simulate loss of the browser subscription between visits.
  await page.getByText(/This browser is disconnected/).waitFor();
  await click("Reconnect alerts");
  await page.getByText(/Device alerts saved/).waitFor();
  await click("Send test now");
  await page.getByText(/You can send another test after/).waitFor();
  await click("Turn off alerts");
  await page.getByText(/Alerts are off/).waitFor();
  assert.equal((await status()).settings, undefined);
  assert.match(await link(path), /activity=expired/);
  const req = (await owner.post("/actions", { op: "inbox" })).requests.find((r) => r.target.id === file.id);
  await owner.post("/actions", { op: "decideAccess", id: req.id, role: null });
  assert.deepEqual(errors, []);
  console.log(
    "Device enrollment, Chromium receipt, independent test notification, click target, rate limit, reconnection and opt-out passed",
  );
} catch (e) {
  console.error((await page.locator("body").innerText()).slice(-700), errors);
  await snap("device-failed");
  throw e;
} finally {
  await browser.close();
}
