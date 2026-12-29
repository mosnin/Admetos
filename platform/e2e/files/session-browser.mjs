import assert from "node:assert/strict";
import { createServer } from "node:https";
import { createHash, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { publicAccountAsset } from "./session-runtime.mjs";

// Map the registered test origins to this ephemeral TLS socket only in
// one clean browser. The interactive version always uses .test hostnames.
export async function localBrowser(state, editor, { headed = false } = {}) {
  if (headed && !state.review) throw Error("Only the isolated local review can open a test browser window");
  const { WEB, ISSUER, STORE } = state.sites;
  const hosts = [WEB, ISSUER, STORE].map((origin) => new URL(origin).hostname);
  if (editor) hosts.push("notebook.example.test");
  const chrome = [process.env.CHROMIUM_PATH, chromium.executablePath(), "/usr/bin/chromium", "/usr/bin/google-chrome"].find(
    (p) => p && existsSync(p),
  );
  if (!chrome) throw Error("Set CHROMIUM_PATH or install Playwright Chromium");
  const pem = execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=" + hosts[0],
      "-addext",
      "subjectAltName=" + hosts.map((h) => "DNS:" + h).join(","),
      "-keyout",
      "-",
      "-out",
      "-",
    ],
    { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] },
  );
  const cert = pem.slice(pem.indexOf("-----BEGIN CERTIFICATE")),
    key = pem.slice(0, pem.indexOf("-----BEGIN CERTIFICATE"));
  const trust = createHash("sha256")
    .update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
  const errors = [];
  const server = createServer({ key, cert }, async (req, res) => {
    const host = req.headers.host;
    if (!hosts.includes(host) || !req.url?.startsWith("/") || req.url.startsWith("//") || req.url.includes("\\")) {
      res.writeHead(404).end();
      return;
    }
    let size = 0;
    try {
      const chunks = [];
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 10 * 1024 ** 2) throw Error("Local test request too large");
        chunks.push(chunk);
      }
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers))
        if (v && !["connection", "transfer-encoding", "accept-encoding", "content-length"].includes(k))
          headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      headers.set("cf-connecting-ip", "198.51.100.77");
      headers.set("accept-encoding", "identity");
      if (req.method === "POST" && host === new URL(ISSUER).hostname && req.url.startsWith("/login")) {
        if (headers.get("origin") !== ISSUER || ![null, ISSUER + "/"].includes(headers.get("referer")))
          errors.push("Unexpected sign-in origin or referring URL");
      }
      const response =
        editor && host === "notebook.example.test"
          ? await editor({ path: req.url, method: req.method, headers, body: Buffer.concat(chunks) })
          : host === new URL(ISSUER).hostname && req.method === "GET" && /^\/(?:assets\/|brand-mark-96.png|favicon.ico)/.test(req.url)
            ? await publicAccountAsset(req.url)
            : await deliver(state.runtime, state.relayKey, "https://" + host + req.url, req.method, headers, chunks);
      for (const [k, v] of response.headers)
        if (!["set-cookie", "content-encoding", "transfer-encoding", "content-length", "connection"].includes(k)) res.setHeader(k, v);
      if (response.cookies.length) res.setHeader("set-cookie", response.cookies);
      const body = Buffer.from(response.body);
      if (req.method !== "HEAD" && response.status !== 204) res.setHeader("content-length", body.length);
      res.writeHead(response.status).end(body);
    } catch (e) {
      // Never put credentials, request paths or redirect parameters in logs.
      errors.push(e.name);
      res.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  const closeServer = () => {
    server.closeAllConnections();
    server.close();
  };
  const browser = await chromium
    .launch({
      executablePath: chrome,
      headless: !headed,
      ...(state.review ? { handleSIGINT: false, handleSIGTERM: false } : {}),
      args: [
        "--disable-background-networking",
        "--no-proxy-server",
        "--ignore-certificate-errors-spki-list=" + trust,
        "--host-resolver-rules=" +
          hosts
            .map((h) => `MAP ${h}:443 127.0.0.1:${port}`)
            .concat("MAP * ~NOTFOUND")
            .join(","),
      ],
    })
    .catch((e) => {
      closeServer();
      throw e;
    });
  return {
    browser,
    errors,
    headed,
    async close() {
      try {
        await browser.close();
      } finally {
        closeServer();
      }
    },
  };
}

export async function signIn(local, state, person, where = state.people.studio, pass) {
  const { WEB } = state.sites;
  const page = await local.browser.newPage({
    ...(local.headed ? { viewport: null } : { viewport: { width: 1440, height: 965 }, reducedMotion: "reduce" }),
    ...(state.review ? { serviceWorkers: "block" } : {}),
  });
  if (state.review) {
    const allowed = new Set(Object.values(state.sites));
    await page.context().route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (allowed.has(url.origin) && url.protocol === "https:") return route.continue();
      return route.abort("blockedbyclient");
    });
    await page.context().routeWebSocket("**/*", (ws) => ws.close());
  }
  page.setDefaultTimeout(30000);
  page.on("console", (m) => {
    if (m.type() === "error" && /violates.*content security policy/i.test(m.text())) local.errors.push("Web CSP violation");
  });
  page.on("pageerror", (e) => local.errors.push(e.name));
  if (!state.review && process.env.FILES_TEST_DEBUG) {
    page.on("response", (r) => {
      const url = new URL(r.url());
      if (r.request().isNavigationRequest() || r.status() >= 400)
        console.log("response", url.hostname, url.pathname.split("/").slice(0, 3).join("/"), r.status());
    });
  }
  await page.goto(WEB + "/auth/login?return_to=%2Ffiles&org=" + encodeURIComponent(where.slug));
  await page.getByLabel("Email", { exact: true }).fill(person.email);
  await page.locator("form[action='/login'] button").click();
  const field = page.locator("form[action='/login/code'] #code");
  await field.waitFor();
  if (pass) {
    await page.getByRole("link", { name: "Use a password instead" }).click();
    await page.getByLabel("Password", { exact: true }).fill(pass);
    await page.locator("form[action='/login/password'] button").click();
  } else {
    const code = state.codes.get(person.email);
    assert(code, "Missing local sign-in code");
    state.codes.delete(person.email);
    await field.fill(code);
    await page.locator("form[action='/login/code'] button").click();
  }
  await page.waitForURL((u) => u.origin === WEB || u.pathname === "/select-org");
  if (new URL(page.url()).pathname === "/select-org")
    await page.locator(`form:has(input[name=organizationId][value="${where.id}"]) button`).click();
  await page.waitForURL(WEB + "/files");
  await page.getByRole("button", { name: "New", exact: true }).waitFor();
  if (state.review) {
    // After bootstrap, interactive reviewers never have to enter credentials.
    await page
      .context()
      .route(state.sites.ISSUER + "/{login,signup,register,sign-in,sign-up}**", (route) =>
        route.fulfill({
          status: 401,
          contentType: "text/plain; charset=utf-8",
          body: "This local session ended. Close the test windows and restart files:local.",
        }),
      );
  }
  return page;
}

async function deliver(runtime, relayKey, url, method, headers, chunks) {
  headers.set("x-local-socket", relayKey);
  headers.set("x-local-mode", headers.get("sec-fetch-mode") ?? "");
  const res = await runtime.dispatchFetch(url, {
    method,
    headers,
    redirect: "manual",
    ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
  });
  return { body: await res.arrayBuffer(), headers: [...res.headers], cookies: res.headers.getSetCookie(), status: res.status };
}
