import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { canonicalJson } from "@admetos/contracts";
import { describe, expect, it } from "vitest";
import {
  Browser,
  ISSUER,
  location,
  operatorBrowser,
  org,
  person,
  setup,
  textById,
  cheapPasswordHasher,
} from "./helpers.js";
import { pogglePath } from "../src/poggle-service.js";

const origin = "https://poggle.admetos.si";
const reviewPath = "/operator/apps/review";
const registerPath = "/operator/apps";
function release() {
  return {
    manifestVersion: 1,
    id: "poggle",
    name: "Poggle",
    description: "Synthetic Poggle service",
    homepage: origin,
    publisher: { name: "Admetos", url: "https://admetos.si", firstParty: true },
    auth: {
      redirectUris: [origin + "/auth/callback"],
      postLogoutRedirectUris: [origin + "/"],
      scopes: ["openid", "offline_access", "org:read", "context:read", "context:write", "events:read", "events:publish"],
      agents: { scopes: ["context:read", "context:write"] },
    },
    events: {
      publishes: [{ type: "com.admetos.poggle.verification.passed" }, { type: "com.admetos.poggle.verification.failed" }],
    },
    mcp: {
      url: origin + "/api/mcp",
      tools: [
        { name: "view", effect: "read", output: "untrusted" },
        {
          name: "verify",
          effect: "write",
          output: "untrusted",
          irreversible: true,
          cardinality: { records: 1 },
          compensation: "none",
        },
      ],
    },
    objects: ["project", "task", "note", "proposal", "run"].map((kind) => ({
      kind,
      is: kind === "note" ? "document" : kind === "run" ? "run" : "work",
      url: origin + "/app/" + kind + "/{id}",
    })),
  };
}
type Product = ReturnType<typeof release>;
function fingerprint(value: unknown) {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
function fields(page: string) {
  const data = Object.fromEntries(
    Array.from(page.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g), (m) => [m[1]!, m[2]!]),
  );
  return data as Record<string, string>;
}
async function prepare(first = release()) {
  let product = first;
  const fetches: string[] = [];
  const env = await setup({
    passwordHasher: cheapPasswordHasher,
    manifestFetcher: {
      resolve: async (host) => (host === "poggle.admetos.si" ? ["93.184.216.34"] : []),
      fetch: (async (url: RequestInfo | URL, opts?: RequestInit) => {
        expect(opts?.redirect).toBe("manual");
        fetches.push(String(url));
        expect(String(url)).toBe(origin + "/.well-known/admetos-app.json");
        return Response.json(product);
      }) as typeof fetch,
    },
  });
  const operator = await operatorBrowser(env);
  const count = (table: "oauthClient" | "appInstallation") =>
    (env.sqlite.prepare("SELECT count(*) n FROM " + table).get() as { n: number }).n;
  const pin = fingerprint(first);
  const path = pogglePath + "&pin=" + pin;
  const review = async (key = pin) => {
    const r = await operator.post(reviewPath, { guided: "poggle", pin: key });
    const page = await r.text();
    expect(r.status, page.slice(-460)).toBe(200);
    return page;
  };
  return {
    env,
    operator,
    pin,
    path,
    review,
    fetches,
    count,
    change: (next: Product) => {
      product = next;
    },
  };
}

async function checkRegistration(input: Product) {
  const { operator, env, path, pin, review, fetches, count } = await prepare(input);
  try {
    const page = await operator.fetch(path);
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toContain("no-store");
    const body = await page.text();
    expect(textById(body, "manifest-fingerprint")).toBe(pin);
    expect(body).toContain("Review live manifest");
    expect(body).not.toContain("client-secret");
    expect(fetches).toHaveLength(0);
    const proposal = await review();
    expect(proposal).toContain("Register Poggle");
    expect(proposal).toContain("Irreversible");
    expect(proposal).toContain("events:read");
    expect(proposal).not.toContain('name="rotate"');
    expect(proposal).not.toContain('name="manifest"');
    expect(count("oauthClient")).toBe(0);
    const data = { ...fields(proposal), confirmed: "yes" };
    const done = await operator.post(registerPath, data);
    expect(done.status).toBe(200);
    expect(done.headers.get("cache-control")).toContain("no-store");
    const result = await done.text();
    expect(result).toContain("POGGLE_CLIENT_SECRET");
    expect(result).not.toContain("<script");
    expect(done.headers.get("content-security-policy")).toContain("script-src 'none'");
    // The console has a same-origin logout form. Preserve its Origin header
    // but never forward a review URL or approval in a referrer.
    expect(done.headers.get("referrer-policy")).toBe("strict-origin");
    expect(textById(result, "client-secret")).toBeTruthy();
    expect(fetches).toHaveLength(2);
    expect(count("oauthClient")).toBe(1);
    expect(count("appInstallation")).toBe(0);
    const next = await review();
    expect(next).toContain("matches the manifest");
    expect(next).not.toContain('name="approval"');
    expect(next).not.toContain(textById(result, "client-secret")!);
    expect((await operator.post(registerPath, data)).status).toBe(409);
    expect(count("oauthClient")).toBe(1);
    expect(count("appInstallation")).toBe(0);
  } finally {
    env.sqlite.close();
  }
}

