// Run after a web production build. All issuers, data and services here
// are local. Browser tabs use real cookies, PKCE redirects, the SessionVault,
// Accounts membership checks, D1, R2 and the production DriveStore binding.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileRoomId, fileAnchor } from "../../packages/collab/src/files.ts";
import { localBrowser, signIn } from "./session-browser.mjs";
import { proofChecks } from "./proof-checks.mjs";
import { proveStorage } from "./storage-proof.mjs";
import { start, WEB } from "./session-runtime.mjs";
const btn = (page, name) => page.getByRole("button", { name, exact: true });
const capture = async (page, name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/signed-" + name + ".png", animations: "disabled" });
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function api(page, path, opts = {}) {
  return page.evaluate(
    async ({ path, body, ctx, raw, range, binary }) => {
      const headers = new Headers();
      if (ctx) headers.set("x-files-context", ctx);
      if (body !== undefined) headers.set("content-type", binary ? "application/octet-stream" : "application/json");
      if (range) headers.set("range", range);
      const r = await fetch("/api/" + path, {
        headers,
        credentials: "same-origin",
        redirect: "manual",
        ...(body !== undefined ? { method: "POST", body: binary ? new TextEncoder().encode(body) : JSON.stringify(body) } : {}),
      });
      const result = {
        status: r.status,
        context: r.headers.get("x-files-context"),
        cache: r.headers.get("cache-control"),
        range: r.headers.get("content-range"),
      };
      if (!r.ok) return result;
      return { ...result, body: raw ? await r.text() : await r.json() };
    },
    { path, ...opts },
  );
}
async function data(page, path, opts) {
  const result = await api(page, path, opts);
  assert(result.status >= 200 && result.status < 300, "Unexpected HTTP " + result.status + " for " + path.split("/").slice(0, 2).join("/"));
  return result.body;
}
async function upload(page, name, content) {
  const done = page.waitForResponse(
    (r) => r.url().startsWith(WEB + "/api/drive/uploads/") && r.url().endsWith("/complete") && r.request().method() === "POST",
  );
  await page.getByLabel("Upload files", { exact: true }).setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
  const receipt = await done;
  assert.equal(receipt.ok(), true, "Upload returned " + receipt.status());
  const file = await receipt.json();
  await btn(page, name).waitFor();
  const queue = page.getByRole("complementary", { name: "Uploads" });
  await btn(queue, "Dismiss").click();
  return file;
}
async function checkObject(s, person, workspace, file, content, extra = 0, reserved = 0) {
  const version = await s.store
    .prepare("SELECT org_id,created_by,object_key,sha256,bytes,scan,inspection FROM file_version WHERE id=? AND file_id=?")
    .bind(file.versionId, file.id)
    .first();
  assert(version);
  assert.equal(version.created_by, person.id);
  assert.equal(version.org_id, workspace.id);
  assert.equal(version.scan, "clean");
  assert.equal(version.inspection, "managed");
  assert.equal(version.sha256, digest(content));
  assert.equal(version.bytes, Buffer.byteLength(content));
  assert(s.inspections.includes(version.sha256));
  const objects = await s.runtime.getR2Bucket("FILES", "drive");
  const blob = await objects.get(version.object_key);
  assert(blob);
  assert.equal(digest(new Uint8Array(await blob.arrayBuffer())), version.sha256);
  const usage = await s.store.prepare("SELECT used_bytes,reserved_bytes FROM org_usage WHERE org_id=?").bind(workspace.id).first();
  assert.equal(usage.used_bytes, version.bytes + extra);
  assert.equal(usage.reserved_bytes, reserved);
}
async function share(person, owner, file, name) {
  await btn(owner, "Actions for " + name).click();
  await owner.getByRole("menuitem", { name: "Share", exact: true }).click();
  const dialog = owner.getByRole("dialog", { name: "Share " + name, exact: true });
  await dialog.getByLabel("Find a person").fill(person.email);
  await dialog.getByRole("option", { name: new RegExp(person.name) }).click();
  await dialog.getByRole("tab", { name: "Can comment", exact: true }).click();
  await dialog.getByText(/Current access/).waitFor();
  await capture(owner, "share");
  const done = owner.waitForResponse((r) => r.url().endsWith("/items/" + file.id + "/shares") && r.request().method() === "POST");
  await btn(dialog, "Share").click();
  const grant = await done;
  assert(grant.ok(), "Share failed with " + grant.status());
  const { share } = await grant.json();
  assert.equal(share.role, "commenter");
  await btn(dialog, "Done").click();
  return share;
}
async function personalPicker(page, member, state, actor, solo, otherBytes) {
  await page.goto(WEB + "/chat");
  await btn(page, "Ask Files").click();
  const ask = page.getByRole("dialog", { name: "Ask Files in Chat" });
  await btn(ask, "Choose sources").click();
  const name = "Canvas delivery.txt",
    content = "Canvas delivery is on Friday.";
  await page
    .locator('input[aria-label="Choose files on device"]')
    .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(content) });
  const review = page.getByRole("dialog", { name: "Upload to Files", exact: true });
  await review.getByText(/agents with Files access/).waitFor();
  await capture(page, "upload");
  const pending = page.waitForResponse((r) => r.url().startsWith(WEB + "/api/drive/uploads/") && r.url().endsWith("/complete"));
  await btn(review, "Upload to My files").click();
  const picked = await (await pending).json();
  assert.equal(picked.space, "workspace");
  await btn(page, "Select 1 upload").click();
  await btn(page, "Use 1 file").click();
  await btn(ask, "Remove source " + name).waitFor();
  await checkObject(state, actor, solo, picked, content, otherBytes);
  assert.equal((await api(member, "drive/files/" + picked.id + "/content", { raw: true })).status, 404);
  await ask.getByLabel("Question for Files").fill("When is canvas delivery?");
  await btn(ask, "Ask Files").click();
  await ask.locator("blockquote").filter({ hasText: content }).waitFor();
  await btn(ask, "Save excerpts").click();
  const picker = page.getByRole("dialog", { name: "Save to Files", exact: true });
  await picker.getByText(/agents with Files access/).waitFor();
  assert.equal(await picker.getByLabel("Look in").inputValue(), "workspace");
  assert.equal(await picker.locator('option[value="private"]').count(), 0);
  await picker.getByLabel("File name").fill("Delivery schedule.md");
  await btn(picker, "Save here").click();
  const success = page.getByRole("dialog", { name: "Saved to Files", exact: true });
  const uri = new URL(await success.getByRole("link", { name: "Open in Files" }).getAttribute("href"), WEB);
  const saved = (await data(page, "drive/files/" + uri.searchParams.get("item").split(":").at(-1))).item;
  assert.equal(saved.space, "workspace");
  const body = await data(page, "drive/files/" + saved.id + "/content", { raw: true });
  assert(body.includes(content) && body.includes(picked.versionId));
  await checkObject(state, actor, solo, saved, body, otherBytes + Buffer.byteLength(content));
  await page.goto(WEB + "/files");
  await btn(page, "My files").click();
  await btn(page, name).waitFor();
  await btn(page, saved.name).waitFor();
  console.log("Personal picker, account scope, saved result, scanned objects, private R2 bytes and total usage passed.");
}
async function switchTo(page, from, to) {
  await btn(page, "Switch workspace, " + from.name).click();
  const list = page.getByRole("list", { name: "Your workspaces" });
  await list.getByRole("button", { name: to.personal ? /Personal Files/ : new RegExp(to.name) }).click();
  await page
    .getByRole("dialog")
    .getByText(/Other Files tabs/)
    .waitFor();
  if (to.personal) await capture(page, "choose");
  await btn(page.getByRole("dialog"), "Switch workspace").click();
  await page.waitForURL((u) => u.origin === WEB && u.pathname === "/files" && u.searchParams.get("workspace") === to.id);
  await btn(page, "New").waitFor();
  const current = await data(page, "drive/workspaces");
  assert.equal(current.workspace.id, to.id);
}
async function productCheck(state, owner, file, content) {
  const { owner: actor, studio, credentials } = state.people;
  const test = await state.runtime.getWorker("fixtures");
  const target = { app: "candor", origin: "https://candor.sh", workspace: studio.id, mode: "grant" };
  assert.equal((await api(owner, "drive/picker", { body: target })).status, 403);
  const token = await test.productAccess(studio.id, actor.id, credentials);
  assert(typeof token === "string");
  assert.equal((await test.asProduct(token, { id: file.id })).status, 404);
  const { file: choice } = await data(owner, "drive/picker", {
    body: { ...target, file: { id: file.id, versionId: file.versionId, tracking: "keep", action: "read", days: 7 } },
  });
  const ref = { grant: choice.grant.id };
  const read = await test.asProduct(token, ref);
  assert.equal(read.status, 200);
  assert.equal(read.body, content);
  assert(await test.productAccess(studio.id, actor.id, null));
  assert.equal((await test.asProduct(token, ref)).status, 401);
  assert.equal((await api(owner, "drive/picker", { body: target })).status, 403);
  console.log("Enrolled Candor, real product token, approved SDK read and denial on removal passed.");
}
async function negativeChecks(state, page, file, content, bytes) {
  const ctx = (await data(page, "session")).filesContext;
  const baseline = await data(page, "drive/usage");
  assert.equal(baseline.maxFileBytes, 512 * 1024 ** 2);
  for (const [scenario, status] of [
    ["offline", 503],
    ["partial", 503],
    ["reject", 451],
  ]) {
    const body = "Harmless test paragraph for " + scenario;
    state.faults.set(digest(body), scenario);
    const receipt = await data(page, "drive/uploads", {
      ctx,
      body: { name: file.name, bytes: body.length, replace: file.id, baseVersionId: file.versionId },
    });
    const url = "drive/uploads/" + receipt.handle;
    assert.equal((await data(page, "drive/usage")).reservedBytes, baseline.reservedBytes + body.length);
    const part = await api(page, url + "/parts/1", { ctx, body, binary: true });
    assert.equal(part.status, 200);
    const complete = await api(page, url + "/complete", { ctx, body: {} });
    assert.equal(complete.status, status, "Error handling for " + scenario);
    assert(state.inspections.includes(digest(body)));
    const after = await data(page, "drive/usage");
    assert.equal(after.bytes, baseline.bytes);
    assert.equal(after.reservedBytes, baseline.reservedBytes);
    assert.equal((await data(page, "drive/files/" + file.id)).item.versionId, file.versionId);
    assert.equal(await data(page, bytes, { raw: true }), content);
    const versions = await state.store.prepare("SELECT COUNT(*) AS n FROM file_version WHERE file_id=?").bind(file.id).first();
    assert.equal(versions.n, 1);
  }
  console.log("Unavailable, truncated and rejected inspections released reservations and preserved the original.");
}
async function signOut(owner, second, studio, bytes, content) {
  const browserCookies = (await owner.context().cookies(WEB)).filter((c) => c.name === "__Host-admetos");
  assert.equal(browserCookies.length, 1);
  const [session] = browserCookies;
  assert(session.secure && session.httpOnly && session.path === "/");
  await btn(owner, studio.name).click();
  const end = owner.waitForResponse((r) => r.url() === WEB + "/auth/logout" && r.request().method() === "POST");
  await owner.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  assert.equal((await end).status(), 303);
  await owner.waitForURL((u) => u.origin !== WEB || !u.pathname.startsWith("/files"));
  assert(!(await owner.context().cookies(WEB)).some((c) => c.name === session.name));
  // A browser with the old test cookie must also have lost access.
  const old = await owner.context().browser().newPage();
  await old.context().addCookies(browserCookies);
  const denied = await old.goto(WEB + "/api/" + bytes);
  assert.equal(denied.status(), 401);
  assert.equal(await data(second, bytes, { raw: true }), content);
  await old.close();
  console.log("Sign out cleared the cookie and server record without ending the independent session.");
}
async function filesInChat(owner, member, file, label, content, room, grant) {
  const messages = [];
  const observe = (r) => {
    if (r.method() === "POST" && new URL(r.url()).pathname.startsWith("/api/chat")) messages.push(r.method());
  };
  owner.on("request", observe);
  await btn(owner, "Actions for " + label).click();
  await owner.getByRole("menuitem", { name: "Ask about this file" }).click();
  await owner.getByLabel("Question for Files").fill("When do the prints arrive?");
  await btn(owner, "Open in Chat").click();
  await owner.waitForURL(WEB + "/chat");
  const panel = owner.getByRole("dialog", { name: "Ask Files in Chat" });
  await btn(panel, "Ask Files").click();
  const quote = panel.locator(".files-evidence blockquote").filter({ hasText: content });
  await quote.waitFor();
  const link = new URL(await quote.locator("a").getAttribute("href"), WEB);
  assert.equal(link.searchParams.get("version"), file.versionId);
  assert.equal(link.searchParams.get("item"), file.urn);
  await capture(owner, "ask");
  await btn(panel, "Ask a follow-up").click();
  await panel.getByLabel("Question for Files").fill("Monday");
  await btn(panel, "Ask Files").click();
  await quote.waitFor();
  await btn(panel, "Save excerpts").click();
  const picker = owner.getByRole("dialog", { name: "Save to Files", exact: true });
  await picker.getByLabel("File name").fill("Print delivery.md");
  await picker.getByText("Only you can open new files unless you share them.").waitFor();
  await capture(owner, "save");
  await btn(picker, "Save here").click();
  const success = owner.getByRole("dialog", { name: "Saved to Files", exact: true });
  const open = new URL(await success.getByRole("link", { name: "Open in Files" }).getAttribute("href"), WEB);
  const id = open.searchParams.get("item").split(":").at(-1);
  const note = (await data(owner, "drive/files/" + id)).item;
  assert.equal(note.name, "Print delivery.md");
  assert.equal(note.space, "private");
  const path = "drive/files/" + id + "/content?v=" + note.versionId;
  const body = await data(owner, path, { raw: true });
  assert(body.includes(content) && body.includes(link.href));
  assert(!body.includes("When do the prints arrive?"));
  assert.equal((await api(member, path, { raw: true })).status, 404);
  await btn(success, "Done").click();
  await btn(panel, "Done").click();
  console.log("Saved private excerpts with an exact source link inside Chat. No prompt or new source grant.");
  console.log("The signed-in Files question and follow-up opened directly in Chat with the exact saved source.");
  await btn(owner, "File activity").click();
  const card = owner.locator(".files-comment-alerts ul>li").filter({ hasText: label }).first();
  await card.locator(".files-activity-head").click();
  await owner.getByLabel(/Reply on this file/).fill("Confirmed on Monday.");
  await btn(owner, "Post reply").click();
  await owner.getByText("Reply posted to the file.").waitFor();
  assert.equal((await data(member, room)).threads[0].comments.length, 2);
  await capture(owner, "comment");
  await data(owner, "drive/shares/" + grant.id + "/revoke", { body: {} });
  assert.equal((await api(member, room)).status, 404);
  console.log("Mention, reply and access removal passed with actual local Accounts and Collab.");
  const action = (p, body) => data(p, "drive/actions", { body });
  await action(member, { op: "askAccess", id: file.id, role: "commenter", note: "Please confirm the delivery." });
  await btn(owner.locator(".files-chat-requests"), "Check again").click();
  const request = owner.locator(".files-chat-requests li").filter({ hasText: label });
  await request.getByLabel("Approve role").selectOption("commenter");
  await capture(owner, "request");
  await btn(request, "Approve").click();
  await request.waitFor({ state: "detached" });
  assert.equal((await action(owner, { op: "inbox" })).requests.length, 0);
  assert.equal((await data(member, "drive/files/" + file.id)).external.role, "commenter");
  const [invitation] = await action(owner, { op: "invitations", id: file.id });
  assert(invitation);
  await action(owner, { op: "inviteDecision", action: "revoke", id: invitation.id });
  assert.equal((await api(member, room)).status, 404);
  owner.off("request", observe);
  assert.deepEqual(messages, []);
  console.log("A signed-in Files access decision in Chat reached the correct account. No agent message was sent.");
  return { note, body, path };
}

