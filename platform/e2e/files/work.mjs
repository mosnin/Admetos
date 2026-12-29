import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { fileRoomId, fileAnchor } from "../../packages/collab/src/files.ts";
import { as, origin, upload } from "./local-client.mjs";
import { fetchRoom } from "./rooms.mjs";

const owner = as("owner"),
  member = as("member"),
  other = as("other");
const tag = randomUUID().slice(0, 8);
const doc = await upload("Foothill survey " + tag + ".md", Buffer.from("# Route audit\n\nCheck the route name."), { space: "private" });
const different = await upload("Other " + tag + ".txt", Buffer.from("Other record"), { space: "private" });
const room = "rooms/" + fileRoomId(doc.id) + "/threads";
const thread = await fetchRoom(
  "owner",
  room,
  { body: "Confirm the west entrance on " + tag, anchor: fileAnchor(doc.versionId, { paragraph: 1 }) },
  201,
);
const draft = { op: "assignTask", id: doc.id, thread: thread.id, assignee: "usr_lena", day: "2026-06-10", revision: null };
const visible = async (person, view) => (await person.post("/actions", { op: "taskList", view })).items.find((t) => t.id === doc.id);
const search = async (person, q = "open") => (await person.get("?view=search&q=task:" + q)).items.some((t) => t.id === doc.id);
const grant = async (role) => (await owner.post("/items/" + doc.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role })).share.id;
const revoke = (id) => owner.post("/shares/" + id + "/revoke");
await owner.request("/actions", draft, 403);
await owner.request("/actions", { ...draft, assignee: "usr_eli" }, 404);
await owner.request("/actions", { ...draft, assignee: "usr_robin", id: different.id }, 409);
const read = await grant("viewer");
await owner.request("/actions", draft, 403);
await revoke(read);
const comment = await grant("commenter");
await member.request("/actions", draft, 403);

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
const errors = [];
const session = async (person) => {
  const page = await browser.newPage({
    viewport: { width: 1410, height: 958 },
    extraHTTPHeaders: { "x-fixture-person": person },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(14000);
  return page;
};
const a = await session("owner"),
  b = await session("member");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = async (page, name) => {
  if (process.env.FILES_CAPTURE_DIR) console.log(name);
  await button(page, name).click();
};
const snap = async (page, name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ animations: "disabled", path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const path = origin + "/files?item=" + doc.urn + "&details=1&thread=" + thread.id;
const line = b.locator(".files-assignment-list li").filter({ hasText: tag });
const queue = () => b.goto(origin + "/work?fileWork=open");
try {
  await a.goto(path);
  await click(a, "Assign");
  await a.getByRole("combobox", { name: "Assign to", exact: true }).selectOption("usr_lena");
  await a.getByLabel("Due date (UTC)").fill(draft.day);
  await a.getByText(/already comment/).waitFor();
  await snap(a, "assignment");
  await click(a, "Assign in Work");
  await button(a, "Edit assignment").waitFor();
  const before = await visible(member, "open");
  assert.ok(before);
  assert.equal(before.assignee, "usr_lena");
  assert.equal(before.assignedBy, "usr_robin");
  assert.ok(await search(member));
  assert.ok((await search(member, "sent")) === false);
  assert.ok(await search(owner, "sent"));
  assert.equal(await search(other), false);
  assert.ok(await visible(member, "overdue"));
  await owner.request("/actions", draft, 409);
  const fresh = await owner.post("/actions", { ...draft, revision: before.revision, day: "2026-06-11" });
  await owner.request("/actions", { ...draft, revision: before.revision }, 409);
  await owner.request("/actions", { op: "unassignTask", thread: draft.thread, id: draft.id, revision: before.revision }, 409);
  assert.equal((await visible(member, "open")).day, "2026-06-11");
  await b.goto(origin + "/files?view=inbox");
  await line.waitFor();
  await line.getByRole("link").click();
  await b.locator("[data-file-thread][data-active=true]").waitFor();
  assert.equal(new URL(b.url()).searchParams.get("thread"), thread.id);
  assert.equal(await button(b, "Edit assignment").count(), 0);
  await queue();
  await line.waitFor();
  await snap(b, "file-tasks");
  await click(line, "Complete");
  await line.waitFor({ state: "detached" });
  assert.equal((await fetchRoom("owner", room)).threads[0].resolved, true);
  assert.equal(await search(member), false);
  assert.ok(await search(member, "done"));
  await b.getByLabel("Assignment view").selectOption("done");
  await line.waitFor();
  await click(line, "Reopen thread");
  await line.waitFor({ state: "detached" });
  assert.equal((await visible(member, "open")).resolved, false);
  await b.setViewportSize({ width: 390, height: 801 });
  await b.goto(origin + "/files?q=task:open");
  await button(b, doc.name).waitFor();
  const result = b.locator(".files-entry").filter({has:button(b,doc.name)});
  await result.getByText(/Can comment/).filter({visible:true}).first().waitFor();
  assert.match(await button(b,doc.name).getAttribute("aria-describedby"),/row-hint-/);
  await snap(b, "assigned-phone");
  await b.goto(origin + "/files?view=inbox");
  await line.waitFor();
  await snap(b, "task-inbox");
  await revoke(comment);
  assert.equal(await visible(member, "open"), undefined);
  assert.equal(await search(member), false);
  assert.equal(await visible(other, "open"), undefined);
  await b.reload();
  await b.getByRole("heading", { name: "Files inbox" }).waitFor();
  assert.equal(await line.count(), 0);
  await owner.post("/actions", { op: "unassignTask", thread: draft.thread, id: draft.id, revision: fresh.revision });
  assert.equal(await visible(owner, "sent"), undefined);
  assert.deepEqual(errors, []);
  console.log("File assignments, Work and Inbox, scoped search, resolve, reopen, stale updates and revoked access passed");
} catch (e) {
  for (const [p, n] of [
    [a, "owner"],
    [b, "member"],
  ]) {
    console.error(n, (await p.locator("body").innerText()).slice(-680));
    await snap(p, "assignment-failed-" + n);
  }
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
