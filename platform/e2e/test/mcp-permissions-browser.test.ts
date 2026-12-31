import { decodeJwt } from "jose";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { MCP_ACCESS_KEY_GRANT, MCP_CLIENT_SCOPES, MCP_ORIGIN } from "@admetos/contracts";
import { pkcePair } from "@admetos/sdk";
import { verifyMcpOAuthTicketReceipt, verifyMcpReceipt } from "@admetos/conformance";
import { type Browser, ISSUER, follow, manifest, org, register, setup, tokenRequest } from "@admetos/accounts/test/helpers.js";
import { callback, world } from "@admetos/accounts/test/mcp-consent-fixture.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { saveBoundary } from "@admetos/accounts/src/mcp-boundaries.js";
import { launch, type PW } from "../../packages/benchmark/src/browser/playwright.js";
import candor from "../../apps/candor/admetos-app.json";
import research from "../../apps/research/admetos-app.json";
import drive from "../../apps/drive/admetos.app.json";
import cards from "../../apps/cards/admetos.app.json";

// Use the benchmark runner's optional browser. Intercept *all* traffic and
// serve only the synthetic Accounts session and the public fallback CSS.
// No server socket, live identity, licensed skin or third-party site.
async function routeAccounts(engine: PW, browser: Browser) {
  const context = await engine.newContext({ javaScriptEnabled: false, serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
  let callback = "";
  const external: string[] = [];
  const origins: string[] = [];
  const assetReferrers: string[] = [];
  await context.route("**/*", async (route: PW) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== ISSUER) {
      external.push(url.origin);
      return route.abort();
    }
    if (url.pathname === "/brand-mark-96.png") {
      return route.fulfill({ path: decodeURIComponent(new URL("../../apps/accounts/public/brand-mark-96.png", import.meta.url).pathname) });
    }
    if (url.pathname.startsWith("/assets/") && (await req.allHeaders()).referer) assetReferrers.push(url.pathname);
    if (["/assets/base.css", "/assets/console.css"].includes(url.pathname)) {
      const css = readFileSync(new URL("../../apps/accounts/public" + url.pathname, import.meta.url), "utf8");
      return route.fulfill({ contentType: "text/css", body: css });
    }
    if (!["/mcp-inputs", "/mcp-safety", "/mcp-permissions/connections", "/mcp-permissions/disconnect", "/mcp-permissions", "/mcp-permissions/current", "/mcp-permissions/receipt", "/orgs/acme/audit", "/mcp-clients", "/mcp-keys", "/mcp-keys/reads", "/consent", "/consent/reads"].includes(url.pathname)) return route.fulfill({ status: 404 });
    const source = await req.allHeaders();
    if (req.method() === "POST") origins.push(source.origin);
    const response = await browser.fetch(url.toString(), {
      method: req.method(), headers: source, body: req.postData() ?? undefined,
    });
    // Consume the redirect here. No network listener receives a test code.
    if (["/consent", "/consent/reads"].includes(url.pathname) && req.method() === "POST" && response.status === 303) {
      callback = response.headers.get("location") ?? "";
      return route.fulfill({ status: 200, contentType: "text/plain", body: "Authorized" });
    }
    const headers = Object.fromEntries(response.headers);
    delete headers["set-cookie"];
    return route.fulfill({ status: response.status, headers, body: await response.text() });
  });
  return { context, redirectTo: () => callback, external, origins, assetReferrers };
}