async function interruptedUpload(owner, member, start) {
  const ctx = start.filesContext;
  const subject = { person: start.person.id, workspace: start.workspace.id };
  const name = "Interrupted installation notes.txt";
  const text = "Use the north wall for the large prints.";
  const bytes = Buffer.byteLength(text);
  const action = (page, body) => data(page, "drive/actions", { body });
  const delayed = "A second print should hang beside it.";
  const rootName = "Gallery plan",
    fingerprint = digest([name, text, delayed].join("/"));
  const review = await action(owner, { op: "reviewDrop", folder: null, space: "private" });
  assert(review.folderRecovery);
  const drop = await action(owner, {
    op: "startFolderTransfer",
    space: "private",
    name: rootName,
    files: 2,
    folders: 1,
    bytes: bytes + Buffer.byteLength(delayed),
    fingerprint,
    drop: review.approval,
  });
  const create = { space: "private", actor: subject, name: rootName, parent: null };
  const folder = (await data(owner, "drive/folders", { ctx, body: { ...create, drop } })).id;
  const opened = await data(owner, "drive/uploads", {
    ctx,
    body: { name, bytes, space: "private", actor: subject, mediaType: "text/plain", folder, drop, startIntent: randomUUID() },
  });
  const path = "drive/uploads/" + opened.handle;
  assert.equal((await api(owner, path + "/parts/1", { ctx, body: text, binary: true })).status, 200);
  const { items } = await data(owner, "drive/transfers");
  assert.equal(items.length, 1);
  const item = items[0];
  assert.equal(item.receivedBytes, bytes);
  assert.equal(item.review.audience, "self");
  assert.deepEqual((await data(member, "drive/transfers")).items, []);
  const key = { id: drop.tree.id, revision: 1, fingerprint };
  const prior = await action(owner, { op: "reviewFolderTransfer", ...key });
  assert.deepEqual(await action(member, { op: "folderTransfers" }), []);
  return { item, bytes, text, name, path, tree: { key, create, prior, delayed, folder, drop } };
}

