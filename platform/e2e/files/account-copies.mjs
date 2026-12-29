import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const owner = as("owner"),
  personal = as("personal"),
  actor = { person: "usr_robin", workspace: "org_studio" };
const policy = async () => (await owner.post("/actions", { op: "deviceStatus" })).policy;
const initial = await policy();
const folder = (await owner.post("/folders", { name: "Portfolio " + randomUUID().slice(0, 7), parent: null, space: "workspace" })).id;
const bytes = Buffer.from("An archive in two independent accounts\n" + randomUUID());
const item = await upload("Field notes.md", bytes, { folder, space: "workspace" });
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
const page = async (which, width) => {
  const p = await browser.newPage({
    extraHTTPHeaders: { "x-fixture-person": which },
    viewport: { width, height: width < 500 ? 844 : 920 },
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(14000);
  p.on("pageerror", (e) => errors.push(e.message.replace(/\?\S+/g,"?<query>")));
  return p;
};
const from = await page("owner", 1366),
  to = await page("personal", 390);
const snap = async (p, key) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/copy-" + key + ".png" });
};
const role = (p, name, type = "button") => p.getByRole(type, { name, exact: true });
const click = async (p, name, type) => {
  console.log(name);
  await role(p, name, type).click();
};
const menu = (p, name) => click(p, name, "menuitem");
const checkScroll = async (p) => assert.ok(await p.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
const receive = async () => {
  await to.goto(origin + "/files?view=home");
  await click(to, "New");
  await menu(to, "Receive a file");
};
let outstanding;
try {
  await owner.post("/actions", { op: "devicePolicy", ...initial, transfers: true, actor });
  await from.goto(origin + "/files?folder=" + folder);
  await click(from, "Actions for " + item.name);
  await menu(from, "Copy to another account…");
  const destination = from.getByRole("dialog").getByRole("combobox", { name: /Destination/ });
  await from.getByRole("option", { name: "Only me in Publishing" }).waitFor({ state: "attached" });
  await destination.selectOption("org_publishing");
  await click(from, "Review recipient");
  await from
    .getByText(/Only me in Publishing/)
    .first()
    .waitFor();
  await click(from, "Back");
  await destination.selectOption("personal");
  await click(from, "Review recipient");
  await snap(from, "sender");
  const issued = from.waitForResponse(
    (r) => r.url().endsWith("/api/drive/actions") && r.request().method() === "POST" && r.request().postDataJSON().op === "offerCopy",
  );
  await click(from, "Create one-use code");
  const { id: offer } = await (await issued).json();
  assert(offer);
  outstanding = offer;
  const sent = async () => (await owner.post("/actions", { op: "accountCopies", actor })).sent.some((o) => o.id === offer);
  assert.equal(await sent(), true);
  const code = await from.getByLabel("One-use code").inputValue();
  assert.ok(code.startsWith("acf_"));
  const review = { op: "reviewCopy", code };
  await as("member").request("/actions", { ...review, actor: { workspace: "org_studio", person: "usr_lena" } }, 404);
  await as("unverified").request("/actions", { ...review, actor }, 403);
  await receive();
  const box = () => to.getByPlaceholder("Paste your one-use code");
  await box().fill(code);
  await click(to, "Review file");
  await role(to, "Save to My files").waitFor();
  await checkScroll(to);
  await to
    .getByRole("dialog")
    .getByText(/agents with Files access/)
    .waitFor();
  await snap(to, "receive");
  await click(to, "Save to My files");
  await role(to, "Open copy").waitFor();
  await checkScroll(to);
  await snap(to, "complete");
  await click(to, "Open copy");
  await to.waitForURL(/item=/);
  const id = new URL(to.url()).searchParams.get("item").split(":").at(-1);
  assert.notEqual(item.id, id);
  await to.locator(".files-viewer").getByText(/An archive in two independent accounts/).first().waitFor();
  await click(to, "Close preview");
  await to.locator(".files-viewer").waitFor({state:"detached"});
  const response = await personal.request("/files/" + id + "/content");
  assert.ok(bytes.equals(Buffer.from(await response.arrayBuffer())));
  const status = await personal.post("/actions", { op: "accountCopies", actor: { ...actor, workspace: "org_personal" } });
  assert.equal(
    status.receiving.some((o) => o.id === offer),
    false,
  );
  assert.equal(await sent(), false);
  outstanding = undefined;
  await click(to, "New");
  await menu(to, "Receive a file");
  await box().fill(code);
  await click(to, "Review file");
  await to.getByText(/Check the code and receiving account/).waitFor();
  assert.equal(await role(to, "Save to My files").count(), 0);
  assert.deepEqual(errors, []);
  console.log(engine, "Two real sessions, verified identities, recipient review, independent bytes, consumed code and phone layout passed");
} catch (e) {
  await snap(from, "error");
  await snap(to, "error-phone");
  throw e;
} finally {
  await browser.close();
  if (outstanding) await owner.post("/actions", { op: "cancelCopy", actor, id: outstanding }).catch(() => {});
  const after = await policy();
  if (after.revision !== initial.revision)
    await owner.post("/actions", { op: "devicePolicy", ...initial, actor, revision: after.revision });
}
