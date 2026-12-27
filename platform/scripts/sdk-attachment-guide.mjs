// Compile and run three attachment examples against the private kit's installed declarations.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const resolveLocal = createRequire(join(root, "package.json")).resolve;
function module(name) {
  const path = resolveLocal(name);
  assert(path.startsWith(root + sep));
  return path;
}
const imported = (file) => import(pathToFileURL(file));
const temporary = mkdtempSync(join(tmpdir(), "attachment-guide-"));

try {
  const layout = ["../docs/sdk/v1/attachments.md", "../architecture/attachments.md"].map(
    (s) => new URL(s, import.meta.url)
  );
  const source = readFileSync(
    layout.find((u) => existsSync(u)),
    "utf8"
  );
  const modules = [...source.matchAll(/^\x60{3}ts\r?\n([\s\S]+?)^\x60{3}\r?$/gm)].map((m) => m[1]);
  assert.equal(modules.length, 3);
  const files = join(temporary, "src");
  mkdirSync(files);
  symlinkSync(join(root, "node_modules"), join(temporary, "node_modules"), "dir");
  writeFileSync(join(temporary, "package.json"), '{"private":true,"type":"module"}');
  copyFileSync(join(root, "tsconfig.json"), join(temporary, "tsconfig.json"));
  modules.forEach((block, i) => writeFileSync(join(files, i + ".ts"), block));
  execFileSync(process.execPath, [module("typescript/bin/tsc"), "-p", "."], { cwd: temporary, stdio: "inherit" });

  const output = (file) => imported(join(temporary, "dist", file + ".js"));
  const { filesFor } = await output("0");
  const { begin, next } = await output("1");
  const { download } = await output("2");

  const issuer = "https://issuer.example.org",
    drive = "https://drive.example.org";
  const orgId = "org_local001",
    appId = "reports",
    fileId = "fil_" + "f".repeat(24),
    versionId = "ver_" + "v".repeat(24);
  const urn = "urn:admetos:drive:file:" + fileId,
    uploadId = "upl_" + "p".repeat(24),
    token = "dut_" + "p".repeat(40);
  const path = "/v1/uploads/" + uploadId,
    name = "inspection.jpg";
  const now = new Date().toISOString(),
    exp = Math.trunc(Date.now() / 1000) + 300;
  const expiresAt = new Date(exp * 1000).toISOString();
  const content = "/c/" + fileId + "/" + versionId + "?exp=" + exp + "&d=i&sig=" + "1".repeat(64);
  const data = Uint8Array.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70, 0, 255, 217]);
  const sent = [];
  let record,
    stored,
    held = false,
    done = false,
    checks = 0,
    active = true;
  const grant = { installationId: "test", revision: 1 };
  const file = () => ({
    id: fileId,
    urn,
    orgId,
    space: { kind: "app", appId },
    folderId: null,
    name,
    mediaType: "image/jpeg",
    bytes: data.length,
    sha256: record.checksum,
    version: 1,
    versionId,
    scan: "clean",
    trashedAt: null,
    createdBy: { type: "app", id: appId },
    createdAt: now,
    updatedAt: now,
    excerpt: null,
  });
  const config = {
    issuer,
    drive,
    clientId: "local",
    clientSecret: "fixture",
    orgId,
    appId,
    installation: {
      grant,
      current: async (g) => {
        assert.deepEqual(g, grant);
        checks++;
        return active;
      },
    },
    fetch: async (input, init) => {
      const u = new URL(input),
        route = u.pathname;
      const headers = new Headers(init.headers);
      assert.equal(init.redirect, "manual");
      assert.equal(init.credentials, "omit");
      assert.equal(init.cache, "no-store");
      sent.push(init.method + " " + route);
      if (u.origin === issuer) {
        assert.equal(route, "/oauth2/token");
        assert.equal(init.method, "POST");
        assert.equal(headers.get("authorization"), "Basic " + btoa("local:fixture"));
        assert.deepEqual(Object.fromEntries(new URLSearchParams(init.body)), {
          grant_type: "client_credentials",
          org: orgId,
          resource: "urn:admetos:app:drive",
          scope: "drive:app",
        });
        return Response.json({
          access_token: "fixture-token",
          scope: "drive:app",
          token_type: "Bearer",
          expires_in: 300,
        });
      }
      assert.equal(u.origin, drive);
      if (route.startsWith("/c/")) {
        assert.equal(u.href, drive + content);
        assert(!headers.has("authorization") && done);
        return new Response(data, { headers: { "content-length": String(data.length), "content-type": "image/jpeg" } });
      }
      assert.equal(headers.get("authorization"), "Bearer " + (route.startsWith(path) ? token : "fixture-token"));
      if (route === "/v1/uploads") {
        assert.deepEqual(JSON.parse(init.body), { name, bytes: data.length });
        return Response.json(
          { url: drive + path, uploadId, token, partBytes: 8388608, parts: 1, expiresAt },
          { status: 201 }
        );
      }
      assert(stored);
      if (route === path)
        return Response.json({
          status: done ? "completed" : "open",
          parts: 1,
          received: held && !done ? [1] : [],
          ...(done ? { fileId, versionId } : {}),
          expiresAt,
        });
      if (route === path + "/parts/1") {
        assert.deepEqual(init.body, data);
        assert(!held);
        held = true;
        throw new Error("Accepted, then lost the response");
      }
      if (route === path + "/complete") {
        assert(!done && held);
        done = true;
        return Response.json(file());
      }
      assert(done);
      if (route === "/v1/files/" + fileId) return Response.json({ file: file() });
      assert.equal(route, "/v1/files/" + fileId + "/url");
      return Response.json({ url: drive + content, expiresAt });
    },
  };
  const client = filesFor(config);
  const prepared = await begin(client, data, async (value) => {
    stored = JSON.stringify(value);
  });
  record = JSON.parse(stored);
  assert(!held);
  await assert.rejects(next(client, record, prepared), (e) => e.sent && e.code === "unavailable");
  assert(held && !done);
  const fresh = filesFor(config);
  const seen = await fresh.inspect(record);
  assert.deepEqual(seen, { state: "open", missing: [], expiresAt });
  const completed = await next(fresh, record, prepared);
  assert.equal(completed.state, "completed");
  assert.equal(completed.file.versionId, versionId);
  assert(!JSON.stringify(completed).includes(token));
  const body = await download(fresh, completed.file, async (u, v) => u === urn && v === versionId);
  assert.deepEqual(new Uint8Array(await new Response(body).arrayBuffer()), data);
  let permits = 0;
  assert.equal(await download(fresh, completed.file, async () => ++permits === 1), null);
  assert.equal(permits, 2);
  assert.equal(sent.filter((s) => s.startsWith("PUT ")).length, 1);
  const before = sent.length;
  assert.equal(await download(fresh, completed.file, async () => false), null);
  active = false;
  await assert.rejects(fresh.inspect(record), (e) => e.code === "forbidden");
  assert.equal(sent.length, before);
  assert(checks > 0);
  console.log("Compiled and ran three attachment examples. Recovered an accepted part and checked a withdrawn read.");
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
