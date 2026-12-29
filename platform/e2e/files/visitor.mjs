// The public host and transactional mail are both loopback-only fixtures.
// Browser cookie, redirect, form origin and CSP handling remain native.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { createServer } from "node:https";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
const host = "https://127.0.0.1:8786";
// Let each browser follow the actual 303 chain over TLS. Do not synthesize
// redirects or supply cookies from script. The key never leaves memory.
const pem = execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=127.0.0.1",
    "-keyout",
    "-",
    "-out",
    "-",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
const tls = createServer({ key: pem, cert: pem }, async (req, res) => {
  try {
    if (req.headers.host !== "127.0.0.1:8786" || !req.url.startsWith("/visit/") || !["GET", "POST", "HEAD"].includes(req.method)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const headers = new Headers();
    for (const key of ["content-type", "cookie", "sec-fetch-site", "origin", "range"])
      if (req.headers[key]) headers.set(key, req.headers[key]);
    const body = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 2048) throw new Error("Oversized input");
      body.push(chunk);
    }
    const result = await fetch(origin + req.url, {
      method: req.method,
      headers,
      body: req.method === "POST" ? Buffer.concat(body) : undefined,
      redirect: "manual",
    });
    const reply = Object.fromEntries(result.headers);
    for (const key of ["content-encoding", "transfer-encoding", "connection", "content-length"]) delete reply[key];
    res.writeHead(result.status, reply);
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    res.writeHead(502);
    res.end();
  }
});
const tag = randomUUID().slice(0, 8),
  email = "visitor" + tag + "@example.test";
const owner = as("personal"),
  action = async (value) => owner.post("/actions", value);
const initial = await action({ op: "policy" });
assert.equal(typeof initial.visitorCodes, "boolean");
const body =
  "# Field notes\n\nThe forest walk starts at sunrise.\nMeet beside the trail map & bring water.\n\nNorth loop · 3.2 km\nExpected return < 10 am.";
const file = await upload("Field notes " + tag + ".md", Buffer.from(body), {}, owner);
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const manager = await browser.newPage({ viewport: { width: 1350, height: 890 }, extraHTTPHeaders: { "x-fixture-person": "personal" } });
const visit = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 375, height: 812 } });
const problems = [];
for (const p of [manager, visit]) {
  p.setDefaultTimeout(14000);
  p.on("pageerror", (e) => problems.push(e.message));
}
const button = (loc, name) => loc.getByRole("button", { name, exact: true });
const snap = async (p, state) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/visitor-" + engine + "-" + state + ".png", animations: "disabled" });
};
const mailbox = async () => {
  for (let n = 0; n < 50; n++) {
    const answer = await fetch(origin + "/api/test-only/visitor-mail", {
      method: "POST",
      body: email,
      headers: { "x-fixture-mail": "local" },
    });
    if (answer.ok) return answer.text();
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("No local code was delivered");
};
const actions = (op) => manager.waitForResponse((r) => r.url().endsWith("/api/drive/actions") && r.request().postDataJSON()?.op === op);
const settings = async () => {
  await manager.goto(origin + "/files?view=inbox");
  await button(manager, "Sharing policy").click();
  return manager.getByRole("dialog", { name: "Sharing policy" });
};
let invite;
try {
  if (initial.visitorCodes) await action({ op: "policy", value: { ...initial, visitorCodes: false } });
  const policy = await settings();
  await policy.getByLabel("Allow email codes on single-file viewer invitations").check();
  await button(policy, "Save policy").click();
  await policy.waitFor({ state: "hidden" });
  await manager.goto(origin + "/files?q=" + tag);
  await button(manager, "Actions for " + file.name).click();
  await manager.getByRole("menuitem", { name: "Share", exact: true }).click();
  const modal = manager.getByRole("dialog", { name: "Share " + file.name, exact: true });
  await button(modal, "Invite an account or guest by email").click();
  await modal.getByLabel("Allow guest access by email code").check();
  await modal.getByLabel("Invited email address").fill(email);
  await button(modal, "Review invitation").click();
  await snap(manager, "review");
  await button(modal, "Create guest link").click();
  const link = modal.getByLabel("Guest link for " + email);
  await link.waitFor();
  const url = await link.inputValue();
  [invite] = await action({ op: "invitations", id: file.id });
  assert.equal(url, host + "/visit/" + invite.id);
  await link.scrollIntoViewIfNeeded();
  await snap(manager, "issued");
  tls.listen(8786, "127.0.0.1");
  await once(tls, "listening");
  await visit.goto(url);
  await visit.getByLabel("Invited email address").waitFor();
  assert.ok(!(await visit.content()).includes(file.name));
  await snap(visit, "open");
  await visit.getByLabel("Invited email address").fill(email);
  await button(visit, "Send code").click();
  await visit.getByLabel("Verification code").waitFor();
  await snap(visit, "check");
  const code = await mailbox();
  assert.match(code, /^[0-9]{8}$/);
  await visit.getByLabel("Verification code").fill(code === "87654321" ? "12345678" : "87654321");
  await button(visit, "Open file").click();
  await visit.getByText(/That code didn’t work/).waitFor();
  await visit.getByLabel("Verification code").fill(code);
  await button(visit, "Open file").click();
  await visit.getByRole("heading", { name: file.name }).waitFor();
  assert.equal(await visit.locator("pre").textContent(), body);
  assert.equal(await visit.evaluate(() => document.cookie), "");
  assert.equal(await visit.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  const session = (await visit.context().cookies()).find((c) => c.name === "__Host-FilesVisitor");
  assert.ok(session?.httpOnly && session.secure && session.sameSite === "Strict");
  await snap(visit, "file");
  const get = () => fetch(origin + "/visit/" + invite.id + "/download", { headers: { cookie: session.name + "=" + session.value } });
  assert.equal(await (await get()).text(), body);
  await visit.setViewportSize({ width: 1260, height: 840 });
  await snap(visit, "full");
  const [revoked] = await Promise.all([actions("inviteDecision"), button(modal, "Turn off email codes").click()]);
  assert.equal(revoked.ok(), true);
  await link.waitFor({ state: "hidden" });
  assert.equal((await get()).status, 404);
  await visit.reload();
  await visit.getByLabel("Invited email address").waitFor();
  const [rest] = await action({ op: "invitations", id: file.id });
  assert.equal(rest.state, "pending");
  assert.equal(rest.visitor, undefined);
  assert.deepEqual(problems, []);
  console.log(engine, "manager opt-in, verified mobile visit, safe preview, download and live withdrawal passed");
} catch (error) {
  await snap(manager, "manager-error").catch(() => {});
  await snap(visit, "visitor-error").catch(() => {});
  throw error;
} finally {
  tls.close();
  tls.closeAllConnections();
  await browser.close();
  if (invite) await action({ op: "inviteDecision", id: invite.id, action: "revoke" });
  await action({ op: "policy", value: initial });
}
