import { readdirSync, readFileSync, statSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { DRIVE_TOKEN, httpDrive } from "../src/drive.js";

/**
 * ADR 0078 decision 4, as tests: Candor's Worker has no R2 binding, its
 * source never calls Drive's `share()` (nor makes a link, a share or a file
 * request), its Drive token carries `drive:app` alone, and bytes leave Drive
 * only through a signed URL that is checked and fetched inside the Worker.
 */

const SRC = new URL("../src/", import.meta.url);
const wrangler = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");

function sources(dir: URL = SRC): { path: string; code: string }[] {
  const out: { path: string; code: string }[] = [];
  for (const name of readdirSync(dir)) {
    const url = new URL(name, dir);
    if (statSync(url).isDirectory()) out.push(...sources(new URL(`${name}/`, dir)));
    else if (name.endsWith(".ts")) out.push({ path: url.pathname, code: readFileSync(url, "utf8") });
  }
  return out;
}

/**
 * The code without its comments, so a comment that says "never share()" is not mistaken for a call. TypeScript's
 * own printer drops them: a regular expression would also take a string such as "/:slug/*" for the start of a
 * comment and hide the real code after it.
 */
const printer = ts.createPrinter({ removeComments: true });
function code(text: string): string {
  return printer.printFile(ts.createSourceFile("scan.ts", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS));
}

describe("the comment stripper", () => {
  it("keeps code that follows a string containing a comment opener", () => {
    const src = 'app.use("/:slug/*", h);\ndrive.share(file);\n// share( in a comment\nconst x = "*/";\n/* share( in a block */\n';
    const out = code(src);
    expect(out).toMatch(/drive\.share\(file\)/);
    expect(out).not.toMatch(/in a comment|in a block/);
  });

  it("scans every line of the portal's middleware", () => {
    const portal = readFileSync(new URL("../src/portal.ts", import.meta.url), "utf8");
    expect(code(portal)).toContain('app.use("/:slug/*"');
    expect(code(portal)).toContain("sameOrigin(c.req.raw, deps.publicUrl)");
  });
});

describe("no second byte store", () => {
  it("binds no R2 bucket in any environment, and the source names no R2 type", () => {
    const toml = wrangler.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    expect(toml).not.toMatch(/r2_buckets|R2_|bucket_name/);
    expect(toml).toMatch(/\[\[d1_databases\]\]/);
    for (const s of sources()) expect(code(s.code), s.path).not.toMatch(/R2Bucket|R2Object|\.put\(\s*key/);
  });
});

describe("no Drive share (decision 4)", () => {
  it("calls no share, link or file-request API anywhere in src", () => {
    const forbidden = [/\bshare\s*\(/i, /\bshare_file\b/, /\bunshare/i, /\bshareFile\b/, /\/shares?\b/, /\blinkUrl\b/, /["'`]\/l\//, /["'`]\/r\//, /\/requests\b/, /\bgranteeKind\b/];
    const scanned = sources();
    expect(scanned.length).toBeGreaterThan(10);
    for (const s of scanned) for (const re of forbidden) expect(code(s.code), `${s.path} matches ${re}`).not.toMatch(re);
  });

  it("gives the Drive port no way to share, and its token only drive:app", () => {
    const port = httpDrive({ baseUrl: "https://drive.test", tokenFor: async () => "t", fetch: (async () => new Response(null, { status: 404 })) as typeof fetch });
    expect(Object.keys(port).sort()).toEqual(["file", "read", "receivedCopy", "remove", "startUpload", "upload"]);
    expect(DRIVE_TOKEN).toEqual({ audience: "urn:admetos:app:drive", scopes: ["drive:app"] });
  });

  it("reaches only the upload, file, copy receipt, signed-URL and trash routes of Drive", async () => {
    const seen: string[] = [];
    const fileId = "fil_0000000000000000abcd";
    const version = "ver_0000000000000000abcd";
    const file = { id: fileId, urn: `urn:admetos:drive:file:${fileId}`, orgId: "org_a", space: { kind: "app", appId: "candor" }, folderId: null, name: "r.pdf", mediaType: "application/pdf", bytes: 3, sha256: "a".repeat(64), version: 1, versionId: version, scan: "clean", trashedAt: null, createdBy: { type: "app", id: "candor" }, createdAt: "2026-12-19T00:00:00.000Z", updatedAt: "2026-12-19T00:00:00.000Z", excerpt: null };
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(input));
      seen.push(`${init?.method ?? "GET"} ${u.pathname}`);
      if (u.pathname === "/v1/received-files") {
        expect(u.search).toBe("");
        expect(JSON.parse(String(init?.body))).toEqual({receipt:"fcr_"+"a".repeat(24),person:"usr_owner",action:"evidence"});
        return Response.json({id:fileId,versionId:version});
      }
      if (u.pathname === "/v1/uploads") return Response.json({ uploadId: "upl_1", url: "https://drive.test/v1/uploads/upl_00000000000000000001", token: `dut_${"a".repeat(32)}`, partBytes: 2, parts: 2, expiresAt: "2026-12-20T00:00:00.000Z" }, { status: 201 });
      if (u.pathname.endsWith("/complete")) return Response.json(file);
      if (u.pathname.includes("/parts/")) return Response.json({ ok: true });
      if (u.pathname === `/v1/files/${fileId}/url`) return Response.json({ url: `https://drive.test/c/${fileId}/${version}?exp=1&d=i&sig=s`, expiresAt: "x" });
      if (u.pathname === `/v1/files/${fileId}` && init?.method === "DELETE") return new Response(null, { status: 204 });
      if (u.pathname === `/v1/files/${fileId}`) return Response.json({ file, versions: [], shares: [] });
      if (u.pathname.startsWith("/c/")) return new Response("abc", { headers: { "content-type": "application/pdf", "content-length": "3" } });
      return new Response(null, { status: 404 });
    }) as typeof fetch;
    const port = httpDrive({ baseUrl: "https://drive.test", tokenFor: async () => "t", fetch: fetcher });
    expect((await port.upload("org_a", { name: "r.pdf", data: new Uint8Array([1, 2, 3]) })).ok).toBe(true);
    expect((await port.file("org_a", fileId)).ok).toBe(true);
    expect((await port.receivedCopy!("org_a","usr_owner","fcr_"+"a".repeat(24))).ok).toBe(true);
    const read = await port.read("org_a", fileId, version);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(await new Response(read.value.body).text()).toBe("abc");
      // What the caller gets holds no URL: the signed one stays inside this call.
      expect(Object.keys(read.value).sort()).toEqual(["body", "bytes", "mediaType", "versionId"]);
    }
    expect((await port.remove("org_a", fileId, true)).ok).toBe(true);
    for (const s of seen) expect(s).toMatch(/^(POST \/v1\/received-files|POST \/v1\/uploads|PUT \/v1\/uploads\/upl_\w+\/parts\/\d|POST \/v1\/uploads\/upl_\w+\/complete|GET \/v1\/files\/fil_\w+|POST \/v1\/files\/fil_\w+\/url|GET \/c\/fil_\w+\/ver_\w+|DELETE \/v1\/files\/fil_\w+)$/);
    expect(seen.some((s) => /share|\/l\/|\/r\//.test(s))).toBe(false);
  });

  it("refuses a signed URL on another origin, for another file, or for a newer version than confirmed", async () => {
    const fileId = "fil_0000000000000000abcd";
    const v1 = "ver_0000000000000000aaaa";
    const fetched: string[] = [];
    const answer = (url: string) =>
      httpDrive({
        baseUrl: "https://drive.test",
        tokenFor: async () => "t",
        fetch: (async (input: RequestInfo | URL) => {
          const u = String(input);
          if (u.endsWith("/url")) return Response.json({ url });
          fetched.push(u);
          return new Response("bytes");
        }) as typeof fetch,
      });
    expect(await answer(`https://evil.test/c/${fileId}/${v1}?sig=x`).read("org_a", fileId, v1)).toMatchObject({ ok: false, code: "unavailable" });
    expect(await answer(`https://drive.test/c/fil_0000000000000000ffff/${v1}?sig=x`).read("org_a", fileId, v1)).toMatchObject({ ok: false, code: "unavailable" });
    expect(await answer(`https://drive.test/c/${fileId}/ver_0000000000000000bbbb?sig=x`).read("org_a", fileId, v1)).toMatchObject({ ok: false, code: "conflict" });
    expect(fetched).toEqual([]);
  });

  it("refuses an upload ticket that names another origin, and sends no bytes there", async () => {
    const sent: string[] = [];
    const port = httpDrive({
      baseUrl: "https://drive.test",
      tokenFor: async () => "t",
      fetch: (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.endsWith("/v1/uploads")) return Response.json({ uploadId: "upl_1", url: "https://evil.test/v1/uploads/upl_1", token: `dut_${"a".repeat(32)}`, partBytes: 8, parts: 1, expiresAt: "x" }, { status: 201 });
        sent.push(u);
        return Response.json({});
      }) as typeof fetch,
    });
    expect((await port.upload("org_a", { name: "r.pdf", data: new Uint8Array([1]) })).ok).toBe(false);
    expect(sent).toEqual([]);
  });
});
