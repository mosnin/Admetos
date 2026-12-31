import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload, extractFixture } from "./local-client.mjs";
import { zip } from "./fixtures.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium",
  owner = as("owner"),
  tag = randomUUID().slice(0, 7);
const label = "Inventory " + tag;
const long = "Trail " + "山".repeat(44) + ".txt";
const note = Buffer.from("North route · 雪\r\n");
const data = Buffer.from("export const label = 'Lake';\n");

// Use an independent writer. No unpacking to disk, including for links.
function tar(standard, rows) {
  const payload = JSON.stringify(rows.map(([path, type = "", body = ""]) => [path, type, Buffer.from(body).toString("base64")]));
  return execFileSync(
    process.env.PYTHON || "python3",
    [
      "-c",
      "import io, sys, tarfile, base64, json\n" +
        "out = io.BytesIO()\n" +
        "with tarfile.open(fileobj=out,mode='w',format=getattr(tarfile,sys.argv[1]+'_FORMAT')) as t:\n" +
        " for path,kind,encoded in json.load(sys.stdin):\n" +
        "  item = tarfile.TarInfo(path)\n" +
        "  value = base64.b64decode(encoded)\n" +
        "  item.size = len(value)\n" +
        "  if kind == 'dir': item.type = tarfile.DIRTYPE\n" +
        "  if kind == 'link': item.type, item.linkname = tarfile.SYMTYPE, 'Field/Index.ts'\n" +
        "  t.addfile(item,io.BytesIO(value))\n" +
        "sys.stdout.buffer.write(out.getvalue())",
      standard,
    ],
    { input: payload },
  );
}
const nested = tar("USTAR", [["Trail.md", "", "# Pine trail\n"]]);
const container = await zip({ "Guide.tar": nested });
const archive = tar("PAX", [
  ["Field/Empty", "dir"],
  ["Field/" + long, "", note],
  ["Field/Index.ts", "", data],
  ["Box.zip", "", container],
  ["Index.link", "link"],
]);
const file = await upload(label + ".tar.gz", gzipSync(archive), { space: "private" });
const raw = await upload(label + ".tar", tar("GNU", [["./" + long, "", note]]), { space: "private" });
const gz = await upload(label + ".txt.gz", gzipSync(note), { space: "private" });
const corrupt = Buffer.from(gzipSync(archive));
corrupt[corrupt.length - 8] ^= 1;
const bad = await upload("Damaged " + tag + ".tgz", corrupt, { space: "private" });
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const p = await browser.newPage({ viewport: { width: 1220, height: 850 }, reducedMotion: "reduce" });
p.setDefaultTimeout(19000);
const errors = [],
  requests = [];
p.on("pageerror", (e) => errors.push(e.message));
p.on("request", (r) => {
  if (r.url().includes("/api/drive/uploads") || r.url().startsWith("https:")) requests.push(r.method());
});
const open = (file) => p.goto(origin + "/files?item=" + encodeURIComponent(file.urn));
const stage = p.locator(".files-stage .files-zip").first();
const btn = (name) => stage.getByRole("button", { name, exact: true });
const click = (name) => btn(name).click();
const member = stage.locator(".files-zip-content");
const search = stage.getByRole("searchbox", { name: "Search in TAR.GZ" });
if (engine === "chromium") await p.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
const snapshot = async (name) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/tar-" + engine + "-" + name + ".png", animations: "disabled" });
};
async function check(name) {
  await snapshot(name);
  assert(await stage.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  if (engine === "chromium") {
    const issues = await stage.evaluate(async (el) =>
      (
        await axe.run(el, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0]?.target, v.nodes[0]?.failureSummary]),
    );
    assert.deepEqual(issues, []);
  }
}
let step = "damage";
try {
  await open(bad);
  await p.getByText(/gzip stream is damaged/).waitFor();
  assert.equal(await stage.count(), 0);
  step = "plain gzip";
  await open(gz);
  await click(label + ".txt");
  await member
    .getByText(/North route/)
    .first()
    .waitFor();
  const [download] = await Promise.all([p.waitForEvent("download"), click("Download")]);
  assert.deepEqual(await readFile(await download.path()), note);
  step = "GNU UTF-8 long name";
  await open(raw);
  await click(long);
  await member
    .getByText(/North route/)
    .first()
    .waitFor();
  await click("‹ Back to TAR");
  step = "PAX directory";
  await open(file);
  await stage.getByText("Symbolic link", { exact: true }).waitFor();
  assert(await stage.getByRole("checkbox", { name: "Select Index.link" }).isDisabled());
  await click("Extract all");
  await stage
    .getByRole("alert")
    .filter({ hasText: /Symbolic link/ })
    .waitFor();
  await check("link");
  await p.emulateMedia({ colorScheme: "dark" });
  await p.reload();
  await click("Extract all");
  await stage.getByRole("alert").filter({hasText:/Symbolic link/}).waitFor();
  await check("dark");
  await search.fill("INDEX.ts");
  await click("Field/Index.ts");
  await member.locator("pre [data-token=keyword]").first().waitFor();
  await click("‹ Back to TAR.GZ");
  step = "nested";
  await search.fill("");
  await click("Box.zip");
  await click("Guide.tar");
  await click("Trail.md");
  await member.getByRole("heading", { name: "Pine trail" }).waitFor();
  await click("‹ Back to TAR");
  await click("‹ Back");
  await btn("Guide.tar").waitFor();
  await click("‹ Back");
  await search.waitFor();
  await p.setViewportSize({ width: 320, height: 750 });
  await stage.getByRole("checkbox", { name: "Select Field", exact: true }).check();
  await search.fill("trail");
  await btn("Field/" + long).waitFor();
  await check("phone");
  step = "private extraction";
  assert.deepEqual(requests, []);
  await click("Extract selected (1)");
  const confirm = p.getByRole("dialog", { name: "Extract selected items?" });
  await confirm.getByText(/2 files · 1 empty folder/).waitFor();
  await extractFixture(p, confirm, note.length + data.length, 3);
  await p.getByText("3 items added", { exact: true }).waitFor();
  const folder = (await owner.get("?view=search&q=" + tag)).items.find((i) => i.name === label && i.kind === "folder");
  assert.ok(folder);
  assert.equal(folder.space, "private");
  const children = async (id) => (await owner.get("?folder=" + id)).items;
  const [field, ...others] = await children(folder.id);
  assert.equal(field.name, "Field");
  assert.deepEqual(others, []);
  const files = await children(field.id);
  assert.deepEqual(files.map((i) => i.name).sort(), ["Empty", "Index.ts", long]);
  assert.deepEqual(await children(files.find((i) => i.name === "Empty").id), []);
  for (const [name, expected] of [
    [long, note],
    ["Index.ts", data],
  ]) {
    const id = files.find((i) => i.name === name).id;
    assert.deepEqual(Buffer.from(await (await owner.request("/files/" + id + "/content")).arrayBuffer()), expected);
    await as("member").request("/files/" + id, undefined, 404);
  }
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Gzip corruption, plain download, GNU long names, PAX, links, nested ZIP and USTAR, phone, selected private extraction, empty folder and exact bytes passed.",
  );
} catch (e) {
  console.error(step, errors, requests, (await p.locator("body").innerText()).slice(-620));
  await snapshot("failure");
  throw e;
} finally {
  await browser.close();
}
