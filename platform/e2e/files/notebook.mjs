// Synthetic notebook. Nothing is executed, submitted or sent off the loopback host.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { chromium, firefox, webkit } from "playwright-core";
import { as, origin, upload } from "./local-client.mjs";
import { zip } from "./fixtures.mjs";
assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
assert.equal(await (await fetch(origin + "/api/test-only/ready")).text(), "files-loopback");
const engine = process.env.FILES_ENGINE ?? "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const owner = as("owner");
const root = await owner.post("/folders", { name: "Coastal notebook " + randomUUID().slice(0, 7), space: "private" });
const write = (name, bytes) => upload(name, Buffer.from(bytes), { folder: root.id, space: "private" });
const url = origin + "/files?folder=" + root.id;
let page,
  step = "open",
  offline = false,
  scans = 0;
const errors = [],
  requests = [];
const launch = async () => {
  page = await browser.newPage({ viewport: { width: 1240, height: 912 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(18000);
  if (engine === "chromium") await page.addInitScript({ path: createRequire(import.meta.url).resolve("axe-core/axe.min.js") });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (source) => {
          window.copied = source;
        },
      },
    }),
  );
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (
      /^https?:$/.test(u.protocol) &&
      (u.origin !== origin || (offline && /^\/(?:assets\/|api\/drive\/(?:calculation|files\/.*\/content))/.test(u.pathname)))
    )
      requests.push(u.pathname);
  });
  await page.route("https://**/*", (r) => r.abort());
};
const btn = (name, area = page) => area.getByRole("button", { name, exact: true });
const click = (name, area) => btn(name, area).click();
const inspect = async (label, area) => {
  await area.waitFor();
  await page.waitForTimeout(160);
  const fit = await area.evaluate((box) =>
    [box, ...box.querySelectorAll(".files-notebook-page-body,.files-notebook-cell,.files-notebook-controls,.files-reader-body")].every(
      (node) => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1,
    ),
  );
  assert(fit, label + " overflow");
  if (process.env.FILES_CAPTURE_DIR)
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/notebook-" + engine + "-" + label + ".png", animations: "disabled" });
  if (engine === "chromium") {
    const issues = await area.evaluate(async (node) =>
      (
        await axe.run(node, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          resultTypes: ["violations"],
        })
      ).violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
    );
    assert.deepEqual(issues, []);
    scans++;
  }
};
const verify = async (area) => {
  await area.getByRole("heading", { name: "Tide survey" }).waitFor();
  const plot = area.getByRole("img", { name: "Recorded heights" });
  await plot.waitFor();
  assert.deepEqual(
    await plot.evaluate(async (img) => {
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
    }),
    [610, 166],
  );
  await area.locator('[data-token="keyword"]').filter({ hasText: "for" }).first().waitFor();
  assert.equal(await area.locator("script,iframe,video,a,object,form,svg").count(), 0);
  assert.equal(await area.locator("img").count(), 1);
  assert.equal(await page.evaluate(() => window.notebookRan), undefined);
  await area.getByText(/Some outputs are hidden/).waitFor();
};
try {
  await launch();
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 610;
    canvas.height = 166;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#f1f7f8";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#153642";
    ctx.font = "bold 15px sans-serif";
    ctx.fillText("Water level (m)", 20, 28);
    [1.8, 2.5, 3.6, 4.1, 3.5, 2.1, 1.4, 1.7].forEach((h, i) => {
      const x = 22 + i * 72;
      ctx.fillStyle = i === 3 ? "#d07135" : "#0f776e";
      ctx.fillRect(x, 132 - h * 21, 53, h * 21);
      ctx.font = "13px sans-serif";
      ctx.fillStyle = "#172e37";
      ctx.fillText(h.toFixed(1), x + 16, 124 - h * 21);
      ctx.fillText(String(i + 8).padStart(2, "0") + ":00", x + 10, 151);
    });
    return canvas.toDataURL().split(",")[1];
  });
  const notebook = "Survey.ipynb",
    bundle = "Reports.zip",
    unsupported = "Old.ipynb";
  const lines = ["for hour in readings:\n", "    print(hour, readings[hour])\n", "plot(readings)"];
  const body = JSON.stringify(
    {
      nbformat: 4,
      nbformat_minor: 5,
      metadata: { language_info: { name: "Python" } },
      cells: [
        {
          cell_type: "markdown",
          source: [
            "# Tide survey\n",
            "The morning high was **4.1 meters**. Check the [source](https://assets.invalid/) before the next field visit.\n\n![Field map](https://assets.invalid/img)",
          ],
        },
        {
          cell_type: "code",
          source: lines,
          execution_count: 3,
          outputs: [
            { output_type: "display_data", data: { "image/png": png, "text/plain": "Recorded heights" } },
            { output_type: "stream", name: "stdout", text: ["8 observations", ", recorded hourly"] },
          ],
        },
        {
          cell_type: "code",
          source: "adjust(readings)",
          execution_count: 4,
          outputs: [
            { output_type: "error", traceback: ["\x1b[31mValueError\x1b[0m", "Calibration missing at station 3."] },
            {
              output_type: "display_data",
              data: { "application/javascript": "window.notebookRan=true", "text/html": '<img src="https://assets.invalid/hidden"/>' },
            },
          ],
        },
        ...Array.from({ length: 24 }, (_, i) => ({
          cell_type: "raw",
          source: "Observation " + String(i + 1).padStart(2, "0") + " in the log.",
        })),
      ],
    },
    null,
    1,
  );
  const stored = await write(notebook, body);
  await write(bundle, await zip({ [notebook]: body }));
  await write(unsupported, '{"nbformat":3,"worksheets":[]}');
  await page.goto(url);
  await click(notebook);
  const area = page.getByRole("region", { name: "Notebook preview" });
  await verify(area);
  await inspect("cells", area);
  step = "outputs";
  await click("Hide 2 saved outputs for Cell 2", area);
  assert.equal(await area.getByRole("img").count(), 0);
  await click("Show 2 saved outputs for Cell 2", area);
  await click("Copy code from Cell 2", area);
  await area.getByText("Copied", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.copied), lines.join(""));
  await click("Next cells", area);
  await area.getByText("Observation 24 in the log.").waitFor();
  await click("Previous cells", area);
  step = "filters";
  await area.getByLabel("Cell type").selectOption("error");
  await area.getByText("1 of 27 cells", { exact: true }).waitFor();
  assert.equal(await area.getByRole("article").count(), 1);
  await area.getByText(/ValueError\s+Calibration missing at station 3/).waitFor();
  await page.setViewportSize({ width: 320, height: 700 });
  await inspect("errors-phone", area);
  await click("Clear filters", area);
  const filter = area.getByRole("searchbox", { name: "Filter cells" });
  await filter.fill("recorded HOURLY");
  await area.getByText("1 of 27 cells", { exact: true }).waitFor();
  await inspect("match-phone", area);
  await filter.fill("no matching result");
  await area.getByText(/No cells match/).waitFor();
  await click("Clear filters", area);
  await page.setViewportSize({ width: 1240, height: 912 });
  step = "source";
  await click("View JSON source");
  await page.locator(".files-source").filter({ hasText: "execution_count" }).waitFor();
  await click("View notebook");
  await verify(area);
  await click("Close preview");
  await click(unsupported);
  await page
    .getByRole("alert")
    .filter({ hasText: /notebook could not be displayed/ })
    .waitFor();
  await click("View JSON source");
  await page.locator(".files-source").filter({ hasText: "worksheets" }).waitFor();
  await click("Close preview");
  assert.equal(await (await owner.request("/files/" + stored.id + "/content")).text(), body);
  await page.close();
  for (const name of [notebook, bundle]) {
    step = "offline " + name;
    offline = false;
    await launch();
    await page.goto(url);
    await click("Actions for " + name);
    await page.getByRole("menuitem", { name: "Make available offline", exact: true }).click();
    await click("Save in this tab");
    await page.getByText("Available offline in this tab.", { exact: true }).waitFor();
    await click("Done");
    offline = true;
    await page.context().setOffline(true);
    await click("Open offline files");
    await page.locator(".files-offline-name").filter({ hasText: name }).click();
    if (name === bundle) await click(notebook, page.locator(".files-offline-stage"));
    await verify(page.locator(".files-offline-stage .files-notebook"));
    await click("Close offline preview");
    await page.close();
  }
  assert.deepEqual(requests, []);
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Jupyter cells, output filtering, plot, source and copy, no execution or external requests, cold offline and ZIP passed",
    scans ? scans + " accessibility checks" : "",
  );
} catch (error) {
  console.error(
    step,
    requests,
    errors,
    (
      await page
        ?.locator("body")
        .innerText()
        .catch(() => "")
    )?.slice(-445),
  );
  if (process.env.FILES_CAPTURE_DIR && !page.isClosed())
    await page.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/notebook-" + engine + "-failure.png" });
  throw error;
} finally {
  await browser.close();
}
