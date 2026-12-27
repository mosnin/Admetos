import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { mockIssuer, orgClaim } from "@admetos/conformance";
import { DRIVE_APP_SCOPE, DRIVE_AUDIENCE, DRIVE_PART_BYTES } from "@admetos/contracts";
import { migrateDrive } from "../../apps/drive/test/sdk-d1.js";

it("keeps an empty, ordinary and multipart file intact between two native Workers using D1 and R2", async () => {
  const product = "product-files",
    drive = "private-drive",
    org = "org_local001";
  const issuer = await mockIssuer("https://issuer.example.org");
  const token = await issuer.accessToken({
    audience: DRIVE_AUDIENCE,
    scope: DRIVE_APP_SCOPE,
    clientId: "notes",
    sub: "notes",
    org: { ...orgClaim(org, "admin"), role: "app" },
  });
  async function manifest(source: string, external: string[] = []) {
    const built = await build({
      entryPoints: ["test/" + source + ".worker.ts"],
      bundle: true,
      platform: "browser",
      target: "es2022",
      format: "esm",
      write: false,
      external,
    });
    return {
      mainModule: "main.js",
      modulesRoot: new URL(".", import.meta.url).pathname,
      modules: {
        "main.js": { type: "esm" as const, contents: built.outputFiles[0]!.text },
      },
    };
  }
  const mf = new Miniflare({
    cf: false,
    logRequests: false,
    enableDevRegistry: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: product,
          compatibilityDate: "2026-12-01",
          manifest: await manifest("sdk-attachments"),
          env: {
            DRIVE: { type: "worker", worker: drive },
            TOKEN: { type: "text", value: token },
            ORG: { type: "text", value: org },
          },
        },
      },
      {
        config: {
          name: drive,
          compatibilityDate: "2026-12-01",
          compatibilityFlags: ["nodejs_compat", "fetch_redirect_error"],
          manifest: await manifest("sdk-drive", ["node:*"]),
          env: {
            ISSUER: { type: "text", value: issuer.issuer },
            KEYS: { type: "text", value: JSON.stringify(issuer.publicJwks) },
            DB: { type: "d1", id: "00000000-0000-4000-8000-000000000012" },
            FILES: { type: "r2", name: "attachments" },
          },
        },
      },
    ],
  });
  try {
    const db = (await mf.getD1Database("DB", drive)) as unknown as D1Database;
    await migrateDrive(db);
    for (const size of [0, 39, DRIVE_PART_BYTES + 1]) {
      const reply = await mf.dispatchFetch("https://product.example.org/" + size);
      const result = (await reply.json()) as { events: [string, number, string | null][] };
      expect(result).toMatchObject({ count: size, scan: "clean" });
      expect(result.events.filter(([m]) => m === "PUT")).toHaveLength(size > DRIVE_PART_BYTES ? 2 : 1);
      expect(result.events.every(([, code]) => code >= 200 && code < 300)).toBe(true);
    }
    expect(await db.prepare("SELECT COUNT(*) AS n FROM file_version").first("n")).toBe(3);
    expect(await db.prepare("SELECT SUM(reserved_bytes) AS n FROM org_usage").first("n")).toBe(0);
  } finally {
    await mf.dispose();
  }
}, 60_000);