async function restartRecovery(state, owner, second, member, interrupted, extra) {
  const { item, bytes, text, name, path } = interrupted;
  const identity = await data(second, "session");
  const { key, create, prior, delayed, folder, drop: oldDrop } = interrupted.tree;
  const ctx = identity.filesContext;
  const action = (body) => data(second, "drive/actions", { ctx, body });
  const [receipt] = await action({ op: "folderTransfers" });
  assert.equal(receipt.id, key.id);
  assert.equal(receipt.started, 1);
  const fresh = await action({ op: "reviewFolderTransfer", ...key });
  assert.notEqual(fresh.proof, prior.proof);
  assert.equal(fresh.files[0].transfer.id, item.id);
  assert.equal((await api(second, "drive/actions", { ctx, body: { op: "resumeFolderTransfer", ...key, proof: prior.proof } })).status, 409);
  const drop = await action({ op: "resumeFolderTransfer", ...key, proof: fresh.proof });
  assert.equal((await data(second, "drive/folders", { ctx, body: { ...create, drop } })).id, folder);
  assert.equal((await api(owner, "drive/folders", { body: { ...create, drop: oldDrop } })).status, 409);
  const { items } = await data(second, "drive/transfers");
  assert.equal(items.length, 1);
  assert.equal(items[0].id, item.id);
  assert.notEqual(items[0].review.proof, item.review.proof);
  const stale = await api(second, "drive/transfers/resume", {
    ctx: identity.filesContext,
    body: { id: item.id, revision: item.revision, proof: digest("1=" + digest(text)), review: item.review.proof },
  });
  assert.equal(stale.status, 409);
  assert.equal((await data(second, "drive/usage")).reservedBytes, bytes);
  await second.goto(WEB + "/files?view=storage");
  await second.getByLabel("Review originals", { exact: true }).setInputFiles([{ name, mimeType: "text/plain", buffer: Buffer.from(text) }]);
  const dialog = second.getByRole("dialog", { name: "Review unfinished uploads" });
  await dialog.getByText(/0 B to send/).waitFor();
  await capture(second, "recovery");
  let sent = 0;
  const count = (r) => {
    if (r.url().includes("/parts/")) sent++;
  };
  second.on("request", count);
  const finished = second.waitForResponse((r) => r.url().startsWith(WEB + "/api/drive/uploads/") && r.url().endsWith("/complete"));
  await btn(dialog, "Resume 1 upload").click();
  const response = await finished;
  assert(response.ok());
  const file = await response.json();
  second.off("request", count);
  assert.equal(sent, 0);
  await btn(second.getByRole("dialog", { name: "Recovery results" }), "Done").click();
  const content = "drive/files/" + file.id + "/content";
  assert.equal(await data(owner, content, { raw: true }), text);
  assert.equal((await api(member, content, { raw: true })).status, 404);
  assert.equal((await api(owner, path)).status, 404);
  assert.deepEqual((await data(owner, "drive/transfers")).items, []);
  await checkObject(state, identity.person, identity.workspace, file, text, extra);
  const entry = { ...drop, tree: { ...drop.tree, slot: 1 } };
  const later = await data(second, "drive/uploads", {
    ctx,
    body: {
      actor: create.actor,
      name: "East wall.txt",
      bytes: Buffer.byteLength(delayed),
      mediaType: "text/plain",
      folder,
      space: "private",
      drop: entry,
      startIntent: randomUUID(),
    },
  });
  const url = "drive/uploads/" + later.handle;
  assert.equal((await api(second, url + "/parts/1", { ctx, body: delayed, binary: true })).status, 200);
  const last = await data(second, url + "/complete", { ctx, body: {} });
  await checkObject(state, identity.person, identity.workspace, last, delayed, extra + bytes);
  assert.deepEqual(await action({ op: "folderTransfers" }), []);
  const children = (await data(second, "drive?folder=" + folder)).items;
  assert.deepEqual(children.map((n) => n.id).sort(), [file.id, last.id].sort());
  assert.equal((await api(member, "drive/files/" + last.id + "/content", { raw: true })).status, 404);
  console.log("The fresh login recovered the exact folder, retired the previous tab and uploaded its waiting file once.");
  console.log(
    "A fresh Accounts login resumed after a cold restart. Rejected the old review, resent zero parts and verified private D1 and R2 bytes.",
  );
}

