import { describe, expect, it } from "vitest";
import { ACCESS_TOKEN_TYPE } from "@admetos/contracts";
import { httpAccounts } from "../src/accounts.js";
import { accountsServiceToken, ApprovalsUnavailable, httpApprovals, sharedSecret } from "../src/govern.js";

const service = { issuer: "https://accounts.test", clientId: "fixture", clientSecret: "synthetic" };
const caller = { id: "org_acme0001", slug: "acme" };
const item = { catalogBinding: "sha256:" + "a".repeat(64), installationBinding: "sha256:" + "b".repeat(64), id: "operate", name: "Operate", mcp: "https://operate.test/mcp", scopes: ["org:read"] };
const grant = { access_token: "fixture", token_type: "Bearer", expires_in: 300 };
const signal = () => new AbortController().signal;
const accounts = (value: unknown) => httpAccounts({ ...service, fetch: async () => Response.json(value) });

describe("Accounts service boundary", () => {
  it("requires the expected workspace and one unambiguous installation", async () => {
    const read = (value: unknown) => accounts(value).catalog("fixture", signal(), "operate", caller);
    const catalog = { org: caller, apps: [item] };
    expect(await read(catalog)).toEqual([{ ...item, tools: [] }]);
    for (const change of [
      { org: { ...caller, slug: "other" } }, { org: { ...caller, id: "org_other001" } }, { org: null },
      { apps: [{ ...item, catalogBinding: undefined }] }, { apps: [{ ...item, installationBinding: null }] },
      { apps: [{ ...item, mcp: "https://reader@operate.test/mcp" }] },
      { apps: [{ ...item, mcp: "https://operate.test/mcp#other" }] },
      { apps: [{ ...item, tools: [{ name: "read", effect: "read" }, { name: "read", effect: "external" }] }] },
      { error: "invalid_grant" }, { apps: [item, { ...item, mcp: "https://different.test/mcp" }] },
    ]) await expect(read({ ...catalog, ...change })).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("never opens a session on a broader, narrower or unbound grant", async () => {
    const grantForApp = { ...grant, issued_token_type: ACCESS_TOKEN_TYPE, scope: "org:read", admetos_catalog_binding: item.catalogBinding };
    const trade = (value: unknown) => accounts(value).exchange("caller", "operate", signal(), item);
    expect((await trade(grantForApp)).scope).toBe("org:read");
    for (const change of [{ scope: "org:read context:read" }, { scope: "other" }, { admetos_catalog_binding: undefined }]) {
      await expect(trade({ ...grantForApp, ...change })).rejects.toMatchObject({ code: "invalid_response" });
    }
  });

  it("validates the grant kind, scope and lifetime before caching or forwarding a service credential", async () => {
    const read = (value: unknown) => accounts(value).graphToken("caller", signal());
    const graph = { ...grant, scope: "events:read", issued_token_type: ACCESS_TOKEN_TYPE };
    expect(await read(graph)).toEqual({ access_token: "fixture" });
    for (const change of [
      { token_type: "unknown" }, { scope: "events:read events:write" }, { expires_in: 301 }, { expires_in: 0 },
      { expires_in: 0.5 }, { issued_token_type: undefined }, { access_token: "a b" }, { refresh_token: "unexpected" },
      { error: "invalid_grant" },
    ]) await expect(read({ ...graph, ...change })).rejects.toMatchObject({ code: "invalid_response" });
    const key = { ...grant, scope: "org:read context:read" };
    expect(await accounts(key).accessKeyToken!("fixture", signal())).toEqual({ access_token: "fixture" });
    for (const change of [{ scope: "" }, { scope: "org:read\norg:write" }, { expires_in: 301 }, { id_token: "unexpected" }]) {
      await expect(accounts({ ...key, ...change }).accessKeyToken!("fixture", signal())).rejects.toMatchObject({ code: "invalid_response" });
    }
    for (const scope of ["events:read", "policy:decide org:read", ""]) {
      const tokens = accountsServiceToken({ ...service, fetch: async () => Response.json({ ...grant, scope }) });
      await expect(tokens.bearer(signal())).rejects.toMatchObject({ code: "invalid_response" });
    }
  });

  it("never repopulates or clears a newer credential when a forgotten grant arrives late", async () => {
    let sent!: () => void, supply!: (res: Response) => void, calls = 0;
    const started = new Promise<void>(resolve => { sent = resolve; });
    const delayed = new Promise<Response>(resolve => { supply = resolve; });
    const cache = accountsServiceToken({ ...service, fetch: async () => {
      if (++calls === 1) { sent(); return delayed; }
      return Response.json({ ...grant, access_token: "fresh" });
    } });
    const earlier = cache.bearer(signal());
    await started;
    cache.forget();
    expect(await cache.bearer(signal())).toBe("fresh");
    supply(Response.json({ ...grant, access_token: "old" }));
    await expect(earlier).rejects.toThrow("unavailable");
    expect(await cache.bearer(signal())).toBe("fresh");
    expect(calls).toBe(2);
  });

  it("bounds reuse by request start and refuses a grant that expired in transit", async () => {
    let clock = 0, calls = 0;
    const cache = accountsServiceToken({ ...service, now: () => clock, fetch: async () => {
      if (++calls === 1) clock += 300_000;
      return Response.json({ ...grant, expires_in: calls === 1 ? 300 : 3600, access_token: "grant-" + calls });
    } });
    await expect(cache.bearer(signal())).rejects.toThrow("unavailable");
    expect(await cache.bearer(signal())).toBe("grant-2");
    clock += 870_000;
    expect(await cache.bearer(signal())).toBe("grant-3");
    expect(calls).toBe(3);
  });
});

describe("Govern service boundary", () => {
  const handle = "apr_" + "a".repeat(26), argumentsHash = "sha256:" + "c".repeat(64);
  const message = { traceId: "1".repeat(32), outcome: "executed" as const };
  const state = {
    handle, argumentsHash, orgId: caller.id, status: "executed", votes: [], expiresAt: "2030-01-01T00:00:00.000Z",
    obligations: [{ type: "approval", reason: "policy.requires_approval", count: 1, approvers: ["person"],
      excludeRequester: true, distinctRoles: false, argumentsHash }],
  };
  const authority = (response: Response) => httpApprovals({
    url: "https://govern.test", credential: sharedSecret("fixture"), fetch: async () => response,
  });
  const report = (response: Response) => authority(response).report(caller.id, handle, message, signal());

  it("accepts only an explicit acknowledgement or the corresponding terminal state", async () => {
    await report(Response.json(state));
    await report(new Response(null, { status: 204 }));
    for (const change of [{ error: "failed" }, { status: "approved" }, { status: "refused" }, { orgId: "other" }, { handle: "apr_" + "b".repeat(26) }]) {
      await expect(report(Response.json({ ...state, ...change }))).rejects.toBeInstanceOf(ApprovalsUnavailable);
    }
    await expect(report(new Response(JSON.stringify(state).replace('"status":', '"status":"pending","status":')))).rejects.toBeInstanceOf(ApprovalsUnavailable);
    await expect(report(Response.json({}, { status: 202 }))).rejects.toBeInstanceOf(ApprovalsUnavailable);
  });

  it("does not disclose or reuse another workspace's decision", async () => {
    const read = (value: unknown) => authority(Response.json(value)).state(caller.id, handle, signal());
    expect(await read(state)).toEqual(state);
    await expect(read({ ...state, orgId: "other" })).rejects.toBeInstanceOf(ApprovalsUnavailable);
    await expect(read({ ...state, handle: "apr_" + "c".repeat(26) })).rejects.toBeInstanceOf(ApprovalsUnavailable);
  });
});
