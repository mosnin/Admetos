import { describe, expect, it } from "vitest";
import { Browser, cheapPasswordHasher, ISSUER, location, person, setup } from "./helpers.js";

describe("native dashboard", () => {
  it("sends visitors back to the overview and uses one private shell", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const visitor = new Browser(env);
    expect(location(await visitor.fetch("/dashboard"))).toBe(ISSUER + "/login?next=%2Fdashboard");
    const user = await person(env,"owner@example.com");
    const page = await user.browser.fetch("/dashboard");
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(page.headers.get("content-security-policy")).toContain("form-action 'self'");
    const html = await page.text();
    for (const text of ["Overview","Workspaces","Connected apps","Active agents","Create a shared workspace","/assets/platform.css","/mcp-keys"]) expect(html).toContain(text);
    expect(html).not.toContain('href="/admin"');
    expect(await (await user.browser.fetch("/")).text()).toContain('href="/dashboard"');
    env.config.PLATFORM_OWNER_IDS = user.id;
    expect(await (await user.browser.fetch("/dashboard")).text()).toContain('href="/admin"');
    expect(await (await user.browser.fetch("/admin")).text()).toContain("/assets/platform.css");
    expect((await user.browser.fetch("/assets/geist-latin.woff2")).headers.get("content-type")).toBe("font/woff2");
    expect(await (await user.browser.fetch("/assets/platform.css")).text()).toContain("prefers-color-scheme");
  });

  it("counts only active apps and agents within memberships, ignoring another team's data", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const viewer = await person(env, "owner@example.com");
    const other = await person(env, "outsider@example.com");
    const db = env.sqlite;
    for (const who of [viewer,other]) {
      const name = who === viewer ? "Team One" : "Hidden Team";
      const team = await env.auth.api.createOrganization({ headers: who.headers, body: { name, slug: name.toLowerCase().replace(" ","") } });
      for (const status of ["active", "removed"]) {
        const id = team!.id + status;
        db.prepare("insert into appInstallation(id,organizationId,appId,scopes,status,installedBy,createdAt,updatedAt) values(?,?,?,'[]',?,?,1,1)").run(id,team!.id,id,status,who.id);
        db.prepare("insert into agentPrincipal(id,organizationId,agentId,name,status,appId,createdAt,updatedAt) values(?,?,?,'Bot',?,?,1,1)").run(id,team!.id,id,status === "removed" ? "revoked" : "active",id);
      }
    }
    const html = await (await viewer.browser.fetch("/dashboard")).text();
    expect(html).toContain("Team One");
    expect(html).not.toContain("Hidden Team");
    expect(html).toContain("1 app · 1 agent");
    expect(html).not.toContain("Create a shared workspace");
    expect(html).toContain('href="/orgs/teamone/audit"');
  });

  it("creates a team, returns to its row, and preserves input after a duplicate handle", async () => {
    const env = await setup({ passwordHasher: cheapPasswordHasher });
    const { browser } = await person(env, "owner@example.com");
    expect(await (await browser.fetch("/dashboard/new")).text()).toContain('action="/orgs"');
    const fields = { name: "Example", slug: "example", from: "dashboard" };
    expect(location(await browser.post("/orgs",fields))).toBe(ISSUER + "/dashboard#workspaces");
    const failure = await browser.post("/orgs",{ ...fields, name: "A & B" });
    expect(failure.status).toBe(400);
    const html = await failure.text();
    expect(html).toContain('role="alert"');
    expect(html).toContain('value="A &amp; B"');
    expect(html).toContain('value="example"');
    expect(await (await browser.fetch("/dashboard")).text()).toContain('href="/orgs/example"');
  });
});
