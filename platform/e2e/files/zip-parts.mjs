import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin, extractFixture } from "./local-client.mjs";
import { zip } from "./fixtures.mjs";

assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium",
  owner = as("owner");
const tag = randomUUID().slice(0, 7),
  base = "Expedition " + tag;
const root = await owner.post("/folders", { name: "Launch " + tag, space: "private" });
const note = "Notes from the first version · " + tag;
const zipBytes = await zip({
  "Field/Specimen.txt": note,
  "Large.bin": new Uint8Array(65 * 1024 ** 2),
  "Introduction.txt": "Reading only what is needed",
  "Appendix.zip": await zip({ "Visit.txt": "Nested content " + tag }),
});
const file = await upload(base + ".zip", zipBytes, { folder: root.id, mediaType: "application/zip" });
assert.ok(zipBytes.byteLength > 64 * 1024 ** 2);
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [],
  requests = [],
  responses = [];
const prepare = async (person, width = 1300) => {
  const p = await browser.newPage({
    viewport: { width, height: 826 },
    reducedMotion: "reduce",
    extraHTTPHeaders: { "x-fixture-person": person },
  });
  p.setDefaultTimeout(20500);
  if (engine === "chromium") await p.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  p.on("pageerror", (e) => errors.push(e.message.replace(/dfv_\w+/g, "[link]")));
  p.on("request", (r) => {
    const url = new URL(r.url());
    if (person === "guest" && url.pathname.startsWith("/api/") && !url.pathname.startsWith("/api/requests/"))
      errors.push("personal route on public link");
    if (url.pathname.endsWith("/" + file.id + "/content"))
      requests.push({ person, version: url.searchParams.get("v"), range: r.headers().range });
  });
  p.on("response", (r) => {
    if (new URL(r.url()).pathname.endsWith("/" + file.id + "/content"))
      responses.push({ person, status: r.status(), length: Number(r.headers()["content-length"]), range: r.headers()["content-range"] });
  });
  return p;
};
const b = (el, name) => el.getByRole("button", { name, exact: true });
const stage = (p) => p.locator(".files-stage .files-zip").first();
const click = (p, name) => b(stage(p), name).click();
const wait = async (p) => {
  await stage(p)
    .getByText(/Loading in parts/)
    .waitFor();
};
const direct = origin + "/files?item=" + encodeURIComponent(file.urn);
const open = async (p, version = false) => {
  await p.goto(direct + (version ? "&version=" + file.versionId : ""));
  await wait(p);
};
const dataRead = (person) => responses.filter((r) => r.person === person && r.status === 206).reduce((sum, r) => sum + r.length, 0);
let scans = 0;
const inspect = async (p, label) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/parts-" + engine + "-" + label + ".png", animations: "disabled" });
  const el = stage(p);
  assert(await el.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  if (engine === "chromium") {
    const problems = await el.evaluate(async (e) =>
      (
        await window.axe.run(e, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(problems, []);
    scans++;
  }
};
let step = "start";
const page = await prepare("owner");
try {
  step = "open";
  await open(page);
  const directory = dataRead("owner");
  assert(directory > 0 && directory < 100 * 1024);
  const large = stage(page).locator("li").filter({ hasText: "Large.bin" });
  await b(large, "Save to Files").waitFor();
  assert.equal(await b(stage(page), "Large.bin").count(), 0);
  assert(await stage(page).getByRole("checkbox", { name: "Select Large.bin", exact: true }).isDisabled());
  await inspect(page, "directory");
  await click(page, "Extract all");
  await stage(page)
    .getByRole("alert")
    .filter({ hasText: /24 MiB/ })
    .waitFor();
  assert.equal(dataRead("owner"), directory);

  step = "member";
  await click(page, "Field");
  await click(page, "Specimen.txt");
  await stage(page).getByText(note, { exact: true }).waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), click(page, "Download")]);
  assert.equal(await readFile(await download.path(), "utf8"), note);
  const single = dataRead("owner");
  assert(single > directory && single < 110 * 1024);
  await inspect(page, "member");
  await click(page, "‹ Back to ZIP");
  await click(page, "‹ Back");
  await wait(page);

  step = "anonymous link";
  const link = await owner.post("/items/" + root.id + "/shares", { to: { kind: "link", days: 1 }, role: "viewer" });
  const landing = new URL(link.linkUrl, origin);
  assert.equal(landing.origin, origin);
  const guest = await prepare("guest", 360);
  await guest.goto(landing.href);
  await b(guest, file.name).click();
  await wait(guest);
  assert.equal(await b(stage(guest), "Extract all").count(), 0);
  await stage(guest).getByText("Download the ZIP to extract", { exact: true }).waitFor();
  assert.equal(await b(stage(guest), "Save to Files").count(), 0);
  await inspect(guest, "phone");
  await click(guest, "Appendix.zip");
  await click(guest, "Visit.txt");
  await stage(guest)
    .getByText("Nested content " + tag)
    .waitFor();
  assert.equal(await b(stage(guest), "Save to Files").count(), 0);
  let anonymousDownload = false;
  guest.on("download", () => (anonymousDownload = true));
  await owner.post("/shares/" + link.share.id + "/revoke");
  await click(guest, "Download");
  await guest.getByText(/Access to this ZIP has changed/).waitFor();
  assert.equal(await stage(guest).count(), 0);
  assert.equal(anonymousDownload, false);

  step = "revoked read";
  const grant = async () =>
    (await owner.post("/items/" + file.id + "/shares", { to: { kind: "person", id: "usr_lena" }, role: "viewer" })).share;
  const share = await grant();
  const reader = await prepare("member");
  await open(reader);
  const original = dataRead("member");
  await owner.post("/shares/" + share.id + "/revoke");
  await click(reader, "Introduction.txt");
  await reader.getByText(/Access to this ZIP has changed/).waitFor();
  assert.equal(dataRead("member"), original);
  assert.equal(await stage(reader).count(), 0);
  assert.equal(await reader.getByText("Reading only what is needed").count(), 0);
  assert(responses.some((r) => r.person === "member" && [403, 404].includes(r.status)));

  step = "copy restriction";
  await grant();
  const limited = await prepare("member");
  let submitted = 0;
  limited.on("request", (r) => {
    if (new URL(r.url()).pathname.includes("/api/drive/uploads")) submitted++;
  });
  await open(limited);
  await click(limited, "Introduction.txt");
  await stage(limited).getByText("Reading only what is needed").waitFor();
  await owner.post("/actions", { op: "delivery", id: file.id, set: { actions: ["copy"], scope: "readers", revision: 0 } });
  await click(limited, "Save to Files");
  await limited.getByText(/Access to this ZIP has changed/).waitFor();
  assert.equal(submitted, 0);

  await Promise.all([reader, limited, guest, page].map((p) => p.close()));
  step = "pinned version";
  await upload(file.name, await zip({ "New.txt": "New revision" }), {
    folder: root.id,
    replace: file.id,
    baseVersionId: file.versionId,
    mediaType: "application/zip",
  });
  const historic = await prepare("owner");
  await open(historic, true);
  await stage(historic).getByRole("checkbox", { name: "Select Field", exact: true }).check();
  await click(historic, "Extract selected (1)");
  const review = historic.getByRole("dialog", { name: "Extract selected items?" });
  // Stall the first selected member while keeping the directory open.
  // An abort must not queue uploads or lose the selection.
  const path = "**/files/" + file.id + "/content*";
  let reservations = 0;
  historic.on("request", (r) => {
    if (new URL(r.url()).pathname.includes("/api/drive/uploads")) reservations++;
  });
  const held = Promise.withResolvers();
  await historic.route(
    path,
    async (route) => {
      await held.promise;
      await route.abort().catch(() => {});
    },
    { times: 1 },
  );
  try {
    await Promise.all([historic.waitForRequest(path), b(review, "Extract files").click()]);
    await b(review, "Stop extraction").click();
    await historic.getByText("Extraction stopped. No files were added.").waitFor();
    assert.equal(reservations, 0);
  } finally {
    held.resolve();
  }
  await historic.unroute(path);
  await click(historic, "Extract selected (1)");
  await extractFixture(historic, review, Buffer.byteLength(note));
  await historic
    .getByText(/items? added|files? uploaded/)
    .first()
    .waitFor();
  const target = (await owner.get("?view=search&q=" + tag)).items.find((d) => d.kind === "folder" && d.name === base);
  assert(target);
  const [folder] = (await owner.get("?folder=" + target.id)).items;
  const [saved] = (await owner.get("?folder=" + folder.id)).items;
  assert.equal(await (await owner.request("/files/" + saved.id + "/content")).text(), note);
  await as("member").request("/files/" + saved.id, undefined, 404);
  assert(requests.length > 5);
  assert(requests.every((r) => r.version === file.versionId && /^bytes=\d+-\d+$/.test(r.range)));
  assert(
    responses.every((r) =>
      r.status === 206 ? r.length < 100 * 1024 && r.range?.endsWith("/" + zipBytes.byteLength) : [403, 404].includes(r.status),
    ),
  );
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "ZIP bytes",
    zipBytes.byteLength,
    "listing",
    directory,
    "including one download",
    single,
    "total requests",
    requests.length,
    "stopped then retried extraction, ZIP inside a link, revocation, copy limits and version pinning passed.",
    scans,
    "accessibility checks.",
  );
} catch (error) {
  console.error(
    step,
    errors,
    requests.length,
    responses.slice(-3),
    await Promise.all(
      browser.contexts().flatMap((c) =>
        c
          .pages()
          .filter((p) => !p.isClosed())
          .map((p) =>
            p
              .locator("body")
              .innerText()
              .then((t) => t.slice(-310)),
          ),
      ),
    ),
  );
  throw error;
} finally {
  await browser.close();
}
