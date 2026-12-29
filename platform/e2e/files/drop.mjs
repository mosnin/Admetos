// Send browser File objects through the real drop event and upload queue.
// Requests go to the local Web Worker, service binding, D1 and R2.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";

const owner = as("owner"),
  member = as("member"),
  tag = randomUUID().slice(0, 6);
const actor = { workspace: "org_studio", person: "usr_robin" };
const area = { space: "workspace", folder: null };
const { approval } = await owner.post("/actions", { op: "reviewDrop", ...area });
const input = { ...area, name: "Part.txt", bytes: 3, drop: approval };
await owner.request("/uploads", input, 400);
await owner.request("/folders", { name: "Wrong", parent: null, drop: approval }, 400);
await owner.request("/uploads", { ...input, actor, drop: { ...approval, unknown: true } }, 400);
await owner.request("/uploads", { ...input, actor }, 409, { "x-fixture-session": "second" });
await owner.request("/folders", { name: "Wrong", parent: null, actor, drop: approval }, 409, { "x-fixture-session": "second" });
const root = await owner.post("/folders", { name: "Birding " + tag, space: "private" });
const named = await owner.post("/folders", { name: "Field maps", parent: root.id });
const brief = await upload("Observations.txt", Buffer.from("One"), { space: "private", folder: named.id });
const grant = (id) => owner.post("/items/" + id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" });
await grant(root.id);
await grant(brief.id);
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const page = await browser.newPage({ viewport: { width: 1300, height: 878 }, reducedMotion: "reduce" });
page.setDefaultTimeout(17000);
const requests = [],
  errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (r.method() === "POST" && r.url().includes("/api/drive") && r.headers()["content-type"]?.includes("json")) {
    requests.push({ path: new URL(r.url()).pathname.split("/").pop(), body: r.postDataJSON() });
  }
});
const shot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/drop-" + engine + "-" + name + ".png" });
};
const button = (name) => page.getByRole("button", { name, exact: true });
const dialog = page.getByRole("dialog", { name: "Review upload", exact: true });
const matching = page.getByRole("dialog", { name: "Review matching names", exact: true });
const choose = (where, label) => where.getByRole("button", { name: label, exact: true }).click();
const send = async (name, destination = page.locator(".files-dropzone"), relative = "") => {
  // The account layout can replace a temporary listing between resolving
  // a locator and executing in the page. Never send a drop into a detached
  // node. Never replay one that was actually delivered to the browser.
  for (let attempt = 0; attempt < 5; attempt++) {
    await destination.waitFor({ state: "visible" });
    const sent = await destination.evaluate(
      (node, { name, relative }) => {
        if (!node.isConnected || !node.getClientRects().length) return false;
        const file = new File(["Second edition"], name, { type: "text/plain" });
        const data = new DataTransfer();
        data.items.add(file);
        if (relative) {
          // Script-created Firefox DataTransferItems expose a flat file entry.
          // Model the directory reader a desktop supplies, including its empty
          // final page. Keep the file, events and upload path native.
          const root = relative.split("/").reduceRight(
            (child, dir) => ({
              isDirectory: true,
              name: dir,
              createReader() {
                let next = [child];
                return {
                  readEntries(done) {
                    const batch = next;
                    next = [];
                    done(batch);
                  },
                };
              },
            }),
            {
              isFile: true,
              name,
              file(done) {
                done(file);
              },
            },
          );
          Object.defineProperty(data, "items", { value: [{ kind: "file", webkitGetAsEntry: () => root }] });
        }
        for (const type of ["dragover", "drop"]) {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperty(event, "dataTransfer", { value: data });
          node.dispatchEvent(event);
          if (!event.defaultPrevented) throw new Error("The live folder did not accept " + type);
        }
        return true;
      },
      { name, relative },
    );
    if (sent) return;
  }
  throw new Error("No connected folder accepted the file");
};
const fit = async (node) =>
  assert.ok(await node.evaluate((d) => d.scrollWidth <= d.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
const complete = async (action) => {
  const r = page.waitForResponse((r) => r.url().endsWith("/complete") && r.request().method() === "POST");
  await action();
  const res = await r;
  assert.equal(res.ok(), true, "complete status " + res.status());
  return res.json();
};
try {
  await page.goto(origin + "/files?space=workspace");
  const name = "Spring " + tag + ".txt";
  await send(name);
  await dialog.getByText(/Studio members can edit/).waitFor();
  assert.ok(requests.some((r) => r.body?.op === "reviewDrop"));
  assert.ok(!JSON.stringify(requests).includes(name));
  await shot("workspace");
  await choose(dialog, "Cancel");
  await dialog.waitFor({ state: "hidden" });
  assert.ok(!JSON.stringify(requests).includes(name));
  await send(name);
  await dialog.getByRole("radio", { name: /Only me/ }).check();
  const own = await complete(() => choose(dialog, "Upload privately"));
  assert.equal(own.space, "private");
  await member.request("/files/" + own.id + "/content", undefined, 404);
  await send("Shared " + tag + ".txt");
  const shared = await complete(() => choose(dialog, "Upload here"));
  assert.equal(shared.space, "workspace");
  assert.equal(await (await member.request("/files/" + shared.id + "/content")).text(), "Second edition");
  await page.goto(origin + "/files?space=private&folder=" + root.id);
  const chosenName = "Picked " + tag + ".txt";
  await page
    .getByLabel("Upload files", { exact: true })
    .setInputFiles({ name: chosenName, mimeType: "text/plain", buffer: Buffer.from("check") });
  await dialog.getByText(/1 × person/).waitFor();
  assert.ok(!JSON.stringify(requests).includes(chosenName));
  await choose(dialog, "Cancel");
  await dialog.waitFor({ state: "hidden" });
  await send(brief.name, button(named.name));
  await dialog.getByText(/1 × person \(viewer\)/).waitFor();
  await dialog.getByText(named.name, { exact: true }).waitFor();
  await page.setViewportSize({ width: 320, height: 640 });
  await fit(dialog);
  await shot("phone");
  await choose(dialog, "Upload here");
  await matching.getByText(/also keeps 1 direct grant/).waitFor();
  const select = matching.getByRole("combobox", { name: "Action for " + brief.name });
  assert.equal(await select.inputValue(), "keep");
  await select.selectOption("replace");
  await fit(matching);
  await shot("match");
  const updated = await complete(() => choose(matching, "Continue"));
  assert.equal(updated.id, brief.id);
  assert.notEqual(updated.versionId, brief.versionId);
  assert.equal(await (await member.request("/files/" + updated.id + "/content")).text(), "Second edition");
  await page.setViewportSize({ width: 1250, height: 832 });
  const nesting = "April " + tag + "/Wetlands";
  await send("Plover.txt", button(named.name), nesting);
  const nested = await complete(() => choose(dialog, "Upload here"));
  const directory = await owner.get("?folder=" + named.id);
  const month = directory.items.find((i) => i.name === nesting.split("/")[0]);
  assert.ok(month);
  const wetland = (await owner.get("?folder=" + month.id)).items.find((i) => i.name === "Wetlands");
  assert.ok(wetland);
  assert.ok((await owner.get("?folder=" + wetland.id)).items.some((i) => i.id === nested.id));
  await send("Recheck " + tag + ".txt", button(named.name));
  await dialog.waitFor();
  await grant(named.id);
  const rejected = page.waitForResponse((r) => r.url().endsWith("/uploads") && r.request().method() === "POST");
  await choose(dialog, "Upload here");
  assert.equal((await rejected).status(), 409);
  await page.getByText(/Choose, drop or paste it again to review/).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "shared drop, privacy before file names, cancel, private override, inherited audience, replacement, nested folder, stale session and late grant passed",
  );
} catch (error) {
  await shot("failed");
  console.error((await page.locator("body").innerText()).slice(-580), errors);
  throw error;
} finally {
  await browser.close();
}
