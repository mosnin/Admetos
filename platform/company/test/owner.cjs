// Synthetic only. Run from platform/company with Playwright on NODE_PATH.
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  { chromium } = require("playwright");
const url = "https://study.invalid",
  owner = "test-reader@example.invalid";
const headers = {
  "oai-authenticated-user-email": owner,
  "oai-authenticated-user-id": "test-id",
};
const created = "2026-12-19T12:00:00Z";
const record = {
  checked: "2026-12-23T12:00:00Z",
  name: "Fictional Member",
  verified: true,
  secondFactor: false,
  started: created,
  sessions: 5,
  consent: [{ name: "Poggle Spaces", enabled: true, updated: created }],
  signins: Array.from({ length: 14 }, (_, i) => [
    Date.parse("2026-12-23T12:00:00Z") - i * i * 2600000,
    i % 4 === 1 ? 0 : 1,
  ]),
  spaces: ["Personal", "Example"].map((name, i) => ({
    name,
    personal: !i,
    slug: "example" + i,
    created,
    role: "owner",
    members: 1,
    teams: 0,
    agents: 0,
    installed: 0,
    invitations: 0,
    keys: 0,
    objects: 0,
    links: 0,
    events: 0,
    agent_holds: 0,
    consumers: 0,
    subscriptions: 0,
    deliveries: 0,
    dead_letters: 0,
    outbox: 0,
    unsent: 0,
    setup: false,
    poggle: 0,
    poggleEvents: 0,
    calls: null,
    gateway: 0,
    checks: 0,
    decisions: 0,
    activity: i
      ? [[Date.parse(created), "organization.created", "success"]]
      : [],
    library: i ? null : { spaces: 10, pages: 24, updated: created },
  })),
};
const env = { ADMETOS_REVIEW: JSON.stringify({ owner, view: record }) };
(async () => {
  const code = fs.readFileSync(
    process.argv[2] || "owner-preview/worker/index.js",
  );
  const { default: worker } = await import(
    "data:text/javascript;base64," + code.toString("base64")
  );
  const api = "/api/account";
  const get = (path = api, h = headers, method = "GET", e = env) =>
    worker.fetch(new Request(url + path, { headers: h, method }), e);
  for (const h of [
    {},
    { "oai-authenticated-user-email": owner },
    { ...headers, "oai-authenticated-user-email": "stranger@example.invalid" },
    { ...headers, "sec-fetch-site": "cross-site" },
  ]) {
    const denied = await get(api, h);
    assert.equal(denied.status, 403);
    assert.equal(await denied.text(), "");
  }
  assert.equal((await get(api, headers, "GET", {})).status, 503);
  assert.equal((await get(api + "?workspace=1")).status, 400);
  assert.equal((await get(api, headers, "POST")).status, 405);
  assert.equal((await get(api, headers, "HEAD")).status, 405);
  assert.equal((await get("/sample/api/account")).status, 404);
  const res = await get();
  assert.deepEqual(await res.json(), record);
  assert.match(res.headers.get("cache-control"), /no-store/);
  assert(!(await (await get("/")).text()).includes("example.js"));
  console.log(
    "PASS server isolation, strict methods, no store and data projection",
  );
  const b = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
  });
  try {
    const p = await b.newPage({
      viewport: { width: 1280, height: 920 },
      reducedMotion: "reduce",
      colorScheme: "dark",
    });
    let deny = false;
    const errors = [];
    p.setDefaultTimeout(5000);
    p.on("pageerror", (error) => errors.push(error.message));
    p.on("console", (msg) => {
      if (msg.type() === "error" && !msg.text().includes("403"))
        errors.push(msg.text().slice(0, 150));
    });
    await p.route("**/*", async (r) => {
      const req = r.request(),
        u = new URL(req.url());
      if (u.origin !== url || req.method() !== "GET") {
        errors.push("external or mutating request");
        return r.abort();
      }
      const result = await get(u.pathname + u.search, deny ? {} : headers);
      return r.fulfill({
        status: result.status,
        headers: Object.fromEntries(result.headers.entries()),
        body: Buffer.from(await result.arrayBuffer()),
      });
    });
    const shot = async (name) => {
      await p.waitForTimeout(350);
      assert(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        name + " overflow",
      );
      if (process.env.CAPTURES)
        await p.screenshot({
          path: process.env.CAPTURES + "/" + name + ".png",
          fullPage: true,
        });
      console.log("PASS", name);
    };
    const click = (text) => p.getByText(text, { exact: true }).first().click();
    const close = () => p.getByLabel("Close").click();
    await p.goto(url + "/");
    await p.locator(".snapshot .plot").waitFor();
    await shot("account1280");
    await require("./ledger.cjs")(p, "activity");
    await click("Workspace events");
    await p.locator("dialog").getByText("Event delivery").click();
    await p.getByText("Dead letters").waitFor();
    await p.getByLabel("Activity scope").selectOption("Objects and links");
    await p.getByText("Relationships").waitFor();
    await click("Home");
    await p.locator(".plot").press("End");
    assert(
      await p
        .locator(".total")
        .innerText()
        .then((s) => s.includes("Dec 23")),
    );
    await p.locator(".plot").press("Escape");
    await p
      .getByLabel("Account activity", { exact: true })
      .selectOption({ label: "Failed attempts" });
    await p.locator(".results tbody tr").first().click();
    await close();
    await click("Poggle Spaces");
    await p.getByText("Poggle library snapshot").waitFor();
    await p.locator("dialog").getByText("Not installed").waitFor();
    await p.locator("dialog").getByText("Authorized").waitFor();
    await shot("account-poggle");
    await close();
    await click("View all");
    await p.getByLabel("Activity result").selectOption("Failed");
    assert.equal(await p.locator("tbody tr").count(), 4);
    await p.getByLabel("Activity result").selectOption("");
    await click("Show more");
    assert.equal(await p.locator("tbody tr").count(), 16);
    await p.getByLabel("Activity scope").selectOption({ label: "Workspace" });
    await p.getByText("Execution traces").waitFor();
    await click("Home");
    await p.locator(".workspace").click();
    await p.locator("dialog").getByText("Example", { exact: true }).click();
    await p.locator("h1").getByText("Example").waitFor();
    assert.equal(await p.locator(".plot").count(), 0);
    assert.equal(await p.locator("tbody tr").count(), 1);
    await shot("account-org");
    for (const name of [
      "Agents",
      "Telemetry",
      "Evaluations",
      "Integrations",
      "Usage & billing",
      "Access",
    ]) {
      await p.locator("nav").getByText(name, { exact: true }).click();
      await p.locator("h1").getByText(name, { exact: true }).waitFor();
      await shot("account-" + name.split(" ")[0]);
    }
    await p.goto(url + "/");
    await p.locator(".snapshot .plot").waitFor();
    for (const width of [320, 390, 768]) {
      await p.setViewportSize({ width, height: 844 });
      await shot("account" + width);
    }
    await p.setViewportSize({ width: 390, height: 844 });
    await click("Snapshot");
    await click("Explore sample data");
    await p.locator("header .preview").getByText("Sample data").waitFor();
    await shot("sample390");
    await click("Sample data");
    await click("Return to account");
    await p.getByText("Personal cloud").waitFor();
    await click("More");
    await p.locator("dialog").getByText("Integrations").click();
    await shot("account-Apps");
    deny = true;
    await p.reload();
    await p.getByText("Account snapshot unavailable").waitFor();
    assert.equal(await p.locator(".snapshot").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS return to account, failure state, no external requests");
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(
    e.message.slice(0, 400),
    String(e.stack)
      .split("\n")
      .filter((x) => x.includes("owner.cjs"))
      .join("")
      .slice(0, 150),
  );
  process.exitCode = 1;
});
