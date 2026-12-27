import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { mockIssuer, orgClaim } from "@admetos/conformance";
import { DRIVE_APP_SCOPE, DRIVE_AUDIENCE, DRIVE_PART_BYTES, DRIVE_MAX_FILE_BYTES } from "@admetos/contracts";
import { migrateDrive } from "../../apps/drive/test/sdk-d1.js";

// Set only for the separate, disk-intensive run on a developer machine.
const large = process.env.ADMETOS_DRIVE_EXTENT === "1";
it(
  "keeps files intact between two native Workers using D1 and R2",
  async () => {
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
              LARGE: { type: "text", value: large ? "1" : "0" },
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
      const sizes = large ? [DRIVE_MAX_FILE_BYTES] : [0, 39, DRIVE_PART_BYTES + 1];
      const runs = [];
      const start = performance.now();
      for (const size of sizes) {
        const reply = await mf.dispatchFetch("https://product.example.org/" + size);
        const result = (await reply.json()) as {
          events: [string, number, string | null][];
          error?: string;
          count: number;
          advances: number;
          digest: string;
          checksum: string;
          parts: number[];
          lost: string[];
        };
        const { count, events, advances, error, lost, digest, checksum, parts } = result;
        if (error) throw new Error(JSON.stringify({ size, error, advances, lost, count, last: events.slice(-4) }));
        expect(reply.status).toBe(200);
        expect(result).toMatchObject({ count: size, scan: "clean" });
        expect(events.every(([, code]) => code >= 200 && code < 300)).toBe(true);
        expect(events.at(-1)).toEqual(["GET", 200, String(size)]);
        const n = Math.max(1, Math.ceil(size / DRIVE_PART_BYTES));
        expect(parts).toEqual(Array.from({ length: n }, (_, i) => i + 1));
        expect(lost).toEqual(large ? ["PUT", "POST"] : []);
        const hash = createHash("sha256");
        for (let i = 1; i <= n; i++) {
          const data = Buffer.alloc(Math.min(size - (i - 1) * DRIVE_PART_BYTES, DRIVE_PART_BYTES), i % 251);
          if (data.length >= 4) data.writeUInt32BE(i);
          hash.update(data);
        }
        expect(digest).toBe(hash.digest("hex"));
        if (large) {
          expect(advances).toBe(41);
          expect(events).toHaveLength(689);
          const groups: { method: string; status: number; n: number }[] = [];
          for (const [method, status] of events) {
            const previous = groups.at(-1);
            if (previous && previous.method === method && previous.status === status) previous.n++;
            else groups.push({ method, status, n: 1 });
          }
          runs.push({ size, responses: events.length, advances, parts: parts.length, lost, count, digest, checksum, groups });
        }
      }
      const state = {
        versions: await db.prepare("SELECT COUNT(*) AS n FROM file_version").first("n"),
        files: await db.prepare("SELECT COUNT(*) AS n FROM file").first("n"),
        credited: await db.prepare("SELECT SUM(used_bytes) AS n FROM org_usage").first("n"),
        reserved: await db.prepare("SELECT SUM(reserved_bytes) AS n FROM org_usage").first("n"),
        parts: await db.prepare("SELECT COUNT(*) AS n FROM upload_part").first("n"),
      };
      expect(state).toEqual({
        versions: sizes.length,
        files: sizes.length,
        credited: sizes.reduce((a, b) => a + b, 0),
        reserved: 0,
        parts: 0,
      });
      if (large && process.env.ADMETOS_DRIVE_RECEIPT) {
        const report = {
          node: process.version,
          platform: process.platform,
          elapsedMs: Math.round(performance.now() - start),
          runs,
          state,
        };
        writeFileSync(process.env.ADMETOS_DRIVE_RECEIPT, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
      }
    } finally {
      await mf.dispose();
    }
  },
  large ? 600_000 : 60_000
);
