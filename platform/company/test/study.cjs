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
    await text("Review request");
    for (const width of [320, 375, 390, 430, 768, 1024, 1280]) {
      await p.setViewportSize({ width, height: width >= 768 ? 960 : 844 });
      await shot("cloud" + width);
    }
    const verify = require("./ledger.cjs");
    await verify(p, "results");
    await click(/Migration links failed/);
    await dialog.getByText(/omits the link/).waitFor();
    await shot("check");
    await inDialog("View trace");
    await dialog.getByText("Completed", { exact: true }).waitFor();
    await shot("trace");
    await inDialog("View agent");
    await dialog.getByText("Access & limits").waitFor();
    await inDialog("Close");
    await click("Evaluations");
    await shot("evaluations");
    await verify(p, "grades");
    await p.setViewportSize({ width: 390, height: 844 });
    await p.getByRole("columnheader", { name: "Pass rate" }).waitFor();
    await p.setViewportSize({ width: 1280, height: 960 });
    await p.getByLabel("Evaluations view").selectOption("Recent checks");
    await p.getByLabel("Check result").selectOption("Failed");
    await p
      .locator("table[aria-label='Check history'] tbody tr")
      .first()
      .click();
    await inDialog("Close");
    await click("Access");
    await shot("access");
    await verify(p, "approvals", [320, 390, 1280]);
    await p.getByLabel("Access view").selectOption("Tool access");
    await verify(p, "tools", [390, 1280]);
    await click("Agents");
    await shot("list");
    await verify(p, "hosted");
    await p.getByLabel("Agents view").selectOption("Across apps");
    await verify(p, "registry", [390, 1280]);
    await focus("Release monitor");
    await inDialog("View evaluation");
    await dialog.getByText("Graded outcomes").waitFor();
    await shot("fitness");
    await inDialog("Close");
    await p.getByLabel("Agents view").selectOption("Registered identities");
    await verify(p, "identities", [320, 390]);
    await p.getByLabel("Agents view").selectOption("Hosted agents");
    assert.equal(await p.getByText("Triggers").count(), 0);
    await focus("Research digest");
    await shot("agent");
    await inDialog("After Paper scout");
    await dialog.getByText("Triggers Research digest on completion").waitFor();
    await inDialog("Back");
    await inDialog("Close");
    await click("Home");
    await click(/Review request/);
    await shot("decision");
    await inDialog("Approve once");
    await text("Posted the digest to #research");
    await shot("confirmed");
    await inDialog("Close");
    await click("Agents");
    await focus("Paper scout");
    await inDialog("Run now");
    await inDialog("Run test");
    await text("Test run recorded.");
    await inDialog("Close");
    await click("Home");
    await click(/Review request/);
    await inDialog("Decline");
    await text("Declined");
    await inDialog("Close");
    await click("Compare");
    await shot("compare03");
    await click("Compare");
    await p.getByRole("slider").focus();
    await p.keyboard.press("ArrowLeft");
    await shot("day03");
    await p.keyboard.press("Escape");
    await click("Telemetry");
    await verify(p, "traces");
    await p.getByLabel("Telemetry view").selectOption("Workspace events");
    await verify(p, "events", [320, 390]);
    await p.getByLabel("Telemetry view").selectOption("Audit history");
    await verify(p, "audit", [390, 1280]);
    await p.locator("tbody tr").first().click();
    await inDialog("Close");
    await p.getByLabel("Telemetry view").selectOption("Execution traces");
    await p.getByLabel("Execution status").selectOption("failed");
    await shot("failed");
    assert((await p.locator("tbody tr").count()) > 0);
    await p.locator("tbody tr").first().click();
    await text("GitHub timed out");
    await shot("trace03");
    await inDialog("Close");
    await click("Integrations");
    await text("Gmail");
    await shot("logos");
    await p.getByLabel("Integrations view").selectOption("Workspace apps");
    await verify(p, "grants", [390, 1280]);
    await focus("Pipes");
    await dialog.getByText("events:read").waitFor();
    await inDialog("Close");
    await p.getByLabel("Integrations view").selectOption("Connections");
    await text("Gmail");
    assert.equal(await p.locator("img.mark").count(), 21);
    assert(
      await p
        .locator("img.mark")
        .evaluateAll((all) =>
          all.every((i) => i.complete && i.naturalWidth > 0),
        ),
    );
    await click(/GitHub.*Triggers/);
    await click("Test event");
    await text("Test run recorded.");
    await shot("event03");
    await click("All integrations");
    await click("Connect Gmail");
    await click(/Gmail.*Triggers/);
    await p.getByLabel("Event", { exact: true }).selectOption("new_email");
    await click("Enable trigger");
    await text("Turn off");
    await click("Add agent");
    await dialog.getByLabel("Name", { exact: true }).fill("Mail reader");
    await dialog.getByLabel("Instructions").fill("Summarize incoming mail.");
    await inDialog("Save draft");
    await inDialog("Activate");
    await inDialog("Close");
    await click("Test event");
    await text("Test run recorded.");
    await click("Usage & billing");
    await shot("wallet03");
    await p.setViewportSize({ width: 390, height: 844 });
    await click("Agents");
    await focus("Mail reader");
    await dialog.getByText("Recent runs").waitFor();
    assert.equal(await dialog.locator(".entry").count(), 1);
    await inDialog("Close");
    await click("Account");
    await inDialog("Workspace Personal");
    await p.getByRole("link", { name: "Sandbox" }).click();
    await click("Agents");
    await text("Create your first agent");
    await shot("blank03");
    assert.equal(await p.getByText("Mail reader").count(), 0);
    await click("New agent");
    await dialog.getByLabel("Name", { exact: true }).fill("My watcher");
    await dialog.getByLabel("Instructions").fill("Check for new files");
    await dialog
      .getByRole("combobox", { name: "Start", exact: true })
      .selectOption("daily");
    await dialog.getByLabel("Time in UTC").fill("07:30");
    await shot("new03");
    await inDialog("Save draft");
    await dialog.getByText("Daily at 07:30 UTC").waitFor();
    await inDialog("Activate");
    await inDialog("Pause");
    await p.reload();
    await focus("My watcher");
    await inDialog("Resume");
    await inDialog("Run now");
    await inDialog("Run test");
    await text("Test run recorded.");
    await inDialog("Edit agent");
    await dialog.getByLabel("Daily limit ($)").fill("0.034");
    await inDialog("Save changes");
    await dialog.getByText("Limit reached").waitFor();
    await inDialog("Run now");
    await inDialog("Run test");
    await dialog.getByRole("alert").waitFor();
    await shot("limit03");
    await inDialog("Back");
    await inDialog("Stop");
    await inDialog("Stop permanently");
    await dialog.getByText("Stopped").waitFor();
    await inDialog("Close");
    await click("Account");
    await inDialog("Workspace Sandbox");
    await p.getByRole("link", { name: "Personal" }).click();
    await click("Agents");
    await text("Mail reader");
    await click("More");
    await inDialog("Integrations");
    await shot("apps390");
    await click("Preview");
    await p.getByRole("link", { name: "Replay sign-in" }).click();
    await shot("entry03");
    await click("Enter preview");
    await click("Agents");
    await text("Mail reader");
    assert.deepEqual(errors, []);
    console.log("PASS only local assets, no external actions");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
