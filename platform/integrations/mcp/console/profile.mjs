/** Measure our own offline file. Never navigate to a user-supplied target. */
import assert from "node:assert/strict";
import { launch } from "../../../packages/benchmark/src/browser/playwright.ts";
import { consoleHtml } from "./build.mjs";

const html = await consoleHtml({ base: "https://mcp.admetos.invalid", issuer: "https://accounts.admetos.invalid" });
const fixture = "https://fixture.example.org/decisions.html";
const browser = await launch();
assert.ok(browser, "Set PLAYWRIGHT_MODULE and CHROMIUM_PATH to run the offline benchmark");
try {
  for (const width of [390, 1440]) {
    const context = await browser.newContext({ offline: true, serviceWorkers: "block",
      viewport: { width, height: width === 390 ? 844 : 900 } });
    const failures = [];
    const page = await context.newPage();
    page.on("pageerror", () => failures.push("page"));
    page.on("console", msg => { if (msg.type() === "error") failures.push("console"); });
    await context.route("**/*", route => {
      if (route.request().url() === fixture && route.request().isNavigationRequest()) {
        return route.fulfill({ status: 200, body: html, contentType: "text/html; charset=utf-8" });
      }
      failures.push("network");
      return route.abort();
    });
    await page.goto(fixture);
    const initialRows = await page.locator("#choices summary").count();
    await page.click("a[href='#decisions']");
    await page.waitForSelector("#choices summary");
    const stats = await page.evaluate(() => {
      const data = JSON.parse(document.getElementById("source").textContent);
      const count = data.decisions.length;
      const query = document.getElementById("query");
      const list = document.getElementById("choices");
      const selectors = ["D21", "drive", "a", "D" + count, "approval", "no_such_decision_12345", ""];
      const started = list.children.length;
      // Count synchronous input handling plus style and layout. Exclude
      // automation, paint, ZIP compression, downloads and data import.
      const trials = [];
      let high = started;
      const rounds = 9;
      for (let i = 0; i <= rounds; i++) {
        const times = [];
        for (const key of selectors) {
          query.value = key;
          const start = performance.now();
          query.dispatchEvent(new Event("input", { bubbles: true }));
          const height = list.offsetHeight;
          times.push(performance.now() - start);
          if (height <= 0 || document.documentElement.scrollWidth > window.innerWidth) throw Error("Layout");
          high = Math.max(high, list.children.length);
          if (key.startsWith("D") && (list.children.length !== 1 || list.querySelector("code")?.textContent !== key)) {
            throw Error("Decision mismatch");
          }
          if (!key && started !== list.children.length) throw Error("Incomplete reset");
        }
        if (i) trials.push(Number(times.reduce((x, y) => x + y, 0).toFixed(2)));
      }
      return { count, selectors, high, trials, median: [...trials].sort((a, b) => a - b)[Math.floor(rounds / 2)] };
    });
    assert.deepEqual(failures, []);
    console.log("MCP_CONSOLE_PROFILE " + JSON.stringify({ width, browser: browser.version(), initialRows, ...stats }));
    await context.close();
  }
} finally {
  await browser.close();
}