describe("Poggle service registration", () => {
  it("compares the live manifest twice and leaves workspace access and browser login separate", () =>
    checkRegistration(release()));
  it.skipIf(!process.env.POGGLE_MANIFEST_JSON)("accepts the Poggle build under review", async () => {
    await checkRegistration(JSON.parse(readFileSync(process.env.POGGLE_MANIFEST_JSON!, "utf8")));
  });
  it("keeps the review with the authorized operator and carries the fingerprint through sign-in", async () => {
    const { env, path, operator, fetches, count } = await prepare();
    try {
      const r = await new Browser(env).fetch(path);
      expect(location(r)).toBe(ISSUER + "/login?next=" + encodeURIComponent(path));
      const viewer = await person(env, "member@example.com");
      expect((await viewer.browser.fetch(path)).status).toBe(404);
      expect((await viewer.browser.post(reviewPath, { guided: "poggle" })).status).toBe(404);
      const directory = await (await operator.fetch("/operator/apps/sign-in")).text();
      expect(directory).toContain(pogglePath);
      expect(directory).not.toContain("Restore database access");
      expect(directory).not.toContain("?app=poggle");
      expect((await operator.fetch(pogglePath + "&pin=bad")).status).toBe(400);
      expect(fetches).toHaveLength(0);
      expect(count("oauthClient")).toBe(0);
    } finally {
      env.sqlite.close();
    }
  });
  it("stops when the wire file, approval or requested scope changes", async () => {
    const { env, operator, fetches, change, review, count, pin } = await prepare();
    try {
      const userInput = { guided: "poggle", pin };
      const post = async (f: Record<string, string>) => (await operator.post(registerPath, f)).status;
      for (const extra of [{ origin }, { manifest: "{}" }] as Record<string, string>[]) {
        expect((await operator.post(reviewPath, { ...userInput, ...extra })).status).toBe(400);
      }
      expect(fetches).toHaveLength(0);
      const form = fields(await review());
      expect(await post(form)).toBe(400);
      const data = { ...form, confirmed: "yes" };
      for (const update of [{ rotate: "true" }, { move: "true" }, { manifest: "{}" }, { until: "1" }] as Record<
        string,
        string
      >[]) {
        expect(await post({ ...data, ...update })).toBe(400);
      }
      expect(await post({ ...data, approval: "changed" })).toBe(409);
      const v2 = release();
      v2.description = "New revision";
      change(v2);
      expect((await operator.post(reviewPath, userInput)).status).toBe(409);
      expect(await post(data)).toBe(409);
      expect(await post({ ...data, pin: fingerprint(v2) })).toBe(409);
      const more = release();
      more.auth.scopes.push("email");
      change(more);
      expect((await operator.post(reviewPath, { guided: "poggle" })).status).toBe(409);
      expect(count("oauthClient")).toBe(0);
    } finally {
      env.sqlite.close();
    }
  });
  it("shows tool changes, keeps the registered secret and requires a new review after an edit", async () => {
    const { env, operator, change, review, count } = await prepare();
    try {
      const post = (page: string) => operator.post(registerPath, { ...fields(page), confirmed: "yes" });
      expect((await post(await review())).status).toBe(200);
      const newer = release();
      newer.mcp.tools.push({ name: "guide", effect: "read", output: "untrusted" });
      change(newer);
      const delta = await review(fingerprint(newer));
      expect(delta).toContain("Update Poggle");
      expect(delta).toContain("Tool policies");
      expect(delta).toContain("added");
      env.sqlite.prepare("UPDATE oauthClient SET scopes='[]' WHERE softwareId='poggle'").run();
      expect((await post(delta)).status).toBe(409);
      const updated = await post(await review(fingerprint(newer)));
      expect(updated.status).toBe(200);
      expect(textById(await updated.text(), "client-secret")).toBeUndefined();
      expect(await review(fingerprint(newer))).toContain("matches the manifest");
      env.sqlite.prepare("UPDATE oauthClient SET disabled=1 WHERE softwareId='poggle'").run();
      expect((await operator.fetch(pogglePath)).status).toBe(409);
      expect((await operator.post(reviewPath, { guided: "poggle" })).status).toBe(409);
      expect(count("oauthClient")).toBe(1);
      expect(count("appInstallation")).toBe(0);
    } finally {
      env.sqlite.close();
    }
  });
  it("offers service access only to workspace managers and the review only to operators", async () => {
    const { env, operator } = await prepare();
    try {
      const { slug, owner, member } = await org(env, "review-team");
      const url = "/dashboard/products/poggle?org=" + slug;
      const admin = await (await owner.browser.fetch(url)).text();
      const regular = await (await member.browser.fetch(url)).text();
      expect(admin).toContain("Check service access");
      expect(admin).toContain("Plan a mixed fleet");
      expect(admin).not.toContain("Review Poggle service");
      expect(regular).not.toContain("Check service access");
      expect(regular).toContain("Plan a mixed fleet");
      expect(regular).not.toContain("Review Poggle service");
      expect(await (await operator.fetch("/dashboard/products/poggle")).text()).toContain("Review Poggle service");
    } finally {
      env.sqlite.close();
    }
  });
});
