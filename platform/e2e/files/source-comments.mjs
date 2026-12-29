import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, firefox, webkit } from "playwright-core";
import { as, upload, origin } from "./local-client.mjs";

const engine = process.env.FILES_ENGINE || "chromium";
const browser = await { chromium, firefox, webkit }[engine].launch(
  engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" } : {},
);
const errors = [];
async function freshTab() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(15000);
  return page;
}
let p = await freshTab();
const owner = as("owner"),
  tag = randomUUID().slice(0, 6);
const btn = (n) => p.getByRole("button", { name: n, exact: true });
const click = (n) => btn(n).click();
const snap = async (n) => {
  if (process.env.FILES_CAPTURE_DIR)
    await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/source-" + engine + "-" + n + ".png", animations: "disabled" });
};
const select = async (value) =>
  p.locator(".files-stage pre.files-text").evaluate((pre, s) => {
    const index = pre.textContent.indexOf(s);
    if (index < 0) throw Error("No matching text");
    const iter = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    let n,
      offset = 0;
    const end = index + s.length;
    const range = document.createRange();
    while ((n = iter.nextNode())) {
      const next = offset + n.length;
      if (index >= offset && index < next) range.setStart(n, index - offset);
      if (end > offset && end <= next) {
        range.setEnd(n, end - offset);
        break;
      }
      offset = next;
    }
    const selected = window.getSelection();
    selected.removeAllRanges();
    selected.addRange(range);
    return selected.toString();
  }, value);
try {
  for (const ext of ["js", "md", "txt"]) {
    const fenced = String.fromCharCode(96).repeat(3);
    const text = "const width = 48;\r\nconst area = width * 2;";
    const source =
      "\uFEFF" +
      (ext === "md" ? "# Field map\r\n\r\n" + fenced + "js\r\n" : "// 🟢 Field map\r\n") +
      text +
      (ext === "md" ? "\r\n" + fenced : "");
    const value = "width = 48;\nconst area";
    const file = await upload("Map " + tag + "." + ext, Buffer.from(source), { space: "private" });
    const url = origin + "/files?item=" + encodeURIComponent(file.urn);
    if (ext !== "js") p = await freshTab();
    await p.goto(url);
    if (ext === "md") await click("Source");
    if (ext === "js") await p.locator("pre.files-text [data-token=keyword]").first().waitFor();
    await click("Comment on selection");
    await p.getByText(/Select up to 65,536/).waitFor();
    assert.equal(await select(value), value);
    await click("Comment on selection");
    await p
      .locator(".files-review-selected")
      .filter({ hasText: /Selected text/ })
      .waitFor();
    const input = p.locator(".disc > .disc-compose textarea");
    const title = "Verify units " + ext;
    await input.fill(title);
    await input.press("Enter");
    const comment = p.locator("[data-file-thread]").filter({ hasText: title });
    await comment.waitFor();
    const id = await comment.getAttribute("data-file-thread");
    // Follow the thread link without retaining the original tab's selection or editor state.
    await p.close();
    p = await freshTab();
    await p.goto(url + "&thread=" + id + "&details=1");
    const mark = p.locator("pre.files-text mark");
    await mark.waitFor();
    assert.equal(await mark.textContent(), value);
    if (ext === "js") await p.locator("pre.files-text [data-token=keyword]").first().waitFor();
    assert.equal(await p.locator("pre.files-text").textContent(), source.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n"));
    await snap(ext);
    await click("Clear highlight");
    await mark.waitFor({ state: "hidden" });
    if (ext === "md") {
      await click("Preview");
      await p.locator(".files-paper h1").waitFor();
      await p.locator("[data-file-thread]").filter({ hasText: title }).locator(".files-review-jump").click();
      await mark.waitFor();
      assert.equal(await mark.textContent(), value);
    }
    const content = await owner.request("/files/" + file.id + "/content?v=" + file.versionId);
    assert.deepEqual(Buffer.from(await content.arrayBuffer()), Buffer.from(source));
    await click("Close preview");
    await p.locator(".files-stage").waitFor({ state: "hidden" });
    await p.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    engine,
    "Multi-line selection, Prism boundaries, Markdown preview to source, direct thread links, plain text and exact original bytes passed.",
  );
} catch (e) {
  console.error(errors);
  if (!p.isClosed()) {
    console.error((await p.locator("body").innerText()).slice(-700));
    await snap("failed");
  }
  throw e;
} finally {
  await browser.close();
}
