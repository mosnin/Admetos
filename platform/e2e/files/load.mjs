// Local-only mixed load, slow previews and resource sampling. This runs
// against generated users behind the loopback Web and Store fixtures.
import { chromium } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { documents, media } from "./fixtures.mjs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
assert.equal(origin.startsWith("http://127.0.0.1:"), true);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const owner = as("owner"),
  tag = randomUUID().replaceAll("-", "").slice(0, 9);
const people = Array.from({ length: 32 }, (_, i) => "reader" + String(i).padStart(2, "0"));
const readers = people.map(as);
const metric = async (action) => {
  const r = await fetch(origin + "/api/test-only/metrics?action=" + action, { method: "POST", headers: { "x-fixture-meter": "local" } });
  assert.equal(r.status, 200);
  return r.json();
};
const samples = new Map();
async function timing(label, fn) {
  const start = performance.now();
  const result = await fn();
  if (!samples.has(label)) samples.set(label, []);
  samples.get(label).push(performance.now() - start);
  return result;
}
function report() {
  for (const [label, values] of samples) {
    values.sort((a, b) => a - b);
    const pct = (p) => Math.round(values[Math.ceil(values.length * p) - 1]);
    console.log("COMPLETED", JSON.stringify({ label, n: values.length, p50: pct(0.5), p95: pct(0.95), max: pct(1) }));
  }
}
async function concurrent() {
  const folder = await owner.post("/folders", { name: "Shared load " + tag, space: "private" });
  const shared = Buffer.from("Butterfly migration " + tag + "\n".repeat(5) + "x".repeat(8192));
  const file = await upload("Observations " + tag + ".txt", shared, { folder: folder.id });
  const path = "/files/" + file.id + "/content?v=" + file.versionId;
  const grants = [];
  for (const person of people) {
    const result = await owner.request(
      "/items/" + folder.id + "/shares",
      { to: { kind: "person", id: "usr_" + person }, role: "viewer" },
      undefined,
      { "x-fixture-directory": "readers" },
    );
    grants.push((await result.json()).share.id);
  }
  const before = await owner.get("/usage");
  // Distinct contents on every run keep the actual storage delta measurable
  // when reusing the fixture. A duplicate upload costs no new blob bytes.
  const privateBytes = readers.map((_, i) => {
    const bytes = Buffer.alloc(16384 + i, i);
    bytes.write(tag);
    return bytes;
  });
  await metric("start");
  const results = await Promise.all(
    readers.map(async (who, i) => {
      let mine;
      const tasks = [
        () => timing("list", async () => assert((await who.get("?folder=" + folder.id)).items.some((it) => it.id === file.id))),
        () => timing("find", async () => assert((await who.get("?view=search&q=" + tag)).items.some((it) => it.id === file.id))),
        () =>
          timing("range", async () => {
            const r = await who.request(path, undefined, 206, { range: "bytes=" + i + "-" + (i + 511) });
            assert.deepEqual(Buffer.from(await r.arrayBuffer()), shared.subarray(i, i + 512));
          }),
      ];
      for (let round = 0; round < 3; round++) {
        for (let j = 0; j < tasks.length; j++) await tasks[(i + j + round) % tasks.length]();
        if (round === i % 3)
          mine = await timing("private-upload", () => upload("Garden " + tag + " " + i + ".bin", privateBytes[i], { space: "private" }, who));
      }
      return mine;
    }),
  );
  await Promise.all(
    readers.map(async (who, i) => {
      const personal = (j) => "/files/" + results[j].id + "/content";
      await timing("private-read", async () =>
        assert.deepEqual(Buffer.from(await (await who.request(personal(i))).arrayBuffer()), privateBytes[i]),
      );
      await timing("cross-user-denial", () => who.request(personal((i + 1) % readers.length), undefined, 404));
    }),
  );
  const counters = await metric("stop");
  const used = await owner.get("/usage");
  assert.equal(used.reservedBytes, before.reservedBytes);
  assert.equal(
    used.bytes - before.bytes,
    privateBytes.reduce((n, b) => n + b.length, 0),
  );
  for (const id of grants) await owner.post("/shares/" + id + "/revoke");
  await Promise.all(
    readers.map((who) =>
      timing("revoked", async () => {
        await who.request(path, undefined, 404);
        assert(!(await who.get("?view=search&q=" + tag)).items.some((it) => it.id === file.id));
      }),
    ),
  );
  report();
  assert(counters.sql > 0 && counters.classA >= people.length && counters.get >= people.length * 4);
  console.log("MIXED", JSON.stringify(counters));
  console.log(
    "32 concurrent members, concurrent reservations, private isolation, usage reconciliation, revocation and changed search visibility passed",
  );
}
if (process.env.FILES_LOAD_STAGE !== "previews") await concurrent();

