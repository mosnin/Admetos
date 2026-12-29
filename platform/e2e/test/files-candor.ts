import { expect } from "vitest";
import { install } from "@admetos/accounts/src/installations.js";
import { ISSUER, register, type Env as Accounts } from "@admetos/accounts/test/helpers.js";
import { DRIVE_AUDIENCE, type ViewerToolReplies } from "@admetos/contracts";
import { appToken } from "@admetos/sdk/auth";
import { httpDrive } from "../../apps/candor/src/drive.js";
import { browser } from "../../apps/candor/test/browser-kit.js";
import { fakeDrive } from "../../apps/candor/test/fake-drive.js";
import { world } from "../../apps/candor/test/harness.js";
import manifest from "../../apps/candor/admetos-app.json";

interface Args {
  accounts: Accounts;
  actor: { workspace: string; person: string };
  api: typeof fetch;
  apiWeb: (request: Request) => Promise<Response>;
  home: string;
  file: { id: string; versionId: string };
  owner: string;
  member: string;
  call: (path: string, cookie: string, body?: object) => Promise<Response>;
}
/** The sender, registry and product credential use the in-process Accounts
 * service. The Candor member session uses its own signed issuer fixture for
 * the same synthetic owner. No origin in the test can use a real network. */
export async function candorDelivery({ accounts, actor, api, apiWeb, home, file, owner, member, call }: Args) {
  const db = (await accounts.auth.$context).adapter;
  const app = await register(accounts, manifest);
  const open = "/api/drive/files/" + file.id + "/open-with";
  expect(await (await call(open, owner)).json()).toEqual([]);
  await install(db, { orgId: actor.workspace, appId: app.appId, declared: manifest.auth.scopes, by: actor.person });
  const eligible = await call(open, owner);
  expect(eligible.status).toBe(200);
  const declaration = manifest.fileActions.run[0]!;
  expect(await eligible.json()).toMatchObject([{ app: manifest.id, action: "evidence", label: declaration.label, url: declaration.url }]);
  const token = await appToken({
    issuer: ISSUER,
    clientId: app.clientId,
    clientSecret: app.clientSecret!,
    org: actor.workspace,
    resource: DRIVE_AUDIENCE,
    scopes: ["drive:app"],
    fetch,
  });
  const port = httpDrive({
    baseUrl: "https://files.test",
    fetch: api,
    tokenFor: async (org) => {
      expect(org).toBe(actor.workspace);
      return token.access_token;
    },
  });
  expect((await port.file(actor.workspace, file.id)).ok).toBe(false);
  const drive = fakeDrive();
  drive.port = port;
  const candor = await world({ drive });
  const manager = browser(candor);
  expect((await manager.signIn({ name: "Files reviewer", sub: actor.person, org: actor.workspace, role: "owner" })).status).toBe(303);
  const original = () => candor.rows("SELECT drive_urn,drive_version_id,tier FROM evidence");
  expect(original()).toEqual([]);
  const title = "Reviewed meeting notes";
  let urn = "",
    version = "",
    receipt = "";
  if (process.env.FILES_APP_BROWSER === "1") {
    const { chromium } = await import("playwright-core");
    const { receivingSite } = await import("./files-loopback.js");
    const site = await receivingSite(manifest.homepage, async (req) => candor.app.request(req));
    const runtime = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: site.args }).catch((err) => {
      site.close();
      throw err;
    });
    try {
      const ctx = await runtime.newContext({ serviceWorkers: "block", viewport: { width: 1320, height: 900 }, reducedMotion: "reduce" });
      ctx.setDefaultTimeout(15000);
      await ctx.addCookies(
        [...manager.jar].map(([name, value]) => ({
          name,
          value,
          url: manifest.homepage,
          secure: true,
          httpOnly: true,
          sameSite: "Lax" as const,
        })),
      );
      const errors: string[] = [],
        offsite: string[] = [],
        delivered: string[] = [];
      ctx.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
      const assets = new URL("../../apps/web/dist/", import.meta.url);
      await ctx.route("**/*", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const isWeb = url.origin === home;
        if (!isWeb && url.origin !== manifest.homepage) {
          offsite.push(url.origin);
          return route.abort();
        }
        if (isWeb && !url.pathname.startsWith("/api/")) {
          let path = url.pathname;
          if (path === "/files") path = "/index.html";
          if (!/^\/(?:index\.html|admetos\.webmanifest|theme-init\.js|brand-mark-96\.png|favicon\.svg|assets\/[a-zA-Z0-9_.-]+)$/.test(path))
            return route.fulfill({ status: 404 });
          return route.fulfill({ path: new URL(path.slice(1), assets).pathname });
        }
        if (!isWeb) {
          if (url.pathname.startsWith("/app/")) delivered.push(req.url());
          return route.continue();
        }
        const headers = new Headers(req.headers());
        headers.set("cookie", owner);
        headers.set("cf-connecting-ip", "198.51.100.9");
        const body = req.postDataBuffer();
        if (body) headers.set("content-length", String(body.length));
        const input = new Request(req.url(), { method: req.method(), headers, ...(body ? { body: new Uint8Array(body) } : {}) });
        const response = await apiWeb(input);
        const out = Object.fromEntries(response.headers);
        delete out["content-encoding"];
        delete out["content-length"];
        delete out["set-cookie"];
        return route.fulfill({ status: response.status, headers: out, body: Buffer.from(await response.arrayBuffer()) });
      });
      const page = await ctx.newPage();
      const capture = async (p: typeof page, name: string) => {
        if (process.env.FILES_CAPTURE_DIR) await p.screenshot({ path: process.env.FILES_CAPTURE_DIR + "/candor-" + name + ".png" });
      };
      const filePath = home + "/files?" + new URLSearchParams({ item: "urn:admetos:drive:file:" + file.id, space: "private" });
      await page.goto(filePath);
      try {
        const choose = async () => {
          await page.getByRole("button", { name: "Open with", exact: true }).click();
          await page.getByRole("menuitem", { name: "Prepare evidence · candor", exact: true }).click();
          await page.getByText("Send an independent copy", { exact: true }).waitFor();
        };
        await choose();
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        expect(delivered).toEqual([]);
        await choose();
        await page.getByRole("button", { name: "Send copy and open", exact: true, disabled: false }).waitFor();
        await capture(page, "review");
        const [receiver] = await Promise.all([
          page.waitForEvent("popup"),
          page.getByRole("button", { name: "Send copy and open", exact: true }).click(),
        ]);
        await receiver.waitForURL(manifest.homepage + "/app/evidence/copied?*");
        const link = new URL(receiver.url());
        receipt = link.searchParams.get("admetosCopy")!;
        expect(link.searchParams.size).toBe(1);
        expect(await receiver.evaluate(() => window.opener === null)).toBe(true);
        expect(receipt).toMatch(/^fcr_[A-Za-z0-9]{24}$/);
        expect(delivered).toEqual([link.href]);
        const details = await receiver.locator("body").innerText();
        expect(details).toContain("Review the title");
        expect(details).not.toContain(file.id);
        await capture(receiver, "draft");
        expect(original()).toEqual([]);
        urn = await receiver.locator("input[name=driveUrn]").inputValue();
        version = await receiver.locator("input[name=selectedVersion]").inputValue();
        await receiver.locator("input[name=title]").fill(title);
        const [save] = await Promise.all([
          receiver.waitForResponse((r) => r.request().method() === "POST"),
          receiver.getByRole("button", { name: "Add as evidence", exact: true }).click(),
        ]);
        expect(save.status(), (await receiver.locator("body").innerText()).slice(-500)).toBe(303);
        await receiver.waitForURL(manifest.homepage + "/app/evidence/*?done=evidence_added");
        await capture(receiver, "saved");
        await receiver.close();
        await page.bringToFront();
        expect(page.url()).toBe(filePath);
        await page.getByText("minutes.txt", { exact: true }).first().waitFor();
        expect(errors).toEqual([]);
        expect(site.sites).toEqual(["same-origin"]);
        expect(site.errors).toEqual([]);
        expect(offsite).toEqual([]);
      } catch (error) {
        console.error(errors, offsite, (await page.locator("body").innerText()).slice(-600));
        for (const [i, tab] of ctx.pages().entries()) await capture(tab, "problem" + i);
        throw error;
      }
    } finally {
      site.close();
      await runtime.close();
    }
  } else {
    const input = { actor, app: manifest.id, origin: manifest.homepage, action: declaration.id, file: file.id, version: file.versionId };
    const command = "/api/drive/actions";
    expect((await call(command, member, { ...input, op: "reviewFileAction" })).ok).toBe(false);
    const review = (await (
      await call(command, owner, { ...input, op: "reviewFileAction" })
    ).json()) as ViewerToolReplies["reviewFileAction"];
    const approved = await call(command, owner, { ...input, op: "sendFileCopy", expires: review.expires, proof: review.proof });
    expect(approved.status).toBe(200);
    const delivered = (await approved.json()) as ViewerToolReplies["sendFileCopy"];
    receipt = delivered.receipt;
    const draft = await manager.get(delivered.url);
    expect(draft.text).toContain("Review the title");
    expect(original()).toEqual([]);
    urn = draft.text.match(/name="driveUrn" value="([^"]+)"/)![1]!;
    version = draft.text.match(/name="selectedVersion" value="([^"]+)"/)![1]!;
    expect((await manager.post("/app/evidence/add", { title, tier: "nda", driveUrn: urn, selectedVersion: version })).status).toBe(303);
  }
  expect(urn).toMatch(/^urn:admetos:drive:file:fil_/);
  expect(urn).not.toContain(file.id);
  expect(version).not.toBe(file.versionId);
  expect(original()).toEqual([{ drive_urn: urn, drive_version_id: version, tier: "nda" }]);
  expect((await port.receivedCopy!(actor.workspace, "usr_someoneElse", receipt)).ok).toBe(false);
  accounts.sqlite.prepare('UPDATE "appInstallation" SET status=? WHERE appId=?').run("removed", app.appId);
  expect((await port.receivedCopy!(actor.workspace, actor.person, receipt)).ok).toBe(false);
  expect(await (await call(open, owner)).json()).toEqual([]);
}
