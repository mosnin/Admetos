// Local release integration. Uses three built modules, disposable D1 and
// SQLite objects. All navigation stays in Playwright and workerd.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes, randomUUID } = require("node:crypto");
const { chromium } = require("playwright");
const origin = "https://poggle.admetos.si";
const root = process.env.POGGLE_RUNTIME;
const access = path.resolve(__dirname, "../../poggle-access");
const local = (file) => fs.readFileSync(file, "utf8");
const site = path.resolve(root, "generated/site");
const asset = async (request) => {
  const p = new URL(request.url).pathname;
  const file = path.resolve(site, "." + p);
  if (!file.startsWith(site + "/") || !fs.existsSync(file) || !fs.statSync(file).isFile())
    return new Response(null, { status: 404 });
  const mime = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".png": "image/png",
    ".woff2": "font/woff2",
    ".mp3": "audio/mpeg",
    ".svg": "image/svg+xml",
    ".json": "application/json",
  }[path.extname(file)];
  return new Response(fs.readFileSync(file), { headers: { "content-type": mime ?? "application/octet-stream" } });
};
function stack(options) {
  const config = {
    modules: true,
    compatibilityDate: options.compatibilityDate,
    compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
    outboundService: () => new Response(null, { status: 503 }),
  };
  return {
    host: "127.0.0.1",
    cf: false,
    workers: [
      {
        ...options,
        name: "accounts",
        routes: ["https://admetos.si/*"],
        d1Databases: { DB: "directory", POGGLE_CONTEXT: "context" },
        serviceBindings: { ...options.serviceBindings, POGGLE_METERS: { name: "access", entrypoint: "PoggleMeters" } },
      },
      {
        ...config,
        name: "access",
        script: local(path.join(access, "dist/index.js")),
        d1Databases: { DIRECTORY: "directory", CONTROL: "control", METRICS: "metrics" },
        durableObjects: { BROWSERS: { className: "BrowserSession", useSQLite: true } },
        serviceBindings: {
          ACCOUNTS: { name: "accounts" },
          POGGLE_RECEIPTS: { name: "poggle", entrypoint: "PoggleReceipts" },
        },
      },
      {
        ...config,
        name: "poggle",
        routes: [origin + "/*"],
        script: local(path.join(root, "dist/index.js")),
        bindings: { PROOF_WRAPPER: randomBytes(32).toString("base64"), RELEASE: { id: randomUUID() } },
        serviceBindings: { ACCESS: { name: "access", entrypoint: "PoggleAccess" }, ASSETS: asset },
        durableObjects: { WORKSPACES: { className: "Workspace", useSQLite: true } },
      },
    ],
  };
}
async function verify({ mf, issuer, jar, personal, db }) {
  for (const [binding, files] of [
    ["METRICS", ["telemetry/0001_poggle_windows.sql", "telemetry/0002_poggle_receipts.sql"]],
    ["CONTROL", ["migrations/0001_access.sql", "migrations/0002_grant_reads.sql"]],
  ]) {
    const store = await mf.getD1Database(binding, "access");
    for (const file of files) {
      for (const statement of local(path.join(access, file))
        .replace(/--[^\n]*/g, "")
        .split(/;\s*(?=CREATE |$)/)) {
        if (statement.trim()) await store.prepare(statement.trim()).run();
      }
    }
  }
  const slug = "pilot-workspace";
  const workspace = (await db.prepare("SELECT id FROM organization WHERE slug=?").bind(slug).first()).id;
  const dashboard = issuer + "/dashboard/products/poggle?org=" + slug + "&view=health&minutes=360";
  const errors = [],
    visited = [];
  let start = false,
    callback = false;
  // Playwright route handlers do not intercept the rest of an HTTP
  // redirect chain. Resolve just the two test hosts to a loopback listener.
  // The browser has no general name resolution or proxy.
  const pre = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "poggle-stack-"));
  let server;
  try {
    const key = path.join(pre, "key.pem"),
      cert = path.join(pre, "cert.pem");
    require("node:child_process").execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-subj",
        "/CN=localhost",
        "-days",
        "1",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" },
    );
    server = require("node:https").createServer({ key: local(key), cert: local(cert) }, async (req, res) => {
      try {
        if (![new URL(origin).host, new URL(issuer).host].includes(req.headers.host)) throw Error("unexpected host");
        const url = new URL("https://" + req.headers.host + req.url);
        if (![issuer, origin].includes(url.origin)) throw Error("unexpected origin");
        if (req.headers["sec-fetch-dest"] === "document") visited.push(url.pathname);
        if (url.pathname === "/oauth2/authorize")
          start =
            url.searchParams.get("code_challenge_method") === "S256" && url.searchParams.get("org_hint") === workspace;
        if (url.pathname === "/auth/callback") callback = !!url.searchParams.get("code");
        const headers = { ...req.headers };
        // The signup harness restores navigate mode after dispatchFetch.
        if (req.headers["sec-fetch-dest"] === "document" && url.origin === issuer) headers.accept = "text/html";
        for (const name of ["host", "connection", "accept-encoding", "content-length"]) delete headers[name];
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const opt = {
          method: req.method,
          headers,
          redirect: "manual",
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        };
        const response = await mf.dispatchFetch(url.href, opt);
        const out = Object.fromEntries(response.headers);
        delete out["content-encoding"];
        delete out["content-length"];
        delete out["transfer-encoding"];
        const cookies = response.headers.getSetCookie();
        if (cookies.length) out["set-cookie"] = cookies;
        // Chromium may request a default favicon from the issuer. That public asset belongs to the apex router outside the pilot.
        if (
          response.status >= 400 &&
          !(url.origin === issuer && url.pathname === "/favicon.ico" && response.status === 404)
        )
          errors.push([response.status, url.pathname]);
        const body = Buffer.from(await response.arrayBuffer());
        res.writeHead(response.status, out);
        res.end(body);
      } catch {
        errors.push(["local request failed"]);
        res.writeHead(502);
        res.end();
      }
    });
  } finally {
    fs.rmSync(pre, { recursive: true, force: true });
  }
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = "127.0.0.1:" + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH,
      args: [
        "--disable-background-networking",
        "--host-resolver-rules=MAP admetos.si " + address + ", MAP poggle.admetos.si " + address + ", MAP * ~NOTFOUND",
        "--no-proxy-server",
      ],
    });
    const context = await browser.newContext({
      viewport: { width: 1280, height: 880 },
      reducedMotion: "reduce",
      serviceWorkers: "block",
      ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    context.on("page", (child) => child.on("pageerror", () => errors.push(["browser error"])));
    page.on("pageerror", () => errors.push(["browser error"]));
    await context.addCookies(
      [...jar].filter(([, v]) => v).map(([name, value]) => ({ url: issuer, name, value, httpOnly: true, secure: true })),
    );
    await context.routeWebSocket("**/*", (socket) => {
      // Propagation is checked in the two-screen test. No connection
      // leaves the disposable browser.
      socket.onMessage((value) => {
        if (value === "ping") socket.send("pong");
      });
    });
    try {
      await page.goto(dashboard);
      await page.getByText("No receipts in this period", { exact: true }).waitFor();
      await page.getByRole("link", { name: "Open Monitoring", exact: true }).click();
      await page.getByRole("button", { name: "Allow", exact: true }).first().click();
      await page.getByRole("heading", { name: "Monitoring", exact: true }).first().waitFor();
      assert(start && callback);
      const destination = new URL(page.url());
      assert.equal(destination.origin, origin);
      assert.equal(destination.pathname, "/app/monitor");
      assert.equal(destination.searchParams.get("minutes"), "360");
      const back = await page.getByRole("link", { name: "Admetos health" }).getAttribute("href");
      assert.equal(back, dashboard);
      const planned = await page.evaluate(async (org) => {
        const post = async (op, input) => {
          const res = await fetch("/api/v1/command", {
            method: "POST",
            headers: { "content-type": "application/json", "x-poggle-client": "workspace", "x-poggle-workspace": org },
            body: JSON.stringify({ op, key: crypto.randomUUID(), input }),
          });
          if (!res.ok) throw Error("Local command failed");
          return (await res.json()).data;
        };
        const project = await post("project.create", { name: "Local handoff", goal: "Confirm a closed receipt." });
        await post("work.plan", {
          project: project.id,
          tasks: [{ title: "Verify local evidence", acceptance: "Check receipts", skill: "receipt-check" }],
        });
        return true;
      }, workspace);
      assert(planned);
      const opened = context.waitForEvent("page");
      await page.getByRole("link", { name: "Admetos health" }).click();
      const report = await opened;
      report.setDefaultTimeout(20000);
      await report.waitForURL(dashboard, {waitUntil:"domcontentloaded"});
      await report.getByRole("heading",{name:"Poggle health",exact:true}).waitFor();
      assert.equal(report.url(), dashboard);
      await page.close();
      const recorded = async () => {
        const row = report.locator(".ui-row").filter({ has: report.getByText("Planned", { exact: true }) });
        return (
          Boolean(await report.getByText("Receipts matched", { exact: true }).count()) &&
          (await row.locator(".ui-row-val").allInnerTexts()).join("") === "1"
        );
      };
      const limit = Date.now() + 95000;
      while (!(await recorded())) {
        if (Date.now() >= limit) throw Error("No matching closed minute");
        await report.waitForTimeout(2500);
        await report.getByRole("link", { name: "Refresh", exact: true }).click();
      }
      await report.getByText("Checks passed", { exact: true }).waitFor();
      const text = await report.locator("main").innerText();
      assert(
        !text.includes("Local handoff") &&
          !text.includes("Confirm a closed receipt.") &&
          !text.includes("Verify local evidence"),
      );
      assert.equal(await report.locator("script").count(), 0);
      if (process.env.HOME_CAPTURE) await report.screenshot({ path: process.env.HOME_CAPTURE + "-stack.png" });
      await report.locator("#space").selectOption(personal.slug);
      await report.getByRole("button", { name: "Switch", exact: true }).click();
      await report.getByText("No receipts in this period", { exact: true }).waitFor();
      assert.equal(await report.getByText("Checks passed", { exact: true }).count(), 0);
      assert.equal(errors.length, 0);
      console.log(
        "PASS browser from Accounts to Poggle through S256, local task, matching planned count and workspace switch in three compiled Workers",
      );
    } catch (failure) {
      const line = failure?.stack?.match(/verify-poggle-stack\.cjs:(\d+):/)?.[1]??"unknown";
      throw Error(
        "Poggle stack check at line "+line+" ("+failure?.name+"). Poggle stack rehearsal stopped at " + visited.slice(-5).join(", ") + " with " + errors.length + " request errors",
      );
    }
  } finally {
    await browser?.close();
    server.closeAllConnections();
    server.close();
  }
}
module.exports = { stack, verify };
