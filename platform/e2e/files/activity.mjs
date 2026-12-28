import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { fileRoomId, fileAnchor } from "../../packages/collab/src/files.ts";
import { as, origin, upload } from "./local-client.mjs";
import { fetchRoom } from "./rooms.mjs";

const owner = as("owner"),
  other = as("other");
const tag = randomUUID().slice(0, 8);
const f = await upload("Project update " + tag + ".md", Buffer.from("# Next steps"), { space: "private" });
const grant = (await owner.post("/items/" + f.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "commenter" })).share.id;
const room = "rooms/" + fileRoomId(f.id) + "/threads";
const thread = await fetchRoom(
  "member",
  room,
  { anchor: fileAnchor(f.versionId, { paragraph: 1 }), body: "@[Robin](usr_robin) Check the launch date?" },
  201,
);
await other.post("/actions", { op: "askAccess", id: f.id, role: "commenter", note: "Please review the schedule " + tag });
const requests = async () => (await owner.post("/actions", { op: "inbox" })).requests.filter((r) => r.target.id === f.id);
assert.equal((await requests()).length, 1);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [],
  transcripts = [];
const user = async (person) => {
  const page = await browser.newPage({
    extraHTTPHeaders: { "x-fixture-person": person },
    reducedMotion: "reduce",
    viewport: person === "owner" ? { width: 1320, height: 922 } : { width: 390, height: 827 },
  });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().startsWith(origin + "/api/chat")) transcripts.push(r.url());
  });
  return page;
};
const ob = await user("owner"),
  mb = await user("member");
const button = (p, name) => p.getByRole("button", { name, exact: true });
const click = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log(name);
  await button(p, name).click();
};
const readable = async (p, name) => {
  const [fg, bg] = await button(p, name).evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
  assert.notEqual(fg, bg, name + " must have a visible label");
};
const card = (p) => p.locator(".files-comment-alerts ul>li").filter({ hasText: f.name }).first();
const enter = async (p) => {
  await p.goto(origin + "/chat");
  await click(p, "File activity");
  await card(p).locator(".files-activity-head").click();
};
const snap = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png", animations: "disabled" });
};
try {
  await enter(ob);
  const ask = ob.locator(".files-chat-requests li").filter({ hasText: tag });
  await ask.getByLabel("Approve role").selectOption("commenter");
  await ob.getByLabel(/Reply on this file/).fill("Launch is on Wednesday. Thanks for checking.");
  await readable(ask, "Approve");
  await readable(ob, "Post reply");
  await snap(ob, "activity");
  await click(ask, "Approve");
  await ask.waitFor({ state: "detached" });
  assert.equal((await requests()).length, 0);
  assert.equal((await other.get("/files/" + f.id)).external.role, "commenter");
  await click(ob, "Post reply");
  await ob.getByText("Reply posted to the file.").waitFor();
  await button(ob, "Mark as read").first().waitFor({ state: "detached" });
  assert.equal((await fetchRoom("member", room)).threads[0].comments.length, 2);
  assert.equal(new URL(ob.url()).pathname, "/chat");
  const note = (await fetchRoom("owner", "inbox")).notifications.find((n) => n.threadId === thread.id);
  assert.ok(note?.readAt);
  await ob.goto(origin + "/files?view=inbox");
  await ob.getByRole("button", { name: /^Comments( |$)/ }).click();
  await card(ob).locator(".files-activity-head").click();
  await ob.getByText(/Launch is on Wednesday/).waitFor();
  await snap(ob, "activity-inbox");
  await enter(mb);
  await mb.getByLabel(/Reply on this file/).fill("This should not be posted.");
  await readable(mb, "Post reply");
  await snap(mb, "activity-phone");
  await owner.post("/shares/" + grant + "/revoke");
  await click(mb, "Post reply");
  await card(mb).waitFor({ state: "detached" });
  await mb.getByText(/Couldn’t post this reply/).waitFor();
  assert.equal((await fetchRoom("owner", room)).threads[0].comments.length, 2);
  assert.deepEqual(transcripts, []);
  assert.deepEqual(errors, []);
  console.log("Chat file activity, verified access decisions, inline file replies, inbox read state and revocation before posting passed");
} catch (e) {
  for (const [p, n] of [
    [ob, "owner"],
    [mb, "member"],
  ]) {
    console.error(n, (await p.locator("body").innerText()).slice(-740));
    await snap(p, "activity-failed-" + n);
  }
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