async function verify(state, local) {
  const { owner: actor, member: person, studio, archive } = state.people;
  const owner = await signIn(local, state, actor);
  const start = await data(owner, "session");
  assert.equal(start.person.id, actor.id);
  assert.equal(start.workspace.id, studio.id);
  const accounts = await data(owner, "drive/workspaces");
  assert.equal(accounts.workspaces.length, 3);
  const solo = accounts.workspaces.find((w) => w.personal);
  assert(solo);
  const label = "Exhibition notes.txt",
    content = "The new prints arrive on Monday.";
  await btn(owner, "Only me").click();
  await btn(owner, "New").click();
  await owner.getByRole("menuitem", { name: "New folder", exact: true }).click();
  const field = owner.getByLabel("Name", { exact: true });
  await field.fill("Watercolors");
  await field.press("Enter");
  await btn(owner, "Watercolors").click();
  await owner.getByText("This folder is empty").waitFor();
  const file = await upload(owner, label, content);
  await checkObject(state, actor, studio, file, content);
  const bytes = "drive/files/" + file.id + "/content?v=" + file.versionId;
  assert.equal((await data(owner, "drive/usage")).bytes, Buffer.byteLength(content));
  const range = await api(owner, bytes, { range: "bytes=4-6", raw: true });
  assert.equal(range.status, 206);
  assert.equal(range.body, "new");
  assert.equal(range.range, "bytes 4-6/" + Buffer.byteLength(content));
  console.log("Signed-in workspace upload matched the scanner input, D1 usage, R2 object and ranged read.");
  await negativeChecks(state, owner, file, content, bytes);
  const member = await signIn(local, state, person);
  assert.equal((await data(member, "session")).person.id, person.id);
  assert.notEqual((await data(member, "drive/workspaces")).workspaces.find((w) => w.personal)?.id, solo.id);
  assert.equal((await api(member, bytes, { raw: true })).status, 404);
  const grant = await share(person, owner, file, label);
  await btn(member, "Shared with me").click();
  await btn(member, label).click();
  await member.locator(".files-viewer").getByText(content, { exact: true }).waitFor();
  assert.equal(await data(member, bytes, { raw: true }), content);
  await capture(member, "shared");
  const room = "collab/v1/rooms/" + fileRoomId(file.id) + "/threads";
  await data(member, room, {
    body: {
      body: "@[" + actor.name + "](" + actor.id + ") Confirm the arrival date",
      anchor: fileAnchor(file.versionId, { paragraph: 1 }),
    },
  });
  const saved = await filesInChat(owner, member, file, label, content, room, grant);
  await checkObject(state, actor, studio, saved.note, saved.body, Buffer.byteLength(content));
  assert.equal((await api(member, bytes, { raw: true })).status, 404);
  assert.equal((await api(member, room)).status, 404);
  console.log("Second login, explicit sharing, discussion and immediate revocation passed.");
  const interrupted = await interruptedUpload(owner, member, start);
  // Stop the whole runtime. Reopen just the private test stores and
  // confirm both an existing browser cookie and a new login can read.
  // Leave the app in both pages so background refresh and room polls
  // are paused, keeping exactly the same browser session cookies.
  for (const page of [owner, member]) await page.goto("about:blank");
  await state.restart();
  for (const page of [owner, member]) {
    await page.goto(WEB + "/files");
    await btn(page, "New").waitFor();
  }
  assert.equal(await data(owner, bytes, { raw: true }), content);
  assert.equal((await api(member, bytes, { raw: true })).status, 404);
  await checkObject(state, actor, studio, file, content, Buffer.byteLength(saved.body), interrupted.bytes);
  await checkObject(state, actor, studio, saved.note, saved.body, Buffer.byteLength(content), interrupted.bytes);
  assert.equal(await data(owner, saved.path, { raw: true }), saved.body);
  assert.equal((await api(member, saved.path, { raw: true })).status, 404);
  console.log("R2, metadata, session and revoked access survived a cold runtime restart.");
  const second = await signIn(local, state, actor, studio, state.people.pass);
  assert.notEqual((await data(second, "session")).filesContext, start.filesContext);
  assert.equal(await data(second, bytes, { raw: true }), content);
  await btn(second, "Only me").click();
  await btn(second, "Watercolors").click();
  await btn(second, label).click();
  await second.locator(".files-viewer").getByText(content, { exact: true }).waitFor();
  console.log("An independent password sign-in reopened the file and verified its bytes.");
  await restartRecovery(state, owner, second, member, interrupted, Buffer.byteLength(content) + Buffer.byteLength(saved.body));
  await switchTo(owner, studio, solo);
  assert.equal((await api(owner, bytes, { raw: true })).status, 404);
  assert.equal((await api(owner, "drive/folders", { ctx: start.filesContext, body: { space: "workspace", name: "Stale" } })).status, 409);
  await btn(owner, "My files").click();
  const note = "Only my personal account can read this copy.";
  const personalFile = await upload(owner, label, note);
  await checkObject(state, actor, solo, personalFile, note);
  await owner.reload();
  await btn(owner, label).click();
  await owner.locator(".files-viewer").getByText(note, { exact: true }).waitFor();
  await capture(owner, "personal");
  await btn(owner, "Close preview").click();
  await personalPicker(owner, member, state, actor, solo, Buffer.byteLength(note));
  await switchTo(owner, solo, archive);
  assert.equal((await api(owner, bytes, { raw: true })).status, 404);
  assert.equal((await api(owner, "drive/files/" + personalFile.id + "/content", { raw: true })).status, 404);
  assert.equal(await data(second, bytes, { raw: true }), content);
  await switchTo(owner, archive, studio);
  assert.equal(await data(owner, bytes, { raw: true }), content);
  assert.equal((await api(owner, "drive/files/" + personalFile.id + "/content", { raw: true })).status, 404);
  console.log("Personal and team versions stayed separate across account switches and reload.");
  await productCheck(state, owner, file, content);
  const scope = { person: actor.id, workspace: studio.id };
  await assert.rejects(proveStorage(owner, owner, scope), /two fresh/);
  await assert.rejects(proveStorage(owner, member, scope), /signed-in test user/);
  await assert.rejects(proveStorage(owner, second, { ...scope, workspace: archive.id }), /signed-in test user/);
  const proof = await proveStorage(owner, second, scope);
  assert.equal(proof.receipts.length, 2);
  for (const receipt of proof.receipts) {
    assert.equal((await api(member, "drive/files/" + receipt.id + "/content", { raw: true })).status, 404);
  }
  await proofChecks(state, proof);
  console.log("New private samples, session guards, multipart retry, daily peak, R2 and both downloads passed.");
  await data(owner, "drive/items/" + file.id + "/shares", { body: { to: { kind: "person", id: person.id }, role: "viewer" } });
  assert.equal(await data(member, bytes, { raw: true }), content);
  await state.db.prepare('DELETE FROM "member" WHERE "organizationId"=? AND "userId"=?').bind(studio.id, person.id).run();
  const ended = await api(member, bytes, { raw: true });
  assert.equal(ended.status, 403);
  assert.equal(ended.context, "ended");
  assert.equal((await api(member, room)).status, 404);
  assert.equal(await data(owner, bytes, { raw: true }), content);
  await signOut(owner, second, studio, bytes, content);
  assert.deepEqual(state.denied, []);
  assert.deepEqual(local.errors, []);
  console.log("Removing membership in Accounts stopped file and discussion access.");
}
const s = await start();
try {
  const local = await localBrowser(s);
  try {
    await verify(s, local);
  } catch (error) {
    if (process.env.FILES_TEST_DEBUG)
      for (const [index, c] of local.browser.contexts().entries()) {
        const page = c.pages()[0];
        if (page && new URL(page.url()).origin === WEB && ["/files", "/chat"].includes(new URL(page.url()).pathname))
          await capture(page, "failure-" + index).catch(() => {});
      }
    throw error;
  } finally {
    await local.close();
  }
} finally {
  await s.close();
}
