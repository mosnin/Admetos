// Two signed-in application contexts. Each seed is created by Files itself,
// then reopened from its stored Office package and shared by the owner.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const owner = as("owner"),
  member = as("member"),
  tag = randomUUID().slice(0, 7);
const errors = [];
const make = async (person, width) => {
  const page = await browser.newPage({
    viewport: { width, height: 940 },
    extraHTTPHeaders: { "x-fixture-person": person },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(20000);
  if (process.env.FILES_DEBUG_NAV) {
    page.on("framenavigated", (f) => {
      if (f === page.mainFrame()) console.log(Date.now(), person, "navigated", f.url().slice(-75));
    });
    page.on("request", (r) => {
      if (r.url().endsWith("coedit") && r.postDataJSON()?.edit) console.log(Date.now(), person, "edit", r.postDataJSON()?.at);
      if (r.url().endsWith("actions") && r.postDataJSON()?.op?.startsWith("co"))
        console.log(Date.now(), person, "command", r.postDataJSON()?.op);
    });
  }
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400 && ["actions", "coedit"].includes(r.url().split("/").at(-1)))
      console.log("Response", r.request().postDataJSON()?.op, r.status());
  });
  return page;
};
const a = await make("owner", 1420),
  b = await make("member", 412);
const button = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => button(p, name).click();
const field = (p, name) => p.getByLabel(name, { exact: true });
const body = (p) => p.getByRole("textbox", { name: "Document body" });
const cell = (p, name) => p.getByRole("gridcell", { name, exact: true });
const input = async (p, name, v) => {
  await cell(p, name).click();
  await field(p, "Formula bar").fill(v);
  await field(p, "Formula bar").press("Enter");
};
const snap = async (p, name) => {
  if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/" + name + ".png" });
};
const label = (p, s) => p.locator(".files-coedit").getByText(s).first().waitFor();
const settled = (p) => label(p, "Synced with editors");
const seen = (p, s) => body(p).filter({ hasText: s }).waitFor();
const setText = async (p, s, end = true) => {
  await body(p).focus();
  await p.keyboard.press(end ? "Control+End" : "Control+Home");
  await p.keyboard.insertText(s);
};
const create = async (type, format, ext, fill) => {
  const name = "Coast " + tag + "." + ext;
  if (a.url() !== "about:blank") {
    // After leaving the editor, the new preview loads inside the current
    // SPA document. The original navigation's idle event can predate it.
    await a.locator(".files-viewer .writer-page, .files-viewer .files-sheet").first().waitFor();
    await a.waitForLoadState("networkidle");
  }
  await a.goto(origin + "/files?space=private");
  await a.waitForLoadState("networkidle");
  await click(a, "New");
  await a.getByRole("menuitem", { name: format }).click();
  await field(a, "File name").click();
  await field(a, "File name").fill(name);
  await fill();
  await click(a, "Create " + type);
  await button(a, "Create " + type).waitFor({ state: "detached" });
  const doc = (await owner.get("?view=search&q=" + tag)).items.find((i) => i.name === name);
  assert(doc?.id);
  const grant = (await owner.post("/items/" + doc.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "editor" })).share.id;
  return { ...doc, grant };
};
const open = async (p, file, edit, join = true) => {
  if (new URL(p.url()).searchParams.get("item") !== file.urn) {
    if (p.url() !== "about:blank") await p.waitForLoadState("networkidle");
    await p.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
    await p.waitForLoadState("networkidle");
  }
  const reader = edit === "Edit workbook" ? ".files-sheet" : edit === "Edit slides" ? ".deck-reader" : ".writer-page";
  await p
    .locator(".files-viewer " + reader)
    .first()
    .waitFor();
  await click(p, edit);
  if (!join) return;
  await click(p, "Edit together");
  await click(p, "Join session");
  await settled(p);
};
const pair = async (file, edit) => {
  await Promise.all([open(a, file, edit), open(b, file, edit)]);
  await a.locator(".files-coedit-people i").first().waitFor();
  assert(
    await b
      .locator(".files-window-frame")
      .last()
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
};
const disconnect = async (p) => {
  await p.route("**/api/drive/coedit", (route) =>
    engine === "webkit" ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.abort("internetdisconnected"),
  );
  await label(p, /Reconnecting/);
};
const connect = async (p) => p.unroute("**/api/drive/coedit");
const publish = async (file) => {
  await settled(a);
  await click(a, "Save version");
  await click(a, "Save for everyone");
  await button(a, "Save version").waitFor({ state: "detached" });
  await label(b, /newer version/);
  const after = await member.get("/files/" + file.id);
  assert.equal(after.versions.length, 2);
  assert.notEqual(after.item.versionId, file.versionId);
  const original = await owner.request("/files/" + file.id + "/content?v=" + file.versionId);
  assert.equal((await original.arrayBuffer()).byteLength, file.sizeBytes);
};
try {
  const doc = await create("document", "Document · Word", "docx", () => setText(a, "Route survey"));
  await pair(doc, "Edit document");
  await disconnect(b);
  await setText(b, " and the lighthouse");
  await setText(a, "Day one · ", false);
  await settled(a);
  await connect(b);
  await Promise.all([seen(a, "lighthouse"), seen(b, "Day one")]);
  assert.equal(await body(a).textContent(), await body(b).textContent());
  await click(a, "Undo");
  await b.waitForFunction(() => !document.querySelector(".writer-page[contenteditable]")?.textContent?.includes("Day one"));
  assert.match(await body(b).textContent(), /lighthouse/);
  await click(a, "Redo");
  await seen(b, "Day one");
  await a.locator(".files-coedit-caret").first().waitFor({ state: "attached" });
  await snap(a, "coedit-writer");
  await snap(b, "coedit-writer-mobile");
  await click(a, "Save version");
  await setText(b, ". Bring a map.");
  await a.getByText(/Changes arrived or are still syncing/).waitFor();
  assert(await button(a, "Save for everyone").isDisabled());
  await click(a, "Back to editor");
  await publish(doc);
  await click(b, "Open latest");
  await click(b, "Keep draft and open");
  await button(b, "Edit document").waitFor();
  await open(a, doc, "Edit document", false);
  await seen(a, "Bring a map.");
  await seen(a, "lighthouse");
  await setText(a, " A private change.");
  assert.equal(await button(a, "Edit together").count(), 0);
  await click(a, "Cancel");
  await click(a, "Discard edits");
  const copy = (await member.post("/actions", { op: "drafts" })).find((s) => s.source?.file === doc.id);
  assert(copy?.changed);
  await member.post("/actions", { op: "discardDraft", id: copy.id, revision: copy.revision });
  console.log(engine, "Writer rebase, phone, history, changed review, publication and private isolation passed");
  await b.setViewportSize({ width: 1040, height: 850 });
  const book = await create("workbook", "Workbook · Excel", "xlsx", () => input(a, "A1", "Visitors"));
  await pair(book, "Edit workbook");
  await disconnect(b);
  await input(b, "B2", "11");
  await input(a, "A2", "13");
  await settled(a);
  await connect(b);
  await cell(a, "B2").filter({ hasText: "11" }).waitFor();
  await cell(b, "A2").filter({ hasText: "13" }).waitFor();
  await input(a, "C2", "=SUM(A2:B2)");
  await cell(b, "C2").filter({ hasText: "24" }).waitFor();
  await a.locator("td[data-coedit=true]").first().waitFor();
  await snap(a, "coedit-book");
  await disconnect(b);
  await input(b, "B2", "42");
  await input(b, "B3", "18");
  await input(a, "B2", "22");
  await settled(a);
  await connect(b);
  await click(b, "Review changes");
  await b.getByText("Data · B2").waitFor();
  await snap(b, "coedit-conflict");
  await click(b, "Use shared changes");
  await cell(b, "B2").filter({ hasText: "22" }).waitFor();
  await cell(a, "B3").filter({ hasText: "18" }).waitFor();
  await cell(b, "C2").filter({ hasText: "35" }).waitFor();
  await publish(book);
  await click(b, "Open latest");
  await click(b, "Discard local draft");
  await button(b, "Edit workbook").waitFor();
  await open(a, book, "Edit workbook", false);
  await cell(a, "C2").filter({ hasText: "35" }).waitFor();
  await cell(a, "B3").filter({ hasText: "18" }).waitFor();
  await click(a, "Cancel");
  await button(a, "Edit workbook").waitFor();
  console.log(engine, "Workbook merge, overlap review, formula recalculation and XLSX reopening passed");
  const deck = await create("presentation", "Presentation · PowerPoint", "pptx", () => field(a, "Object text").fill("Visitor survey"));
  await pair(deck, "Edit slides");
  await disconnect(b);
  await b.getByRole("textbox", { name: "Speaker notes", exact: true }).fill("Start at the harbor.");
  await field(a, "Object text").fill("North Shore");
  await settled(a);
  await connect(b);
  const waitValue = (p, name, value) =>
    p.waitForFunction(
      ({ name, value }) =>
        [...document.querySelectorAll("textarea")].some((t) => t.getAttribute("aria-label") === name && t.value === value),
      { name, value },
    );
  await waitValue(b, "Object text", "North Shore");
  await waitValue(a, "Speaker notes", "Start at the harbor.");
  await a.locator(".deck-layer[data-coedit=true]").first().waitFor();
  await snap(a, "coedit-deck");
  await disconnect(b);
  await field(b, "Object text").fill("Eastern trail");
  await field(a, "Object text").fill("Wetlands");
  await settled(a);
  await connect(b);
  await click(b, "Review changes");
  await click(b, "Keep mine");
  await waitValue(a, "Object text", "Eastern trail");
  await publish(deck);
  await click(b, "Open latest");
  await click(b, "Discard local draft");
  await button(b, "Edit slides").waitFor();
  await pair(deck, "Edit slides");
  await waitValue(a, "Speaker notes", "Start at the harbor.");
  await waitValue(a, "Object text", "Eastern trail");
  await owner.post("/shares/" + deck.grant + "/revoke");
  await label(b, /editing access ended/);
  assert.equal(await field(b, "Object text").count(), 0);
  assert.equal(await button(b, "Save as…").count(), 0);
  assert.equal(await b.locator(".files-viewer,.files-edit-body").count(), 0);
  await click(b, "Back to files");
  await b.waitForURL((url) => !url.searchParams.has("item"));
  assert(!(await b.locator("body").innerText()).includes("Eastern trail"));
  await member.request("/files/" + deck.id, undefined, 404);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Deck merge, independent notes, local conflict choice, PPTX publication, editor removal and access revocation passed",
  );
} catch (e) {
  for (const [p, name] of [
    [a, "co-owner-error"],
    [b, "co-peer-error"],
  ]) {
    console.error((await p.locator("body").innerText()).slice(-610));
    await snap(p, name + "-" + engine);
  }
  console.error(errors);
  throw e;
} finally {
  await browser.close();
}
