// From platform/company after "bash make.sh preview", with Playwright available.
// No HTTP server or network access. Optional CAPTURES points to a scratch directory.
const { chromium } = require("playwright"),
  path = require("node:path"),
  assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: process.env.SOFTWARE_GPU ? ["--enable-unsafe-swiftshader"] : [],
  });
  try {
    const p = await browser.newPage({
      viewport: { width: 390, height: 844 },
      reducedMotion: "reduce",
      colorScheme: "dark",
    });
    p.setDefaultTimeout(14000);
    const errors = [];
    p.on("pageerror", (e) => {
      console.error(e.message);
      errors.push(e.message);
    });
    await p.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (
        u.origin !== "https://study.invalid" ||
        route.request().method() !== "GET"
      ) {
        errors.push("Unexpected external request");
        return route.abort();
      }
      return route.fulfill({
        path: path.resolve(
          "preview",
          path.basename(u.pathname) || "index.html",
        ),
      });
    });
    const shot = async (name) => {
      await p.waitForTimeout(375);
      const [view, body] = await p.evaluate(() => [
        innerWidth,
        document.documentElement.scrollWidth,
      ]);
      assert.ok(view >= body, name + " overflows, " + view + " vs " + body);
      if (process.env.CAPTURES)
        await p.screenshot({
          path: path.join(process.env.CAPTURES, name + ".png"),
        });
      console.log("PASS", name);
    };
    const click = async (name) =>
      p
        .getByRole("button", { name, exact: typeof name === "string" })
        .first()
        .click();
    const dialog = p.getByRole("dialog");
    const focus = (name) =>
      p.locator("table").getByText(name, { exact: true }).first().click();
    const text = (name) => p.getByText(name, { exact: true }).first().waitFor();
    const inDialog = (name) =>
      dialog.getByRole("button", { name, exact: true }).click();
    const url = "https://study.invalid/";
    await p.goto(url);

    for (const width of [390, 320, 768, 1024, 1280]) {
      await p.setViewportSize({ width, height: width >= 768 ? 900 : 844 });
      for (const section of [
        "home",
        "agents",
        "telemetry",
        "evaluations",
        "access",
        "integrations",
        "usage",
      ]) {
        await p.goto(url + "#" + section);
        await p.waitForSelector("main." + section);
        await shot(section + width);
        const overflow = await p.evaluate(() =>
          Array.from(
            document.querySelectorAll("th,td,button,select,input,.plot"),
          )
            .filter(
              (el) =>
                el.getBoundingClientRect().right > innerWidth + 1 ||
                el.getBoundingClientRect().left < -1,
            )
            .map((x) => x.innerText || x.tagName),
        );
        assert.deepEqual(overflow, [], section + width + " clipped");
        if (width === 390 && section === "home") {
          await p
            .getByRole("button", { name: /Migration links failed/ })
            .click();
          await shot("inspect390");
          await inDialog("View trace");
          await shot("trace390");
          await inDialog("Close");
          await p.evaluate(() => scrollTo(0, document.body.scrollHeight));
          await shot("results390");
        }
        if (width === 390 && section === "agents") {
          await focus("Release monitor");
          await shot("agent390");
          await inDialog("Close");
        }
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
