import { describe, expect, it } from "vitest";
import { DRIVE_APP_SCOPE, DRIVE_AUDIENCE, DRIVE_PART_BYTES, type DriveFile } from "@admetos/contracts";
import { attachmentSpace, prepareAttachment } from "@admetos/sdk/attachments";
import { createApp as createDrive } from "../../drive/src/app.js";
import { world } from "../../drive/test/harness.js";
import { appToken } from "@admetos/sdk/auth";
import { install, removeInstallation } from "../src/installations.js";
import {
  Browser,
  ISSUER,
  consent,
  exchange,
  manifest,
  org,
  register,
  setup,
  signUpThroughPages,
  startAuthorize,
  tokenRequest,
  verifier,
} from "./helpers.js";

async function product() {
  const env = await setup();
  const acme = await org(env, "acme");
  const scopes = ["openid", "context:read", "drive:read", DRIVE_APP_SCOPE, "events:publish"];
  const app = await register(env, manifest({ scopes }));
  const db = (await env.auth.$context).adapter;
  const grant = { orgId: acme.id, appId: app.appId, by: acme.owner.id };
  await install(db, { ...grant, declared: scopes });
  const resource = DRIVE_AUDIENCE;
  const fields = { grant_type: "client_credentials", org: acme.id, resource };
  const request = (patch: Record<string, string>) => tokenRequest(env, app, new URLSearchParams({ ...fields, ...patch }));
  const token = (signal?: AbortSignal) =>
    appToken({
      issuer: ISSUER,
      clientId: app.clientId,
      clientSecret: app.clientSecret!,
      org: acme.id,
      scopes: [DRIVE_APP_SCOPE],
      resource,
      signal,
      fetch: (input, init) => Promise.resolve(env.app.request(input as string, init)),
    });
  return { env, db, acme, scopes, app, grant, request, token };
}

describe("installed product file space (ADR 0053)", () => {
  it("issues the app's one Drive scope for the registered backend and installing workspace", async () => {
    const { env, app, acme, request, token } = await product();
    const exact = await request({ scope: DRIVE_APP_SCOPE });
    expect(exact.status, String(exact.json.error ?? "")).toBe(200);
    expect(exact.json.refresh_token).toBeUndefined();
    expect(exact.json.id_token).toBeUndefined();
    const access = await token();
    const claims = await (await verifier(env, DRIVE_AUDIENCE)).verifyAccessToken(access.access_token);
    expect(claims).toMatchObject({
      app: app.appId,
      client_id: app.clientId,
      sub: app.clientId,
      scope: DRIVE_APP_SCOPE,
      org: { id: acme.id, role: "app" },
      aud: DRIVE_AUDIENCE,
    });
    expect(claims.sid).toBeUndefined();
    expect((await request({})).json.scope).toBe(DRIVE_APP_SCOPE);
    await expect((await verifier(env, app.audience)).verifyAccessToken(access.access_token)).rejects.toThrow();
  });

  it("keeps sign-in and the user's refresh at the product, with no cross-product Drive grant", async () => {
    const env = await setup();
    const scopes = ["openid", "offline_access", "drive:read", "drive:write", DRIVE_APP_SCOPE];
    const app = await register(env, manifest({ scopes }));
    expect(app.driveAudience).toBe(DRIVE_AUDIENCE);
    const browser = new Browser(env);
    const pending = await startAuthorize(app, { scopes });
    const other = new URL(pending.url);
    other.searchParams.set("resource", DRIVE_AUDIENCE);
    expect(await (await browser.fetch(other.href)).json()).toMatchObject({ error: "invalid_target" });
    const device = await env.app.request(ISSUER + "/device/code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: app.clientId, resource: DRIVE_AUDIENCE, scope: "drive:read" }).toString(),
    });
    expect(await device.json()).toMatchObject({ error: "invalid_target" });
    const step = await signUpThroughPages(env, browser, pending, { email: "ada@example.com", org: "reports" });
    const code = new URL(await consent(browser, step.url)).searchParams.get("code")!;
    const tokens = await exchange(env, app, code, pending.verifier);
    expect(tokens.status).toBe(200);
    const grant = { grant_type: "refresh_token", refresh_token: String(tokens.json.refresh_token) };
    const rejected = await tokenRequest(env, app, new URLSearchParams({ ...grant, resource: DRIVE_AUDIENCE }));
    expect(rejected.json.error).toBe("invalid_target");
    const refreshed = await tokenRequest(env, app, new URLSearchParams(grant));
    expect(refreshed.status).toBe(200);
    const person = await (await verifier(env, app.audience)).verifyAccessToken(String(refreshed.json.access_token));
    expect(person.org.role).not.toBe("app");
  });

  it.each([true, false])("preserves Drive's product grant with Drive registered first = %s", async (first) => {
    const env = await setup();
    const product = () => register(env, manifest({ scopes: ["openid", DRIVE_APP_SCOPE] }));
    if (!first) await product();
    const scopes = ["openid", "drive:read", "drive:write", DRIVE_APP_SCOPE];
    const drive = await register(env, manifest({ id: "drive", firstParty: true, scopes }));
    if (first) await product();
    expect(drive.driveAudience).toBeUndefined();
    expect(drive.audience).toBe(DRIVE_AUDIENCE);
    const browser = new Browser(env);
    const pending = await startAuthorize(drive, { scopes: ["openid", "drive:read"] });
    const step = await signUpThroughPages(env, browser, pending, { email: "drive@example.com", org: "drive-test" });
    const code = new URL(step.url).searchParams.get("code");
    expect(code).toBeTruthy();
    const signed = await exchange(env, drive, code!, pending.verifier);
    expect(signed.status).toBe(200);
    const person = await (await verifier(env, DRIVE_AUDIENCE)).verifyAccessToken(String(signed.json.access_token));
    expect(person.org.role).toBe("owner");
    expect(person.scope.split(" ")).toContain("drive:read");
  });

  it("keeps the machine scope separate from files owned by people and agents", async () => {
    const { env, acme, app, request } = await product();
    for (const scope of ["drive:read", "drive:write", "drive:app drive:read", "events:publish"]) {
      expect((await request({ scope })).json.error).toBe("invalid_scope");
    }
    const together = new URLSearchParams({ grant_type: "client_credentials", org: acme.id, resource: DRIVE_AUDIENCE });
    together.append("resource", app.audience);
    expect((await tokenRequest(env, app, together)).json.error).toBe("invalid_target");
  });

  it("requires a current declaration, grant and installation even after a successful use", async () => {
    const { env, db, scopes, grant, request } = await product();
    const ask = () => request({ scope: DRIVE_APP_SCOPE });
    expect((await ask()).status).toBe(200);
    const without = scopes.filter((s) => s !== DRIVE_APP_SCOPE);
    await install(db, { ...grant, declared: without });
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
    await install(db, { ...grant, declared: scopes });
    expect((await ask()).status).toBe(200);
    await register(env, manifest({ scopes: without }));
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
    await register(env, manifest({ scopes }));
    expect((await ask()).status).toBe(200);
    await removeInstallation(db, grant);
    expect((await ask()).status).toBeGreaterThanOrEqual(400);
  });
});