const fits = async (tab: PW) => {
  expect(await tab.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
};
const submit = async (tab: PW, action: string | RegExp, status: number) => {
  const [response] = await Promise.all([
    tab.waitForNavigation(), tab.getByRole("button", { name: action, exact: true }).click(),
  ]);
  expect(response?.status(), String(action)).toBe(status);
  await fits(tab);
};

it.skipIf(process.env.MCP_BROWSER_TEST !== "1")("reviews first OAuth reads with scripts disabled at both widths", { timeout: 60_000 }, async () => {
  const w = await world(true);
  const request = await w.open("openid offline_access context:read context:write events:read");
  const engine = await launch();
  if (!engine) throw new Error("The OAuth test requires Playwright and Chromium.");
  try {
    const { context, redirectTo, external, origins, assetReferrers } = await routeAccounts(engine, w.browser);
    const tab = await context.newPage();
    tab.setDefaultTimeout(6500);
    expect((await tab.goto(request.url)).status()).toBe(200);
    await fits(tab);
    await tab.setViewportSize({ width: 375, height: 812 });
    await fits(tab);
    // A tick in the scope-only form must never migrate into the read path.
    await tab.locator('input[value="context:write"]').check();
    await submit(tab, "Choose specific reads", 200);
    expect(tab.url()).toBe(ISSUER + "/consent/reads");
    expect(await tab.locator("input:checked").count()).toBe(0);
    expect(await tab.locator("#maximum").inputValue()).toBe("60");
    expect(await tab.locator('input[name="choice"]').count()).toBe(2);
    await tab.locator("summary").filter({ hasText: "available" }).click();
    await tab.locator('input[value="agenda_read_note context:read"]').check();
    await tab.locator("#maximum").selectOption("15");
    await fits(tab);
    await submit(tab, "Preview read access", 200);
    const list = "admetos.read-list/v1 person\nagenda_read_note context:read\n";
    const check = async () => {
      expect(await tab.locator("#approved-list").inputValue()).toBe(list);
      expect(await tab.locator("body").innerText()).not.toMatch(/context:write|offline_access|events:read|private_note/);
      expect(await tab.locator('input[name="confirm"]:checked').count()).toBe(0);
      expect(await tab.locator('input[name="confirm"]').getAttribute("required")).not.toBeNull();
      expect(w.stored()).toEqual([]);
      await fits(tab);
    };
    await check();
    await tab.setViewportSize({ width: 1280, height: 900 });
    await fits(tab);
    await submit(tab, "Start over", 200);
    expect(await tab.locator("input:checked").count()).toBe(0);
    await tab.locator("summary").filter({ hasText: "Use a read list" }).click();
    await tab.locator("#read-list").fill(list);
    await submit(tab, "Preview read access", 200);
    await check();
    await tab.locator('input[name="confirm"]').check();
    await submit(tab, "Connect with these reads", 200);
    const next = new URL(redirectTo());
    expect(next.origin + next.pathname).toBe(callback);
    expect(next.searchParams.get("state")).toBe("review");
    const grant = await w.token({ grant_type: "authorization_code", code: next.searchParams.get("code")!,
      code_verifier: request.verifier, redirect_uri: callback });
    expect(grant.status).toBe(200);
    expect(grant.refresh).toBeUndefined();
    expect(decodeJwt(grant.access!).scope).toBe("openid context:read");
    expect(await w.tools(grant.access!)).toEqual(["read_note"]);
    expect(await saveBoundary(w.env.auth.security.db, w.acme.id, w.acme.owner.id,
      { kind: "client", userId: w.acme.owner.id, clientId: w.client_id }, 1, { version: 1, mode: "inherit" })).toBe(true);
    for (const release of [false, true]) {
      const page = await w.open("openid context:read");
      await tab.setViewportSize({ width: release ? 375 : 1280, height: 812 });
      expect((await tab.goto(page.url)).status()).toBe(200);
      await fits(tab);
      const choice = tab.getByRole("checkbox", { name: /Remove the first read limit for new sign-ins/ });
      expect(await choice.isChecked()).toBe(false);
      expect(await tab.locator('input[name="permission"]:checked').count()).toBe(1);
      if (release) await choice.check();
      await submit(tab, "Allow selected", 200);
      const fresh = await w.token({ grant_type: "authorization_code", code: new URL(redirectTo()).searchParams.get("code")!,
        code_verifier: page.verifier, redirect_uri: callback });
      expect(fresh.status).toBe(200);
      expect(await w.tools(fresh.access!)).toEqual(release ? ["private_note", "read_note"] : ["read_note"]);
      expect(await w.tools(grant.access!)).toEqual(["read_note"]);
    }
    expect(external).toEqual([]);
    expect(origins).toEqual(Array(7).fill(ISSUER));
    expect(assetReferrers).toEqual([]);
  } finally { await engine.close(); }
});

const ticketGroupNotice = "All tickets must be issued in one request";
it.skipIf(process.env.MCP_BROWSER_TEST !== "1").each([false, true])(
  "connects one-time OAuth reads and downloads the task with scripts disabled, issueTogether=%s", { timeout: 60_000 }, async together => {
  const w = await world(true, true);
  const request = await w.open("openid offline_access context:read context:write events:read");
  const engine = await launch();
  if (!engine) throw new Error("The task review requires Playwright and Chromium.");
  try {
    const { context, redirectTo, external, origins, assetReferrers } = await routeAccounts(engine, w.browser);
    const tab = await context.newPage();
    tab.setDefaultTimeout(6500);
    await tab.setViewportSize({ width: 360, height: 780 });
    expect((await tab.goto(request.url)).status()).toBe(200);
    await fits(tab);
    await tab.locator('input[value="context:write"]').check();
    await submit(tab, "Choose one-time reads", 200);
    expect(await tab.locator("input:checked").count()).toBe(0);
    const inputs = { agenda_ticketed_1: { key: "fixture-private-value" }, agenda_read_note: {} };
    const readInputs = JSON.stringify(inputs);
    const list = "admetos.read-list/v1 person\nagenda_read_note context:read\nagenda_ticketed_1 context:read\n";
    await tab.locator("summary").filter({ hasText: "available" }).click();
    for (const name of Object.keys(inputs)) await tab.locator(`input[value="${name} context:read"]`).check();
    const required = tab.getByRole("checkbox", { name: /Require all tickets in one request/ });
    expect(await required.isChecked()).toBe(false);
    if (together) await required.check();
    await tab.locator("#maximum").selectOption("15");
    await tab.locator('input[name="stay"]').check();
    await tab.locator("#read-inputs").fill(readInputs);
    await submit(tab, "Preview read access", 200);
    expect(await tab.locator("#approved-list").inputValue()).toBe(list);
    expect(JSON.parse(await tab.locator("#approved-inputs").inputValue())).toEqual(inputs);
    expect(await tab.locator('form[aria-label="Confirm read access"]').innerHTML()).not.toContain("fixture-private-value");
    expect(await tab.locator('input[name="confirm"]:checked').count()).toBe(0);
    expect(await tab.locator("body").innerText()).toContain("One ticket per selected tool");
    expect((await tab.locator("body").innerText()).includes(ticketGroupNotice)).toBe(together);
    expect(await tab.locator("body").innerText()).not.toMatch(/context:write|events:read|private_note/);
    expect(w.stored()).toEqual([]);
    await tab.setViewportSize({ width: 1280, height: 900 });
    await fits(tab);
    await tab.locator('input[name="confirm"]').check();
    await submit(tab, "Connect with these reads", 200);
    const callbackUrl = new URL(redirectTo());
    expect(callbackUrl.origin + callbackUrl.pathname).toBe(callback);
    const first = await w.token({ grant_type: "authorization_code", code: callbackUrl.searchParams.get("code")!,
      code_verifier: request.verifier, redirect_uri: callback });
    expect(first.status).toBe(200);
    const fresh = await w.refresh(first.refresh!);
    expect(fresh.status).toBe(200);
    expect(await w.tools(fresh.access!)).toEqual(["read_note", "ticketed_1"]);
    const { id } = w.env.sqlite.prepare("select id from oauthConsent where clientId=?").get(w.client_id) as { id: string };
    const personal = ISSUER + "/mcp-permissions?org=acme&target=client:" + id;
    expect((await tab.goto(personal)).status()).toBe(200);
    const usage = tab.locator("#oauth-tickets");
    expect(await usage.innerText()).toContain("0 of 2 tickets issued");
    expect((await usage.innerText()).includes(ticketGroupNotice)).toBe(together);
    expect(await usage.getByText("Unused", { exact: true }).count()).toBe(2);
    await usage.locator("summary").click();
    const digest = await usage.locator(".ui-fingerprint").innerText();
    await tab.setViewportSize({ width: 360, height: 780 });
    await fits(tab);
    const [download] = await Promise.all([
      tab.waitForEvent("download", { timeout: 6500 }),
      usage.getByRole("button", { name: "Download task receipt" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("admetos-oauth-tickets.json");
    const file = readFileSync(await download.path(), "utf8");
    expect(file).not.toContain("fixture-private-value");
    expect("sha256:" + createHash("sha256").update(file).digest("hex")).toBe(digest);
    const evidence = { bytes: new TextEncoder().encode(file), expected: digest };
    const rule = together ? { issueTogether: true as const } : {};
    expect(await verifyMcpOAuthTicketReceipt(evidence, { readList: list, readInputs, ...rule })).toMatchObject({
      ok: true, kind: "task", apps: 1, tools: 2, oncePerTool: true, ...rule,
    });
    expect((await verifyMcpReceipt(evidence)).ok).toBe(false);
    await Promise.all([tab.waitForNavigation(), tab.getByRole("link", { name: "View current access" }).click()]);
    expect((await tab.locator("body").innerText()).includes(ticketGroupNotice)).toBe(together);
    await fits(tab);
    const repeated = await w.open("openid offline_access context:read context:write events:read");
    expect((await tab.goto(repeated.url)).status()).toBe(200);
    await fits(tab);
    expect(await tab.locator("body").innerText()).toContain("One ticket per selected tool");
    expect((await tab.locator("body").innerText()).includes(ticketGroupNotice)).toBe(together);
    expect(await tab.locator('input[value="context:write"]').count()).toBe(0);
    expect(await tab.locator("body").innerText()).not.toMatch(/Remove the first read limit|Choose one-time reads/);
    expect(external).toEqual([]);
    expect(origins).toEqual(Array(4).fill(ISSUER));
    expect(assetReferrers).toEqual([]);
  } finally {
    await engine.close();
    w.env.sqlite.close();
  }
});

it.skipIf(process.env.MCP_BROWSER_TEST !== "1")("reviews a required group on a fixed key with scripts disabled", { timeout: 60_000 }, async () => {
  const w = await world(true, true);
  const engine = await launch();
  if (!engine) throw new Error("The key review requires Playwright and Chromium.");
  try {
    const { context, external, origins, assetReferrers } = await routeAccounts(engine, w.browser);
    const tab = await context.newPage();
    tab.setDefaultTimeout(6500);
    await tab.setViewportSize({ width: 360, height: 780 });
    expect((await tab.goto(ISSUER + "/mcp-keys/reads?org=acme")).status()).toBe(200);
    const inputs = { agenda_ticketed_1: { key: "fixture-private-value" }, agenda_read_note: {} };
    await tab.locator("#read-name").fill("Joint ticket");
    const required = tab.getByRole("checkbox", { name: /Require all tickets in one request/ });
    expect(await required.isChecked()).toBe(false);
    await required.check();
    await tab.locator("[name=oncePerTool]").check();
    await tab.locator("details").filter({ has: tab.locator('input[value="agenda_read_note context:read"]') }).locator("summary").click();
    for (const name of Object.keys(inputs)) await tab.locator(`input[value="${name} context:read"]`).check();
    await tab.locator("summary").filter({ hasText: "Restrict the arguments" }).click();
    await tab.locator("#read-inputs").fill(JSON.stringify(inputs));
    await fits(tab);
    await submit(tab, "Preview fixed read key", 200);
    expect(await tab.locator("#review").innerText()).toContain(ticketGroupNotice);
    expect(await tab.locator("[name=inputReview]").inputValue()).not.toContain("fixture-private-value");
    const confirm = tab.getByRole("checkbox", { name: /require all tickets together/ });
    expect(await confirm.isChecked()).toBe(false);
    await fits(tab);
    await confirm.check();
    await submit(tab, "Create fixed read key", 200);
    expect(await tab.locator("body").innerText()).toContain(ticketGroupNotice);
    await fits(tab);
    for (const name of ["Review access for Joint ticket", "View current access"]) {
      await Promise.all([tab.waitForNavigation(), tab.getByRole("link", { name }).click()]);
      expect(await tab.locator("body").innerText()).toContain(ticketGroupNotice);
      await fits(tab);
      await tab.setViewportSize({ width: 1280, height: 900 });
      await fits(tab);
    }
    expect(external).toEqual([]);
    expect(origins).toEqual([ISSUER, ISSUER]);
    expect(assetReferrers).toEqual([]);
  } finally {
    await engine.close();
    w.env.sqlite.close();
  }
});

// This is one continuous, script-free multi-tab session. Keep the stale
// form and pagination state across navigations even on a shared runner.
it.skipIf(process.env.MCP_BROWSER_TEST !== "1")("edits MCP permissions with scripts disabled, including a stale tab", { timeout: 180_000 }, async () => {
  const env = await setup();
  const gateway = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
  const { owner, id: orgId } = await org(env, "acme");
  const team = "tem_" + "a".repeat(26);
  env.sqlite.prepare("insert into orgTeam values (?,?,?,?,?)").run(team, orgId, "Field Operations", Date.now(), Date.now());
  const agent = env.sqlite.prepare("insert into agentPrincipal values (?,?,?,?,'active','govern',?,?)");
  for (let i = 1; i <= 25; i++) {
    const id = "agt_" + String(i).padStart(8, "0");
    agent.run("r" + i, id, orgId, "Research " + i, Date.now(), Date.now());
  }
  for (const app of [drive, cards]) {
    await register(env, app);
    await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: app.id }, { headers: env.operator });
  }
  const redirect = "http://127.0.0.1:6274/oauth/callback";
  const resource = MCP_ORIGIN + "/acme";
  const registration = await env.app.request(ISSUER + "/oauth2/register", {
    method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.11" },
    body: JSON.stringify({ client_name: "Browser fixture", redirect_uris: [redirect] }),
  });
  expect(registration.ok).toBe(true);
  const { client_id } = await registration.json() as { client_id: string };
  const { verifier, challenge } = await pkcePair();
  const start = new URL(ISSUER + "/oauth2/authorize");
  start.search = new URLSearchParams({
    response_type: "code", client_id, redirect_uri: redirect, resource, scope: MCP_CLIENT_SCOPES.join(" "),
    code_challenge: challenge, code_challenge_method: "S256", state: "browser-check",
  }).toString();
  const consent = await follow(owner.browser, start.toString());
  expect(new URL(consent.url).pathname).toBe("/consent");

  const engine = await launch();
  if (!engine) throw new Error("The permission editor check requires Playwright and Chromium.");
  try {
    const { context, redirectTo, external, origins, assetReferrers } = await routeAccounts(engine, owner.browser);
    const address = ISSUER + "/mcp-permissions?org=acme&target=me";
    const open = async (width: number) => {
      const tab = await context.newPage();
      tab.setDefaultTimeout(6500);
      await tab.setViewportSize({ width, height: 840 });
      expect((await tab.goto(address)).status()).toBe(200);
      return tab;
    };
    const reviewCurrent = async (tab: PW, expected: string[], warning?: RegExp) => {
      const [res] = await Promise.all([tab.waitForNavigation(), tab.getByRole("link", { name: "View current access" }).click()]);
      expect(res?.status()).toBe(200);
      expect(res?.headers()["cache-control"]).toContain("no-store");
      expect(await tab.locator("h1").innerText()).toContain("Current MCP access");
      expect(await tab.locator("form").count()).toBe(0);
      if (warning) expect(await tab.getByText(warning).first().isVisible()).toBe(true);
      const tools = tab.locator("#tools");
      for (const el of await tools.locator("summary").all()) await el.click();
      expect(await tools.locator(".ui-row-title").allTextContents()).toEqual(expected);
      await fits(tab);
      await Promise.all([tab.waitForNavigation(), tab.getByRole("link", { name: "Edit limits" }).click()]);
      await fits(tab);
    };
    const selected = (tab: PW, value: string) => tab.locator(`input[value="${value}"]`);
    const login = await context.newPage();
    login.setDefaultTimeout(6500);
    expect((await login.goto(consent.url)).status()).toBe(200);
    expect(await login.locator('input[name="permission"]:checked').count()).toBe(0);
    expect(await login.locator('input[name="permission"]').count()).toBe(MCP_CLIENT_SCOPES.length - 1);
    await fits(login);
    await login.setViewportSize({ width: 375, height: 812 });
    await fits(login);
    await selected(login, "drive:read").check();
    await selected(login, "drive:write").check();
    expect(await selected(login, "events:read").isChecked()).toBe(false);
    expect(await selected(login, "wallet:charge").isChecked()).toBe(false);
    await submit(login, "Allow selected", 200);
    const answer = new URL(redirectTo());
    expect(answer.origin + answer.pathname).toBe(redirect);
    expect(answer.searchParams.get("state")).toBe("browser-check");
    const tokenResponse = await env.app.request(ISSUER + "/oauth2/token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code", code: answer.searchParams.get("code")!, redirect_uri: redirect,
        code_verifier: verifier, client_id, resource,
      }).toString(),
    });
    expect(tokenResponse.status).toBe(200);
    const { access_token, refresh_token } = await tokenResponse.json() as { access_token: string; refresh_token?: string };
    expect(refresh_token).toBeUndefined();
    expect(String(decodeJwt(access_token).scope).split(" ").sort()).toEqual(["drive:read", "drive:write", "openid"]);
    const visible = async (token = access_token) => {
      const res = await env.app.request(ISSUER + "/mcp/apps?access=1", {
        headers: { authorization: "Bearer " + token },
      });
      expect(res.status).toBe(200);
      const { apps } = await res.json() as { apps: { id: string; tools: { name: string }[] }[] };
      return apps.flatMap(app => app.tools.map(t => app.id + "_" + t.name));
    };
    const before = await visible();
    expect(before).toContain("drive_create_folder");
    // Follow the secure default from mint through first selection in a
    // browser with scripts disabled. The URL contains only a record id.
    const keyTab = await open(375);
    expect((await keyTab.goto(ISSUER + "/mcp-keys")).status()).toBe(200);
    await fits(keyTab);
    await keyTab.locator("#key-name").fill("Folder reader");
    await keyTab.locator("#key-org").selectOption("acme");
    await keyTab.locator("#key-days").selectOption("1");
    expect(await selected(keyTab, "required").isChecked()).toBe(true);
    await submit(keyTab, "Create key", 200);
    const key = await keyTab.locator("#minted-key").inputValue();
    const redeemed = await tokenRequest(env, gateway, new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: key }));
    expect(redeemed.status).toBe(200);
    const keyToken = String(redeemed.json.access_token);
    expect(await visible(keyToken)).toEqual([]);
    await Promise.all([keyTab.waitForNavigation(), keyTab.getByRole("link", { name: "Choose access for Folder reader" }).click()]);
    expect(keyTab.url().includes(key)).toBe(false);
    expect(await keyTab.locator("#target").inputValue()).toMatch(/^key:mak_/);
    expect(await selected(keyTab, "inherit").count()).toBe(0);
    expect(await selected(keyTab, "off").isChecked()).toBe(true);
    await reviewCurrent(keyTab, [], /This key is off until you choose its access/);
    expect(await keyTab.locator("h1").innerText()).toContain("MCP permissions");
    const listText = "admetos.read-list/v1 person\ndrive_list_files drive:read\n";
    const expandList = () => keyTab.locator("summary").filter({ hasText: "Use a read list" }).click();
    await expandList();
    await keyTab.locator("#readList").fill(listText);
    await fits(keyTab);
    await submit(keyTab, "Preview read list", 200);
    expect(await selected(keyTab, "custom").isChecked()).toBe(true);
    expect(await selected(keyTab, "drive_list_files").isChecked()).toBe(true);
    expect(await selected(keyTab, "drive/drive:read").isChecked()).toBe(true);
    expect(await keyTab.locator("#preview").textContent()).toContain("Saving replaces the entire selection");
    expect(await keyTab.locator("#readList").count()).toBe(0);
    await fits(keyTab);
    expect(await visible(keyToken)).toEqual([]);
    await submit(keyTab, "Save permissions", 200);
    expect(await visible(keyToken)).toEqual(["drive_list_files"]);
    await reviewCurrent(keyTab, ["drive_list_files"]);
    await expandList();
    expect(await keyTab.locator("#savedReads").inputValue()).toBe(listText);
    await fits(keyTab);
    await keyTab.close();
    const fixed = await open(375);
    expect((await fixed.goto(ISSUER + "/mcp-keys")).status()).toBe(200);
    await Promise.all([fixed.waitForNavigation(), fixed.getByRole("link", { name: "Choose fixed reads" }).click()]);
    await fixed.locator("#read-org").selectOption("acme");
    await submit(fixed, "Show available reads", 200);
    expect(await fixed.locator("#read-time").inputValue()).toBe("60");
    await fixed.locator("#read-time").selectOption("15");
    await fixed.locator("#read-name").fill("One folder list");
    expect(await fixed.locator("#read-grants").inputValue()).toBe("");
    await fixed.locator("#read-grants").fill("3");
    const driveChoice = selected(fixed, "drive_list_files drive:read");
    await fixed.locator("details").filter({ has: driveChoice }).locator("summary").click();
    expect(await driveChoice.isChecked()).toBe(false);
    await driveChoice.check();
    const fixedInputs = JSON.stringify({ drive_list_files: { space: "workspace" } });
    await fixed.locator("summary").filter({ hasText: "Restrict the arguments" }).click();
    expect(await fixed.locator("#read-inputs").inputValue()).toBe("");
    await fixed.locator("#read-inputs").fill(fixedInputs);
    await fits(fixed);
    await submit(fixed, "Preview fixed read key", 200);
    expect(await fixed.locator("#review").innerText()).toContain("drive_list_files");
    expect(await fixed.locator("#review").innerText()).toContain("Lifetime read grants · 3");
    expect(JSON.parse(await fixed.locator("#review-inputs").inputValue())).toEqual(JSON.parse(fixedInputs));
    expect(await fixed.locator("#review-inputs").isEditable()).toBe(false);
    expect(await fixed.locator("[name=readInputs]").count()).toBe(0);
    expect(await fixed.locator("[name=inputReview]").inputValue()).not.toContain("workspace");
    await fits(fixed);
    expect(await fixed.locator("#review").innerText()).not.toContain("drive_create_folder");
    const confirm = fixed.getByRole("checkbox", { name: /I reviewed these reads/ });
    expect(await confirm.isChecked()).toBe(false);
    expect(await fixed.locator("#minted-key").count()).toBe(0);
    await fixed.setViewportSize({ width: 1280, height: 900 });
    await fits(fixed);
    await confirm.check();
    await submit(fixed, "Create fixed read key", 200);
    const issued = await fixed.locator("#minted-key").inputValue();
    const fixedTrade = await tokenRequest(env, gateway, new URLSearchParams({ grant_type: MCP_ACCESS_KEY_GRANT, access_key: issued }));
    expect(fixedTrade.status).toBe(200);
    const fixedToken = String(fixedTrade.json.access_token);
    expect(await visible(fixedToken)).toEqual(["drive_list_files"]);
    await Promise.all([fixed.waitForNavigation(), fixed.getByRole("link", { name: "Review access for One folder list" }).click()]);
    expect(fixed.url().includes(issued)).toBe(false);
    expect(await fixed.locator("#permissions").innerText()).toContain("0 of 3 lifetime read grants used");
    expect(await fixed.locator("body").innerText()).not.toContain(issued);
    expect(await fixed.getByRole("button", { name: "Save permissions" }).count()).toBe(0);
    await fixed.locator("summary").filter({ hasText: "Copy the fixed read list" }).click();
    expect(await fixed.locator("#savedReads").inputValue()).toBe(listText);
    const downloadKey = async (secret: string) => {
      await fixed.locator("summary").filter({ hasText: /Download receipt/ }).click();
      const [keyReceipt] = await Promise.all([
        fixed.waitForEvent("download", { timeout: 6500 }),
        fixed.getByRole("button", { name: "Download revision 1" }).click(),
      ]);
      const receiptBytes = readFileSync(await keyReceipt.path(), "utf8");
      expect(receiptBytes).not.toContain(secret);
      expect(receiptBytes).not.toContain('"space":"workspace"');
      const keyAudit = await context.newPage();
      expect((await keyAudit.goto(ISSUER + "/orgs/acme/audit?kind=mcp")).status()).toBe(200);
      const expected = await keyAudit.locator("code.ui-fingerprint").first().innerText();
      await keyAudit.close();
      return { bytes: new TextEncoder().encode(receiptBytes), expected };
    };
    const keyEvidence = await downloadKey(issued);
    const receiptBytes = new TextDecoder().decode(keyEvidence.bytes);
    expect(JSON.parse(receiptBytes)).toMatchObject({
      revision: 1, boundary: { graph: false, readGrantLimit: 3, mode: "custom", apps: [{ app: "drive", tools: ["list_files"], scopes: ["drive:read"] }] },
    });
    const check = (readGrantLimit: number | null, readList = listText, readInputs = fixedInputs) => verifyMcpReceipt(
      keyEvidence, { target: "key", readList, readGrantLimit, readInputs });
    expect(await check(3)).toMatchObject({ ok: true, kind: "key", readGrantLimit: 3, hasFixedInputs: true, checked: "audit_and_exact_reads" });
    expect(await check(3, listText, fixedInputs.replace("workspace", "other"))).toMatchObject({ problem: "different_inputs" });
    expect(await check(null)).toEqual({ ok: false, problem: "different_limit" });
    expect(await check(3, listText.replace("list_files", "get_file"))).toEqual({ ok: false, problem: "different_selection" });
    await fixed.setViewportSize({ width: 375, height: 840 });
    await fits(fixed);
    await Promise.all([fixed.waitForNavigation(), fixed.getByRole("link", { name: "View current access" }).click()]);
    expect(await fixed.locator("#tools .ui-row-title").allTextContents()).toEqual(["drive_list_files"]);
    expect(await fixed.getByRole("link", { name: "Edit limits" }).count()).toBe(0);
    await fits(fixed);
    expect((await fixed.goto(ISSUER + "/mcp-keys/reads?org=acme")).status()).toBe(200);
    await fixed.locator("#read-name").fill("Independent ticket");
    const independent = fixed.locator("[name=oncePerTool]");
    expect(await independent.isChecked()).toBe(false);
    await independent.check();
    await fixed.locator("details").filter({ has: driveChoice }).locator("summary").click();
    await driveChoice.check();
    await fixed.locator("summary").filter({ hasText: "Restrict the arguments" }).click();
    await fixed.locator("#read-inputs").fill(fixedInputs);
    await fits(fixed);
    await submit(fixed, "Preview fixed read key", 200);
    expect(await fixed.locator("#review").innerText()).toContain("One ticket per selected tool");
    expect(await fixed.locator("#review").innerText()).toContain("Lifetime read grants · 1");
    expect(await independent.inputValue()).toBe("yes");
    expect(await fixed.locator("[name=readGrantLimit]").count()).toBe(0);
    expect(await fixed.locator("[name=inputReview]").inputValue()).not.toContain("workspace");
    expect(await confirm.isChecked()).toBe(false);
    await fits(fixed);
    await confirm.check();
    await submit(fixed, "Create fixed read key", 200);
    const independentKey = await fixed.locator("#minted-key").inputValue();
    await Promise.all([fixed.waitForNavigation(), fixed.getByRole("link", { name: "Review access for Independent ticket" }).click()]);
    expect(await fixed.locator("#permissions").innerText()).toMatch(/1\. drive_list_files\s+Unused/);
    await fits(fixed);
    await fixed.setViewportSize({ width: 1280, height: 900 });
    await fits(fixed);
    const ticketEvidence = await downloadKey(independentKey);
    const wanted = { target: "key" as const, readList: listText, readInputs: fixedInputs, readGrantLimit: 1 };
    expect(await verifyMcpReceipt(ticketEvidence, wanted)).toEqual({ ok: false, problem: "different_allocation" });
    expect(await verifyMcpReceipt(ticketEvidence, { ...wanted, oncePerTool: true }))
      .toMatchObject({ ok: true, kind: "key", oncePerTool: true, readGrantLimit: 1, checked: "audit_and_exact_reads" });
    await fixed.close();
    expect(await visible()).toEqual(before);
    const mobile = await open(375);
    const desktop = await open(1280);
    await fits(mobile);
    await fits(desktop);
    await Promise.all([mobile.waitForNavigation(), mobile.getByRole("link", { name: "More agents" }).click()]);
    await fits(mobile);
    expect(await mobile.locator('option[value="agent:agt_00000013"]').count()).toBe(1);
    await mobile.locator("#q").fill("Research 25");
    await submit(mobile, "Find connection", 200);
    await mobile.locator("#target").selectOption("agent:agt_00000025");
    await submit(mobile, "Review access", 200);
    expect(await mobile.locator("#target").inputValue()).toBe("agent:agt_00000025");
    await Promise.all([mobile.waitForNavigation(), mobile.getByRole("link", { name: "Set agent credentials" }).click()]);
    await fits(mobile);
    await mobile.locator('input[name="agentReads"][value="once"]').check();
    await submit(mobile, "Review agent credentials", 200);
    expect(await mobile.getByText(/Combined credential rule after saving · Require one ticket per tool/).isVisible()).toBe(true);
    await submit(mobile, "Apply limit", 200);
    expect(await mobile.getByText("This agent · Require one ticket per tool").isVisible()).toBe(true);
    await mobile.locator('input[name="agentReads"][value="inherit"]').check();
    await submit(mobile, "Review agent credentials", 200);
    await mobile.locator('input[name="resume"]').check();
    await submit(mobile, "Apply limit", 200);
    expect(await mobile.getByText("This agent · Follow the workspace rule").isVisible()).toBe(true);
    await mobile.goto(address);
    await mobile.locator("#target").selectOption("team:" + team);
    await submit(mobile, "Review access", 200);
    expect(await mobile.getByText(/Leaving or deleting a team can restore access/).isVisible()).toBe(true);
    await selected(mobile, "off").check();
    await submit(mobile, "Preview changes", 200);
    expect(await mobile.getByText(/OAuth clients · 0 total/).isVisible()).toBe(true);
    await fits(mobile);
    await mobile.goto(address);
    expect(await selected(mobile, "inherit").isChecked()).toBe(true);
    expect(await selected(mobile, "drive_list_files").isVisible()).toBe(false);
    await selected(mobile, "custom").check();
    expect(await mobile.locator('input[name="graph"]').count()).toBe(4);
    expect(await mobile.locator('input[name="graph"]:checked').count()).toBe(0);
    await selected(mobile, "admetos_fitness").check();
    await selected(mobile, "admetos_object").check();
    await submit(mobile, "Preview changes", 200);
    expect(await mobile.getByText("Workspace graph · On → 2 of 4").isVisible()).toBe(true);
    expect(await mobile.getByText("Graph after · Record cards, Agent fitness").isVisible()).toBe(true);
    expect(await mobile.locator('input[name="graph"]:checked').count()).toBe(2);
    await fits(mobile);
    // Paid scopes participate in the calculation. They still need a
    // deliberate manual check, even for a product that calls this a read.
    await mobile.locator("summary").filter({ hasText: /^Cards/ }).first().click();
    await selected(mobile, "cards_list_cards").check();
    await submit(mobile, "Preview required scopes", 200);
    expect(await mobile.getByText(/They remain unchecked/).isVisible()).toBe(true);
    expect(await selected(mobile, "cards_list_cards").isChecked()).toBe(true);
    expect(await selected(mobile, "cards/cards:pay").isChecked()).toBe(false);
    expect(await mobile.locator('input[name="graph"]:checked').count()).toBe(2);
    await selected(mobile, "cards/cards:pay").check();
    await submit(mobile, "Preview required scopes", 200);
    expect(await selected(mobile, "cards/cards:pay").isChecked()).toBe(true);
    expect(await mobile.getByText(/They remain unchecked/).count()).toBe(0);
    expect(await visible()).toEqual(before);
    // Nothing was committed. Start the product-only review from saved state.
    await mobile.goto(address);
    await selected(mobile, "custom").check();
    const [deadline] = await mobile.getByLabel("End product and graph access").selectOption({ index: 2 });
    expect(Number(deadline)).toBeGreaterThan(Math.floor(Date.now() / 1000) + 7 * 3600);
    await mobile.locator("summary").filter({ hasText: /^Drive/ }).first().click();
    await selected(mobile, "drive_list_files").check();
    await selected(mobile, "drive/drive:write").check();
    await submit(mobile, "Preview required scopes", 200);
    expect(await selected(mobile, "drive/drive:write").isChecked()).toBe(false);
    expect(await selected(mobile, "drive/drive:read").isChecked()).toBe(true);
    expect(await mobile.getByText(/Unused scopes left unchecked/).isVisible()).toBe(true);
    expect(await mobile.getByRole("region", { name: "Required scopes" }).textContent()).toContain("Required by drive_list_files");
    expect(await mobile.locator("#expiresAt").inputValue()).toBe(deadline);
    expect(await visible()).toEqual(before);
    await fits(mobile);
    await submit(mobile, "Preview changes", 200);
    expect(await mobile.locator("#expiresAt").inputValue()).toBe(deadline);
    expect(await mobile.getByText(/End time · No scheduled end → .+UTC/).isVisible()).toBe(true);
    expect(await mobile.getByText("Not saved", { exact: true }).isVisible()).toBe(true);
    expect(await mobile.getByRole("heading", { name: "Current connection settings" }).isVisible()).toBe(true);
    await fits(mobile);
    expect(await selected(mobile, "drive_list_files").isChecked()).toBe(true);
    expect(await selected(mobile, "drive_create_folder").isChecked()).toBe(false);
    expect(await visible()).toEqual(before);
    await desktop.reload();
    expect(await selected(desktop, "inherit").isChecked()).toBe(true);
    await submit(mobile, "Save permissions", 200);
    expect(await mobile.getByText(/Permissions saved/).isVisible()).toBe(true);
    await mobile.locator("summary").filter({ hasText: /Download receipt/ }).click();
    await fits(mobile);
    // Editing a checkbox cannot alter a download from the saved revision.
    await selected(mobile, "off").check();
    const [download] = await Promise.all([
      mobile.waitForEvent("download", { timeout: 6500 }),
      mobile.getByRole("button", { name: "Download revision 1" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe("admetos-mcp-selection-1.json");
    const file = readFileSync(await download.path(), "utf8");
    const digest = "sha256:" + createHash("sha256").update(file).digest("hex");
    expect(JSON.parse(file)).toMatchObject({
      revision: 1, boundary: { mode: "custom", graph: false, apps: [{ app: "drive", tools: ["list_files"] }] },
    });
    expect(await mobile.getByText(digest, { exact: true }).isVisible()).toBe(true);
    const audit = await context.newPage();
    await audit.setViewportSize({ width: 375, height: 840 });
    const link = await mobile.getByRole("link", { name: "Audit log · MCP settings" }).getAttribute("href");
    expect(link).toBe("/orgs/acme/audit?kind=mcp");
    expect((await audit.goto(ISSUER + link)).status()).toBe(200);
    expect(await audit.getByText(digest, { exact: true }).isVisible()).toBe(true);
    await fits(audit);
    await audit.close();

    expect(await visible()).toEqual(["drive_list_files"]);
    await selected(desktop, "off").check();
    await submit(desktop, "Save permissions", 409);
    expect(await desktop.getByText(/Another edit changed/).isVisible()).toBe(true);
    await desktop.goto(address);
    expect(await selected(desktop, "custom").isChecked()).toBe(true);
    expect(await desktop.locator("#expiresAt").inputValue()).toBe(deadline);
    expect(await selected(desktop, "drive_list_files").isChecked()).toBe(true);
    expect(await desktop.locator('input[name="tool"]:checked').count()).toBe(1);
    expect(await desktop.locator('input[name="scope"]:checked').count()).toBe(1);
    expect(await desktop.locator('input[name="graph"]:checked').count()).toBe(0);
    await fits(desktop);
    expect(await visible()).toEqual(["drive_list_files"]);
    // Require a per-client choice while retaining the personal ceiling.
    await selected(desktop, "require").check();
    await submit(desktop, "Save permissions", 200);
    expect(await visible()).toEqual([]);
    const clientOption = await desktop.locator('select[name="target"] option[value^="client:"]').first().getAttribute("value");
    expect(clientOption).toBeTruthy();
    await desktop.locator('select[name="target"]').selectOption(clientOption);
    await submit(desktop, "Review access", 200);
    expect(await desktop.getByText(/A higher level ends access by/).isVisible()).toBe(true);
    expect(await desktop.getByText(/A higher level requires/).isVisible()).toBe(true);
    expect(await selected(desktop, "require").count()).toBe(0);
    await selected(desktop, "custom").check();
    await desktop.locator("summary").filter({ hasText: /^Drive/ }).first().click();
    await selected(desktop, "drive_list_files").check();
    expect(await selected(desktop, "drive_create_folder").count()).toBe(0);
    await selected(desktop, "drive/drive:read").check();
    await submit(desktop, "Save permissions", 200);
    expect(await visible()).toEqual(["drive_list_files"]);
    await reviewCurrent(desktop, ["drive_list_files"]);
    // The member already allowed one read. Workspace review must be
    // independent of both that selection and the OAuth consent.
    await Promise.all([mobile.waitForNavigation(), mobile.getByRole("link", { name: "Manage workspace clients" }).click()]);
    await fits(mobile);
    await mobile.getByLabel("OAuth sender proof").selectOption("on");
    await mobile.locator("#agents").selectOption("fixed");
    await submit(mobile, "Preview client rules", 200);
    expect(await mobile.getByText(/1 of 1 connected public OAuth registrations/).isVisible()).toBe(true);
    expect(await mobile.getByText("Active agent identities · 25").isVisible()).toBe(true);
    expect(await mobile.getByText(/Govern must specify every read/).isVisible()).toBe(true);
    expect(await mobile.locator('input[name="agents"]').inputValue()).toBe("fixed");
    await fits(mobile);
    await submit(mobile, "Save client rules", 200);
    expect(await visible()).toEqual([]);
    expect(await mobile.getByLabel("OAuth sender proof").inputValue()).toBe("on");
    expect(await mobile.locator("#agents").inputValue()).toBe("fixed");
    await mobile.locator("#agents").selectOption("once");
    await submit(mobile, "Preview client rules", 200);
    expect(await mobile.getByText(/Even a lost response can spend it/).isVisible()).toBe(true);
    await submit(mobile, "Save client rules", 200);
    expect(await mobile.locator("#agents").inputValue()).toBe("once");
    await mobile.locator("#agents").selectOption("selected");
    await mobile.getByLabel("OAuth sender proof").selectOption("off");
    await mobile.locator("#oauth").selectOption("approved");
    await mobile.locator("#keys").selectOption("off");
    await submit(mobile, "Preview client rules", 200);
    expect(await visible()).toEqual([]);
    await submit(mobile, "Save client rules", 200);
    expect(await visible(keyToken)).toEqual([]);
    expect(await visible(fixedToken)).toEqual([]);
    expect(await visible()).toEqual([]);
    expect((await desktop.goto(ISSUER + "/mcp-permissions?org=acme&target=" + encodeURIComponent(clientOption))).status()).toBe(200);
    expect(await desktop.getByText(/Workspace client rules block/).isVisible()).toBe(true);
    await reviewCurrent(desktop, [], /Workspace client rules block/);
    await desktop.getByText("Registration for workspace review").click();
    const pin = await desktop.locator("code").filter({ hasText: /^sha256:/ }).first().innerText();
    await submit(mobile, "Review registration", 200);
    expect(await mobile.getByText(pin, { exact: true }).isVisible()).toBe(true);
    expect(await visible()).toEqual([]);
    await submit(mobile, "Approve registration", 200);
    expect(await mobile.locator("#agents").inputValue()).toBe("selected");
    expect(await visible()).toEqual(["drive_list_files"]);
    await Promise.all([mobile.waitForNavigation(), mobile.getByRole("link", { name: "Saved reviews (1)" }).click()]);
    await fits(mobile);
    await submit(mobile, "Review removal", 200);
    await submit(mobile, "Remove review", 200);
    expect(await mobile.locator("#agents").inputValue()).toBe("selected");
    expect(await visible()).toEqual([]);
    expect(external).toEqual([]);
    // Includes preview, issue and receipt for both fixed-key allocations.
    expect(origins).toEqual(Array(35).fill(ISSUER));
    expect(assetReferrers).toEqual([]);
  } finally {
    await engine.close();
  }
});

it.skipIf(process.env.MCP_BROWSER_TEST !== "1")("applies and lifts MCP safety limits in a script-free browser", { timeout: 60_000 }, async () => {
  const w = await world(true);
  const auth = await w.open("openid context:read context:write");
  const { access } = await (await auth.accept(auth.fields(["context:read", "context:write"])))();
  const engine = await launch();
  if (!engine) throw new Error("The review test requires Playwright and Chromium.");
  try {
    const { context, external, origins, assetReferrers } = await routeAccounts(engine, w.browser);
    const tab = await context.newPage();
    tab.setDefaultTimeout(6_500);
    const full = ["private_note", "read_note", "write_note"];
    expect(await w.tools(access!)).toEqual(full);
    const other = await context.newPage();
    for (const page of [tab, other]) {
      await page.setViewportSize({ width: page === tab ? 375 : 1280, height: 844 });
      expect((await page.goto(ISSUER + "/mcp-permissions?org=acme&target=me")).status()).toBe(200);
      await page.getByRole("link", { name: "Pause or limit access" }).click();
      expect(new URL(page.url()).pathname).toBe("/mcp-safety");
      await fits(page);
      expect(await page.locator("script").count()).toBe(0);
      await page.locator('input[value="paused"]').check();
      await submit(page, "Review limit", 200);
      expect(await page.locator('input[name="resume"]').count()).toBe(0);
    }
    await submit(tab, "Apply limit", 200);
    expect(await w.tools(access!)).toEqual([]);
    await submit(other, "Apply limit", 409);
    expect(await other.locator("body").innerText()).toContain("Nothing was saved");
    const choose = async (v: string) => {
      for (const [i, field] of ["changePeople", "changeAdmins", "irreversiblePeople", "irreversibleAdmins"].entries()) {
        await tab.locator("#" + field).selectOption(v[i]!);
      }
      await submit(tab, "Review approval requirements", 200);
      await fits(tab);
      expect(await tab.locator("script").count()).toBe(0);
    };
    await choose("2132");
    expect(await tab.locator("body").innerText()).toContain("2 people including 1 admin");
    expect(await tab.locator('input[name="resume"]').count()).toBe(0);
    await submit(tab, "Apply limit", 200);
    await submit(tab, "Review requiring a preview", 200);
    expect(await tab.locator("body").innerText()).toContain("Safety limit stays at Paused");
    expect(await tab.locator('input[name="resume"]').count()).toBe(0);
    await submit(tab, "Apply limit", 200);
    expect(await w.tools(access!)).toEqual([]);
    for (const [width, level] of [[1280, "basic"], [375, "reads"], [1280, "normal"]] as const) {
      await tab.setViewportSize({ width, height: 844 });
      await tab.locator('input[value="' + level + '"]').check();
      await submit(tab, "Review limit", 200);
      const consent = tab.locator('input[name="resume"]');
      expect(await consent.isChecked()).toBe(false);
      expect(await consent.getAttribute("required")).not.toBeNull();
      await consent.check();
      await submit(tab, "Apply limit", 200);
      expect(await tab.locator("body").innerText()).toContain("Safety limit saved");
      expect(await tab.locator("body").innerText()).toContain("Matching preview required");
      expect(await w.tools(access!)).toEqual(level === "normal" ? full : full.slice(0, 2));
    }
    await tab.setViewportSize({ width: 375, height: 844 });
    await submit(tab, "Review removing the requirement", 200);
    const consent = tab.locator('input[name="resume"]');
    expect(await consent.isChecked()).toBe(false);
    expect(await consent.getAttribute("required")).not.toBeNull();
    await consent.check();
    await submit(tab, "Apply limit", 200);
    expect(await tab.locator("body").innerText()).toContain("Approval also requires a matching preview");
    expect(await tab.locator("#changePeople").inputValue()).toBe("2");
    expect(await tab.locator("#irreversibleAdmins").inputValue()).toBe("2");
    await tab.setViewportSize({ width: 1280, height: 844 });
    await choose("0042");
    expect(await consent.isChecked()).toBe(false);
    await consent.check();
    await submit(tab, "Apply limit", 200);
    await tab.setViewportSize({ width: 375, height: 844 });
    await choose("0000");
    expect(await consent.isChecked()).toBe(false);
    await consent.check();
    await submit(tab, "Apply limit", 200);
    expect(await tab.locator("body").innerText()).toContain("No extra requirement here");
    expect((await tab.goto(ISSUER + "/orgs/acme/audit?kind=mcp")).status()).toBe(200);
    await fits(tab);
    const audit = await tab.locator("body").innerText();
    expect(audit).toContain("Safety limit · Paused → Basic reads only");
    expect(audit).toContain("Safety limit · Product reads only → Saved permissions");
    expect(audit).toContain("Preview requirement removed at this level");
    expect(audit).toContain("Matching preview required");
    expect(external).toEqual([]);
    expect(audit).toContain("Independent approvals ·");
    expect(audit).toContain("Irreversible actions · 4 people including 2 admins");
    expect(origins).toEqual(Array(20).fill(ISSUER));
    expect(assetReferrers).toEqual([]);
  } finally { await engine.close(); }
});

it.skipIf(process.env.MCP_BROWSER_TEST !== "1")("reviews change input limits on phone and desktop with no script or third-party requests", { timeout: 60_000 }, async () => {
  const env = await setup();
  const { owner } = await org(env, "acme");
  for (const app of [research, candor]) {
    await register(env, app);
    await installFirstPartyApp(env.auth, env.config, { org: "acme", appId: app.id }, { headers: env.operator });
  }
  const engine = await launch();
  if (!engine) throw Error("Expected Chromium for the input limit review");
  try {
    const { context, external, origins, assetReferrers } = await routeAccounts(engine, owner.browser);
    const pages = [await context.newPage(), await context.newPage()];
    const [phone, desktop] = pages as [PW, PW];
    const link = (tab: PW, name: string) => tab.getByRole("link", { name, exact: true }).click();
    const unclipped = async (tab: PW) => {
      await fits(tab);
      expect(await tab.evaluate(() => [...document.querySelectorAll("[data-input-limits] .ui-card")]
        .some(el => el.scrollWidth > el.clientWidth + 1))).toBe(false);
    };
    const pick = async (tab: PW, width: number) => {
      tab.setDefaultTimeout(9000);
      await tab.setViewportSize({ width, height: 844 });
      expect((await tab.goto(ISSUER + "/mcp-permissions?org=acme&target=me")).status()).toBe(200);
      await link(tab, "Limit change inputs");
      await fits(tab);
      await link(tab, "Research · research");
      expect(await tab.locator("script").count()).toBe(0);
      await fits(tab);
      const limit = tab.getByRole("form", { name: /Set maxCostMicros/ });
      expect(await limit.getByRole("checkbox").count()).toBe(5);
      for (const input of await limit.getByRole("checkbox").all()) await input.check();
      await limit.getByLabel("Maximum micro-dollars").fill("25000");
      await Promise.all([tab.waitForNavigation(), limit.getByRole("button", { name: "Review limit" }).click()]);
      await fits(tab);
      expect(await tab.locator("input[name=tool]").count()).toBe(5);
      expect(await tab.locator("input[name=resume]").count()).toBe(0);
      expect(await tab.locator("#review").textContent()).toContain("At most 25000 micro-dollars (US$0.025) per call");
      expect(await tab.locator(".ui-input-review").count()).toBe(1);
      expect(await tab.locator(".ui-input-review li").count()).toBe(5);
      await unclipped(tab);
      expect(tab.url()).not.toContain("25000");
    };
    await pick(phone, 360);
    await pick(desktop, 1280);
    await submit(phone, "Apply change", 200);
    expect(await phone.locator("main").textContent()).toContain("Input limits saved");
    await submit(desktop, "Apply change", 409);
    expect(await desktop.locator("main").textContent()).toContain("Nothing was saved");
    await link(phone, "All apps and limits");
    await link(phone, "Candor · candor");
    await fits(phone);
    const domains = phone.getByRole("form", { name: /Set recipientDomain/ });
    await domains.getByRole("checkbox").check();
    const domain = "a".repeat(63) + "." + "b".repeat(63) + ".example";
    await domains.getByLabel("Permitted domains").fill(domain + ", research.example");
    await Promise.all([phone.waitForNavigation(), domains.getByRole("button", { name: "Review limit" }).click()]);
    await fits(phone);
    await submit(phone, "Apply change", 200);
    await unclipped(phone);
    expect(await phone.locator("#rules").textContent()).toContain(domain);
    await submit(phone, "Review removal · candor · review_submit · domain", 200);
    await unclipped(phone);
    expect(await phone.locator("input[name=resume]").getAttribute("required")).not.toBeNull();
    await phone.locator("input[name=resume]").check();
    await submit(phone, "Apply change", 200);
    expect(await phone.locator("main").textContent()).not.toContain(domain);
    await phone.locator("a.ui-crumb").click();
    expect(await phone.locator("main").textContent()).toContain("5 saved here");
    await phone.goto(ISSUER + "/orgs/acme/audit?kind=mcp");
    const audit = await phone.locator("main").textContent();
    expect(audit).toContain("Change input limits · 6 → 5");
    expect(audit).not.toMatch(/25000|research\.example|review_submit/);
    expect(origins).toEqual(Array(8).fill(ISSUER));
    expect(assetReferrers).toEqual([]);
    expect(external).toEqual([]);
  } finally { await engine.close(); }
});

it.skipIf(process.env.MCP_BROWSER_TEST !== "1")("enrolls a reviewed registration under mandatory personal ticket rules without scripts", { timeout: 60_000 }, async () => {
  const w = await world(true, true);
  const engine = await launch();
  if (!engine) throw new Error("The enrollment check requires Chromium.");
  try {
    const { context, redirectTo, external, origins, assetReferrers } = await routeAccounts(engine, w.browser);
    const tab = await context.newPage();
    tab.setDefaultTimeout(6500);
    await tab.setViewportSize({ width: 360, height: 780 });
    const clients = ISSUER + "/mcp-clients?org=acme&list=connected";
    expect((await tab.goto(clients)).status()).toBe(200);
    await fits(tab);
    await tab.locator("#oauth").selectOption("approved");
    await tab.locator("#keys").selectOption("once");
    await tab.locator("#oauthTickets").selectOption("on");
    await tab.locator("#agents").selectOption("once");
    await submit(tab, "Preview client rules", 200);
    await fits(tab);
    expect(await tab.locator("body").innerText()).toContain("Consents for public MCP registrations · 0");
    expect(await tab.locator("body").innerText()).toContain("Unexpired, unrevoked keys · 0");
    await submit(tab, "Save client rules", 200);
    const check = async () => {
      expect(await tab.locator("#keys").inputValue()).toBe("once");
      expect(await tab.locator("#oauthTickets").inputValue()).toBe("on");
      expect(await tab.locator("#agents").inputValue()).toBe("once");
    };
    await check();
    expect((await tab.goto(ISSUER + "/mcp-keys/reads?org=acme")).status()).toBe(200);
    expect(await tab.locator('input[name="oncePerTool"]').inputValue()).toBe("yes");
    expect(await tab.locator('input[name="readGrantLimit"]').count()).toBe(0);
    expect(await tab.locator("#read-inputs").isVisible()).toBe(true);
    await fits(tab);
    const scopes = "openid offline_access context:read context:write";
    const pending = await w.open(scopes);
    expect((await tab.goto(pending.url)).status()).toBe(200);
    await fits(tab);
    expect(await tab.locator('input[name="permission"]').count()).toBe(0);
    expect(await tab.locator("body").innerText()).toContain("Sign-in alone");
    expect(await tab.locator("body").innerText()).toContain("An administrator must review this registration first");
    expect(await tab.locator("body").innerText()).not.toContain("Choose one-time reads");
    await submit(tab, "Sign in only", 200);
    expect(w.stored()).toEqual([{ scopes: '["openid"]' }]);
    expect((await tab.goto(clients)).status()).toBe(200);
    await submit(tab, "Review registration", 200);
    await fits(tab);
    await submit(tab, "Approve registration", 200);
    await check();
    const { id } = w.env.sqlite.prepare("select id from oauthConsent where clientId=?").get(w.client_id) as { id: string };
    expect((await tab.goto(ISSUER + "/mcp-permissions?org=acme&target=client:" + id)).status()).toBe(200);
    await submit(tab, "Review disconnection", 200);
    await fits(tab);
    expect(await tab.locator("script").count()).toBe(0);
    expect(await tab.locator('input[name="confirm"]').isChecked()).toBe(false);
    expect(await tab.locator("body").innerText()).toContain("workspace reviews and audit history");
    expect(w.stored()).toHaveLength(1);
    await tab.locator('input[name="confirm"]').check();
    await submit(tab, "Disconnect client", 200);
    expect(await tab.locator("body").innerText()).toContain("Client disconnected");
    expect(w.stored()).toHaveLength(0);
    const current = await w.open(scopes);
    expect((await tab.goto(current.url)).status()).toBe(200);
    expect(await tab.locator("body").innerText()).not.toContain("Choose specific reads");
    await submit(tab, "Choose one-time reads", 200);
    await tab.locator("summary").filter({ hasText: "available" }).click();
    await tab.locator('input[value="agenda_ticketed_1 context:read"]').check();
    await tab.locator("#maximum").selectOption("15");
    await tab.locator("#read-inputs").fill('{"agenda_ticketed_1":{}}');
    await submit(tab, "Preview read access", 200);
    await fits(tab);
    await tab.setViewportSize({ width: 1280, height: 900 });
    await tab.locator('input[name="confirm"]').check();
    await submit(tab, "Connect with these reads", 200);
    const grant = await w.token({ grant_type: "authorization_code", code: new URL(redirectTo()).searchParams.get("code")!,
      code_verifier: current.verifier, redirect_uri: callback });
    expect(grant.status).toBe(200);
    expect(await w.tools(grant.access!)).toEqual(["ticketed_1"]);
    expect((await tab.goto(clients)).status()).toBe(200);
    await submit(tab, "Review removal", 200);
    await submit(tab, "Remove review", 200);
    await check();
    expect(await w.tools(grant.access!)).toEqual([]);
    await Promise.all([tab.waitForNavigation(), tab.getByRole("link", { name: "MCP permissions" }).click()]);
    await Promise.all([tab.waitForNavigation(), tab.getByRole("link", { name: "Your OAuth connections" }).click()]);
    await fits(tab);
    expect(await tab.locator("body").innerText()).toContain("One-time OAuth task");
    await submit(tab, /^Review disconnection/, 200);
    expect(await tab.locator("body").innerText()).toContain("Save any receipt you need");
    await tab.locator('input[name="confirm"]').check();
    await submit(tab, "Disconnect client", 200);
    expect(w.stored()).toHaveLength(0);
    expect(origins).toEqual(Array(14).fill(ISSUER));
    expect(external).toEqual([]);
    expect(assetReferrers).toEqual([]);
  } finally {
    await engine.close();
    w.env.sqlite.close();
  }
});
