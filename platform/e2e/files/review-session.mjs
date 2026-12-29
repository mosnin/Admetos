import assert from "node:assert/strict";
import { localBrowser, signIn } from "./session-browser.mjs";
import { api, data } from "./session-api.mjs";
import { start } from "./session-runtime.mjs";
import { populate, button, note } from "./review-samples.mjs";

const options = new Set(process.argv.slice(2));
const check = options.has("--check");
const pair = check || options.has("--pair");
const empty = options.has("--empty");

async function visit(page, site, space, label) {
  await page.goto(site + "/files?space=" + space);
  await button(page, "New").waitFor();
  if (label) await button(page, label).waitFor();
}

async function verify(state, local, owner, other, samples) {
  const site = state.sites.WEB;
  const { member } = state.people;
  assert.equal((await data(other, "session")).person.id, member.id);
  const file = samples.subject ?? (await samples.add(note));
  const path = "drive/files/" + file.id + "/content?v=" + file.versionId;
  const read = () => api(other, path, { raw: true });
  assert.equal((await read()).status, 404);
  const { share } = await samples.send("items/" + file.id + "/shares", { to: { kind: "person", id: member.id }, role: "commenter" });
  assert.equal(share.role, "commenter");
  assert.equal((await read()).body, new TextDecoder().decode(note[2]));
  await samples.send("shares/" + share.id + "/revoke", {});
  assert.equal((await read()).status, 404);
  console.log("Two local sign-ins, private read denial, sharing, content and revocation passed.");
  await other.goto(state.sites.ISSUER + "/login?return_to=%2F");
  await other.getByText(/This local session ended/).waitFor();

  const edits = ["Edit document", "Edit workbook", "Edit slides"];
  for (const [i, sample] of (samples.docs ?? []).entries()) {
    await visit(owner, site, "private", sample[0]);
    await button(owner, sample[0]).click();
    await button(owner, edits[i]).click();
    await button(owner, "Save version").waitFor();
    if (i === 1) await owner.getByRole("gridcell", { name: "D5", exact: true }).getByText("192.00").waitFor();
    console.log("Reopened editable", sample[0]);
  }
  assert.deepEqual(local.errors, []);
  assert.deepEqual(state.denied, []);
  const blocked = await other.goto("https://outside.invalid/").then(
    () => false,
    (err) => String(err).includes("ERR_BLOCKED_BY_CLIENT"),
  );
  assert(blocked, "Browser allowed an external navigation");
}

function untilClosed(browser) {
  return new Promise((resolve) => {
    const done = () => resolve();
    const lastPage = () => {
      if (!browser.contexts().some((c) => c.pages().some((page) => !page.isClosed()))) done();
    };
    browser.once("disconnected", done);
    for (const context of browser.contexts()) {
      context.on("page", (p) => p.once("close", lastPage));
      for (const page of context.pages()) page.once("close", lastPage);
      context.once("close", lastPage);
    }
    lastPage();
  });
}

console.log("Starting a disposable Admetos workspace. Local D1 and R2 only. Use public test files up to 64 MiB.");
console.log("Email and malware scanning are simulated. Never enter real credentials. Data is removed when this session closes.");
const stop = Promise.withResolvers();
let canceled = false;
function interrupt() {
  canceled = true;
  stop.resolve();
}
const onMessage = (msg) => {
  if (msg === "stop") interrupt();
};
if (!process.connected) throw Error("Use files:local to start a disposable workspace");
process.on("message", onMessage);
process.once("disconnect", interrupt);
let state, local;
async function run() {
  state = await start({ review: true });
  if (canceled) return;
  local = await localBrowser(state, undefined, { headed: !check });
  if (canceled) return;
  const owner = await signIn(local, state, state.people.owner);
  if (canceled) return;
  const samples = await populate(state, owner, empty);
  await visit(owner, state.sites.WEB, "private", empty ? null : note[0]);
  if (canceled) return;
  const other = pair ? await signIn(local, state, state.people.member) : null;
  if (other) await visit(other, state.sites.WEB, "workspace", empty ? null : "Field Studio");
  if (check) await verify(state, local, owner, other, samples);
  else {
    await owner.bringToFront();
    console.log("Amelia is in Only me." + (pair ? " Casey is in Workspace in a separate window." : ""));
    console.log("Close all test windows or press Ctrl+C to end this local session.");
    await Promise.race([untilClosed(local.browser), stop.promise]);
  }
}
try {
  await run();
} catch (error) {
  if (check) throw error;
  console.error(
    "Local workspace stopped (" +
      error.name +
      "). Check Node 24, OpenSSL, Chromium and a desktop display. Use --check for a headless test.",
  );
  process.exitCode = 1;
} finally {
  try {
    await local?.close();
  } finally {
    await state?.close();
    process.off("message", onMessage);
    process.off("disconnect", interrupt);
    if (process.connected) process.disconnect();
  }
}