async function installed() {
  const { env, app, acme, token, grant, db } = await product();
  const access = await verifier(env, DRIVE_AUDIENCE);
  const local = world();
  const server = createDrive({
    drive: local.drive,
    verifyAccess: (t) => access.verifyAccessToken(t),
    verifyAgent: async () => {
      throw new Error("Unexpected agent token");
    },
  });
  const calls: string[] = [];
  const control = { lose: "", active: true };
  const host = {
    baseUrl: local.drive.publicUrl,
    appId: app.appId,
    orgId: acme.id,
    now: local.drive.now,
    installation: { grant: { installationId: crypto.randomUUID(), revision: 1 }, current: () => control.active },
    token: async (signal: AbortSignal) => (await token(signal)).access_token,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const action = init?.method + " " + url.pathname.replace(/upl_[a-z0-9]+/gi, "upload");
      calls.push(action);
      const reply = await server.request(url.toString(), init);
      if (control.lose === action && reply.ok) {
        control.lose = "";
        await reply.body?.cancel();
        throw new Error("Lost the reply");
      }
      return reply;
    }) as typeof fetch,
  };
  return { local, host, calls, control, server, db, grant, files: attachmentSpace(host) };
}

describe("Accounts → installed application → Drive HTTP", () => {
  it("recovers an accepted part and lost completion, then detects a later version of the original file", async () => {
    const { local, host, files, control, server, calls } = await installed();
    const data = new Uint8Array(DRIVE_PART_BYTES + 3);
    data.set([4, 5, 6], DRIVE_PART_BYTES);
    const source = await prepareAttachment(data);
    const reservation = await files.reserve({ name: "figures.bin" }, source);
    const retained = JSON.stringify(reservation);
    const path = "/v1/uploads/upload";
    control.lose = "PUT " + path + "/parts/1";
    await expect(files.advance(reservation, source)).rejects.toMatchObject({ code: "unavailable", sent: true });
    const next = attachmentSpace(host),
      saved = JSON.parse(retained);
    expect(await next.inspect(saved)).toMatchObject({ state: "open", missing: [2] });
    const at = calls.length;
    for (const grant of [
      { ...host.installation.grant, revision: 2 },
      { installationId: crypto.randomUUID(), revision: 1 },
    ]) {
      const replaced = attachmentSpace({ ...host, installation: { ...host.installation, grant } });
      await expect(replaced.inspect(saved)).rejects.toMatchObject({ sent: false, code: "precondition_failed" });
      await expect(replaced.advance(saved, source)).rejects.toMatchObject({ sent: false, code: "precondition_failed" });
    }
    control.active = false;
    await expect(next.advance(saved, source)).rejects.toMatchObject({ code: "forbidden", sent: false });
    expect(calls).toHaveLength(at);
    control.active = true;
    control.lose = "POST " + path + "/complete";
    await expect(next.advance(saved, await prepareAttachment(data))).rejects.toMatchObject({ code: "unavailable", sent: true });
    const restarted = attachmentSpace(host);
    const outcome = await restarted.inspect(JSON.parse(retained));
    if (outcome.state !== "completed") throw new Error("missing original completion");
    const { urn, versionId } = outcome.file;
    expect(outcome.file).toMatchObject({ scan: "clean", bytes: data.byteLength, trashed: false });
    expect(calls.filter((s) => s.startsWith("PUT"))).toEqual(["PUT " + path + "/parts/1", "PUT " + path + "/parts/2"]);
    expect(calls.filter((s) => s.startsWith("POST"))).toEqual(["POST /v1/uploads", "POST " + path + "/complete"]);
    const bytes = await restarted.read(urn, versionId);
    const observed = new Uint8Array(await new Response(bytes.body).arrayBuffer());
    expect(observed.byteLength).toBe(data.byteLength);
    expect(observed.slice(-3)).toEqual(new Uint8Array([4, 5, 6]));
    expect(local.usageRow(host.orgId)).toMatchObject({ used_bytes: data.byteLength, reserved_bytes: 0 });
    expect(local.outbox()).toHaveLength(1);

    // The file belongs to this product. Use its ordinary interactive upload route to add a later version.
    const replacement = await files.startUpload({ name: "figures.bin", bytes: 3, replace: urn });
    const headers = { authorization: "Bearer " + replacement.token };
    const part = await server.request(replacement.url + "/parts/1", { method: "PUT", body: "new", headers });
    expect(part.status).toBe(200);
    const changed = await server.request(replacement.url + "/complete", { method: "POST", headers });
    const latest = (await changed.json()) as DriveFile;
    expect(latest.version).toBe(2);
    expect(latest.urn).toBe(urn);
    expect(latest.versionId).not.toBe(versionId);
    // Drive's documented repeat follows the file. The ticket status identifies the original version.
    const repeated = await server.request(saved.ticket.url + "/complete", {
      method: "POST",
      headers: { authorization: "Bearer " + saved.ticket.token },
    });
    expect(await repeated.json()).toMatchObject({ urn, version: 2, versionId: latest.versionId });
    const callsBefore = calls.length;
    expect(await restarted.inspect(saved)).toEqual({ state: "superseded", urn, versionId });
    expect(await restarted.advance(saved, source)).toEqual({ state: "superseded", urn, versionId });
    await expect(restarted.read(urn, versionId)).rejects.toMatchObject({ code: "conflict" });
    expect(calls.slice(callsBefore).every((s) => s.startsWith("GET "))).toBe(true);
    expect(local.outbox()).toHaveLength(2);
    const now = await files.read(urn, latest.versionId);
    expect(await new Response(now.body).text()).toBe("new");
    await files.remove(urn);
    expect(await files.file(urn)).toMatchObject({ trashed: true });
    await expect(files.read(urn, latest.versionId)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("handles one empty part, releases an unneeded reservation and stops when an installation ends", async () => {
    const { local, files, db, grant, host, calls, control } = await installed();
    const empty = await prepareAttachment(new Uint8Array());
    const upload = await files.reserve({ name: "empty.txt", mediaType: "text/plain" }, empty);
    expect(upload.ticket.parts).toBe(1);
    const first = await files.advance(upload, empty);
    if (first.state !== "completed") throw new Error("missing empty file");
    expect(first.file.bytes).toBe(0);
    const read = await files.read(first.file.urn, first.file.versionId);
    expect(await new Response(read.body).text()).toBe("");
    const unneeded = await files.reserve({ name: "draft.txt" }, await prepareAttachment(new Uint8Array([9])));
    expect(await files.cancel(unneeded)).toEqual({ state: "aborted" });
    expect(local.usageRow(host.orgId)?.reserved_bytes).toBe(0);
    control.lose = "POST /v1/uploads";
    const count = calls.length;
    await expect(files.reserve({ name: "lost.txt" }, await prepareAttachment(new Uint8Array([1, 2])))).rejects.toMatchObject({
      sent: true,
    });
    expect(calls.slice(count)).toEqual(["POST /v1/uploads"]);
    expect(local.usageRow(host.orgId)?.reserved_bytes).toBe(2);
    await removeInstallation(db, grant);
    const before = calls.length;
    await expect(files.file(first.file.urn)).rejects.toMatchObject({ sent: false });
    expect(calls).toHaveLength(before);
  });
});
