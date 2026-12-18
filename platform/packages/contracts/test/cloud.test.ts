import { readdirSync, readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CLOUDFLARE_LIMITS, cloudResourceName, DRIVE_MAX_FILE_BYTES, DRIVE_PART_BYTES, keyBelongsTo, tenantPrefix, wranglerProblems } from "../src/index.js";

const apps = new URL("../../../apps/", import.meta.url);

describe("Admetos Cloud conventions (ADR 0052)", () => {
  it("names resources per environment, production bare", () => {
    expect(cloudResourceName("drive")).toBe("admetos-drive");
    expect(cloudResourceName("drive", "preview")).toBe("admetos-drive-preview");
    expect(() => cloudResourceName("Drive!")).toThrow();
  });

  it("keeps a workspace's keys under its own prefix", () => {
    expect(tenantPrefix("org_acme0001")).toBe("o/org_acme0001/");
    expect(keyBelongsTo("o/org_acme0001/fil_x/ver_y", "org_acme0001")).toBe(true);
    expect(keyBelongsTo("o/org_acme00012/fil_x", "org_acme0001")).toBe(false);
    expect(keyBelongsTo("o/org_acme0001/../org_other/x", "org_acme0001")).toBe(false);
  });

  it("holds every Worker in the repository to its name, its secrets and its environments", () => {
    const found = readdirSync(apps).filter((a) => existsSync(new URL(`${a}/wrangler.toml`, apps)));
    expect(found.length).toBeGreaterThan(5);
    for (const a of found) expect({ app: a, problems: wranglerProblems(readFileSync(new URL(`${a}/wrangler.toml`, apps), "utf8")) }).toEqual({ app: a, problems: [] });
  });

  it("finds the mistakes it is for", () => {
    const bad = `name = "drive"\n[vars]\nSTRIPE_SECRET_KEY = "sk_live_x"\n[env.staging]\nname = "x"\n[env.preview]\nd1_databases = [{ binding = "DB", database_name = "admetos-drive" }]\n`;
    expect(wranglerProblems(bad)).toEqual(['name "drive" is not admetos-<service>', "no compatibility_date", "no fetch_redirect_error compatibility flag", "STRIPE_SECRET_KEY is a secret written as a value", "env.staging is not one of dev, preview, production"]);
    const crossed = `name = "admetos-drive"\ncompatibility_date = "2026-12-01"\ncompatibility_flags = ["nodejs_compat", "fetch_redirect_error"]\n[env.preview]\nd1_databases = [{ binding = "DB", database_name = "admetos-drive" }]\n`;
    expect(wranglerProblems(crossed)).toEqual(['env.preview binds "admetos-drive", not its own "admetos-drive-preview"']);
  });

  it("sizes Drive's parts inside R2's and the smallest zone's limits", () => {
    expect(DRIVE_PART_BYTES).toBeGreaterThanOrEqual(CLOUDFLARE_LIMITS.r2.partMinBytes);
    expect(DRIVE_PART_BYTES).toBeLessThan(CLOUDFLARE_LIMITS.requestBodyBytes.free);
    expect(Math.ceil(DRIVE_MAX_FILE_BYTES / DRIVE_PART_BYTES)).toBeLessThanOrEqual(CLOUDFLARE_LIMITS.r2.parts);
    expect(DRIVE_MAX_FILE_BYTES).toBeLessThanOrEqual(CLOUDFLARE_LIMITS.r2.objectBytes);
  });
});
