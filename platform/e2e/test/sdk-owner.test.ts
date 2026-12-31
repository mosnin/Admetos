import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare, type MiniflareOptions } from "miniflare";
import { toolErrorDetails } from "@admetos/contracts";
import { mockIssuer } from "@admetos/conformance";
import { appAudience } from "@admetos/sdk/auth";
import { lifecycle } from "@admetos/sdk/lifecycle";
import { memoryStore } from "@admetos/sdk/storage";
import { homeName, homeOf } from "@admetos/sdk/geometry";
import { notes } from "../../packages/conformance/templates/notes/src/contract.js";

// The browser-platform build must succeed without any Node polyfill or compatibility flag.
it("keeps one SQLite owner through restarts, a reversible split and native alarm delivery", async () => {
  const bundle = await build({
    bundle: true, write: false, platform: "browser", format: "esm", target: "es2022",
    entryPoints: ["test/sdk-owner.worker.ts"], external: ["cloudflare:workers"],
  });
  const contents = bundle.outputFiles[0]!.text;
  const issuer = await mockIssuer("https://issuer.example.com");
  const opts = { audience: appAudience(notes.manifest.id), scope: "context:read context:write" };
  const token = await issuer.agentToken(opts);
  const person = await issuer.accessToken({ ...opts, sub: "user_owner" });
  const name = "sdk-records-test";
  const registry = lifecycle(notes);
  const directory = memoryStore();
  const orgId = "org_test0001";
  directory.transaction((tx) => registry.install(tx, {
    orgId, accountsId: "ins_fixture", expectedRevision: 0, scopes: notes.manifest.auth.scopes,
  }));
  const options = (mode: string): MiniflareOptions => ({
    cf: false, logRequests: false, enableDevRegistry: false, telemetry: { enabled: false },
    workers: [{ config: {
      name, compatibilityDate: "2026-12-01",
      manifest: { mainModule: "worker.js", modulesRoot: new URL(".", import.meta.url).pathname, modules: { "worker.js": { type: "esm", contents } } },
      env: {
        PUBLIC_KEYS: { type: "text", value: JSON.stringify(issuer.publicJwks) },
        INSTALLATION: { type: "text", value: JSON.stringify(directory.transaction((tx) => registry.snapshot(tx, orgId, 60_000))) },
        MODE: { type: "text", value: mode },
        RECORDS: { type: "durable-object", worker: name, exportName: "RecordHome" },
        PRINCIPALS: { type: "durable-object", worker: name, exportName: "DirectoryHome" },
      },
      exports: {
        RecordHome: { type: "durable-object", storage: "sqlite" },
        DirectoryHome: { type: "durable-object", storage: "sqlite" },
      },
    } }],
  });
  const mf = new Miniflare(options("initial"));
  const call = async (name: string, args: object, bearer = token) => {
    const reply = await mf.dispatchFetch(notes.manifest.mcp.url, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + bearer },
      body: JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name, arguments: args } }),
    });
    const result = await reply.text();
    if (reply.status !== 200) return { status: reply.status, detail: result };
    expect(reply.headers.get("traceparent")).toMatch(/^00-/);
    const body = JSON.parse(result).result;
    if (body.isError) {
      expect(body.structuredContent).toBeUndefined();
      return toolErrorDetails(body);
    }
    return body.structuredContent;
  };
  const urn = "urn:admetos:fieldnotes:note:one";
  const two = "urn:admetos:fieldnotes:note:two";
  const requestId = "intent1";
  const save = { urn, requestId, value: { text: "One" }, version: 0 };
  try {
    expect(homeOf("org_test0001", urn)).not.toBe(homeOf("org_test0001", two));
    const receipts = await Promise.all(Array.from({ length: 8 }, () => call("save", save)));
    const first = receipts[0];
    expect(first).toMatchObject({ version: 1, principal: { kind: "agent" }, subject: urn });
    for (const returned of receipts) expect(returned).toEqual(first);
    expect(await call("save", { ...save, urn: two })).toMatchObject({ version: 1, subject: two });

    await mf.setOptions(options("split"));
    expect(await call("receipt", { urn, requestId })).toEqual({ receipt: first });
    expect(await call("save", save)).toEqual(first);
    expect(await call("receipt", { urn, requestId }, person)).toEqual({ receipt: null });
    const race = await Promise.all(["A", "B"].map((text) => call("save", { urn, requestId: text, version: 1, value: { text } }, person)));
    expect(race.filter((r) => r.version === 2)).toHaveLength(1);
    expect(race.filter((r) => r.error?.code === "precondition_failed")).toHaveLength(1);

    await mf.setOptions(options("merge"));
    expect(await call("get", { urn })).toMatchObject({ version: 2 });
    expect(await call("get", { urn: two })).toMatchObject({ version: 1 });
    expect(await call("save", save)).toEqual(first);
    for (const mode of ["misroute", "wrong-directory", "stale", "revoked"]) {
      await mf.setOptions(options(mode));
      expect(await call("save", { ...save, requestId: "new", version: 2 })).toMatchObject({ status: 403 });
    }
    expect(await call("get", { urn }, person)).toMatchObject({ version: 2 });

    await mf.setOptions(options("alarms"));
    const target = "urn:admetos:fieldnotes:note:alarms";
    const prep = await call("get", { urn: target, prepare: true });
    expect(prep).toMatchObject({ version: 0, operationKey: expect.stringMatching(/^adm\.r1\./) });
    const ids: string[] = [];
    for (let version = 0; version < 5; version++) {
      const saved = await call("save", {
        ...save, urn: target, requestId: version === 0 ? prep.operationKey : "more-" + version, version,
      });
      expect(saved).toMatchObject({ version: version + 1 });
      ids.push(saved.eventId);
    }
    const path = "https://private.invalid/probe";
    expect((await mf.dispatchFetch(path)).status).toBe(404);
    const ns = await mf.getDurableObjectNamespace("RECORDS", name);
    const stub = ns.get(ns.idFromName(homeName(homeOf(orgId, target))));
    async function observe() {
      return await (await stub.fetch(path)).json() as {
        received: string[]; pages: number[]; due: number | null; timer: number | null;
      };
    }
    // No further tool, repair calls or manual dispatch of a handler. A missing
    // acknowledgement requires the same event id again on a subsequent alarm.
    await expect.poll(observe, { timeout: 10_000, interval: 80 }).toMatchObject({
      due: null, timer: null, received: expect.arrayContaining(ids),
    });
    const { received, pages } = await observe();
    expect(received).toHaveLength(6);
    expect(new Set(received)).toEqual(new Set(ids));
    expect(received.filter((id) => id === received[0])).toHaveLength(2);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages.every((n) => n <= 4)).toBe(true);
    expect(pages.reduce((sum, n) => sum + n, 0)).toBe(6);
  } finally {
    await mf.dispose();
  }
}, 30_000);