async function previews() {
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
    args: ["--autoplay-policy=no-user-gesture-required"],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(75000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const folder = await owner.post("/folders", { name: "Slow previews " + tag, space: "private" });
    const data = { ...(await documents()), ...(await media(page, 1600)) };
    const stage = page.locator(".files-stage");
    const jobs = [
      ["Guide.md", () => stage.locator(".files-paper strong").getByText("research").waitFor()],
      ["Project.pdf", () => page.waitForFunction(() => document.querySelector("canvas[aria-label='Page 1']")?.width > 300)],
      ["Forecast.xlsx", () => stage.getByText("Team", { exact: true }).first().waitFor()],
      [
        "Brief.docx",
        () =>
          stage
            .getByText(/Workshop proposal/)
            .first()
            .waitFor(),
      ],
      ["Archive.zip", () => stage.getByRole("button", { name: /^Research/ }).waitFor()],
      ["Sunset.png", () => page.waitForFunction(() => document.querySelector(".files-picture img")?.naturalWidth === 640)],
      ["Motion.webm", () => page.waitForFunction(() => document.querySelector(".files-stage video")?.readyState >= 1)],
    ];
    for (const [name] of jobs) await upload(name, data[name], { folder: folder.id });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");
    const network = { offline: false, latency: 120, downloadThroughput: 1500000 / 8, uploadThroughput: 750000 / 8 };
    await cdp.send("Network.emulateNetworkConditions", network);
    console.log("NETWORK", JSON.stringify(network));
    let requests = 0,
      api = 0,
      background = false,
      shortcuts = 0,
      transferred = 0;
    page.on("request", (r) => {
      requests++;
      if (r.url().startsWith(origin + "/api/")) api++;
      if (r.url() === origin + "/api/session") background = true;
      if (r.url() === origin + "/api/drive/actions" && r.postDataJSON()?.op === "linkedItems") shortcuts++;
    });
    cdp.on("Network.loadingFinished", (e) => {
      transferred += e.encodedDataLength;
    });
    async function probe(name, pass, sourceBytes, task) {
      await metric("start");
      requests = api = transferred = shortcuts = 0;
      background = false;
      const start = performance.now();
      await task();
      const ms = Math.round(performance.now() - start);
      // Include settling traffic from the open action, excluding the close.
      await page.waitForTimeout(650);
      const counters = await metric("stop");
      const result = {
        name,
        pass,
        sourceBytes,
        ms,
        requests,
        api,
        transferred,
        background: name !== "folder" && background,
        shortcuts,
        ...counters,
      };
      console.log("PREVIEW", JSON.stringify(result));
      // A 15 s workspace poll may fall inside this measurement. Each
      // refresh should re-read each shortcut panel only once.
      assert(shortcuts <= 2 + Math.floor(ms / 15000), "Excess app shortcut lookups in " + name);
      assert(counters.sql > 0);
      if (name !== "folder" && pass === 1) assert(counters.classB > 0);
    }
    const button = (name) => page.getByRole("button", { name, exact: true });
    await probe("folder", 1, 0, async () => {
      await page.goto(origin + "/files?space=private&folder=" + folder.id, { waitUntil: "domcontentloaded" });
      await button("Guide.md").waitFor();
    });
    await button("List").click();
    await page.locator('.files-browser[data-layout="list"]').waitFor();
    await page.waitForLoadState("networkidle");
    for (const pass of [1, 2]) {
      for (const [name, ready] of jobs) {
        await probe(name, pass, data[name].length, async () => {
          await button(name).click();
          await stage.waitFor();
          await ready();
        });
        await button("Close preview").click();
        await stage.waitFor({ state: "hidden" });
        await page.waitForTimeout(500);
      }
    }
    assert.deepEqual(errors, []);
    console.log("Cold folder, seven previews and repeat opens on a throttled connection passed");
  } finally {
    await browser.close();
  }
}
if (process.env.FILES_LOAD_STAGE !== "mixed") await previews();
