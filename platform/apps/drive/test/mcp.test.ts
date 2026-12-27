import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DRIVE_AUDIENCE, DRIVE_TOOLS, DRIVE_WRITE_SCOPE, buildCompensatingCall, changedFields, driveUrn, missingWrittenField, writtenFields } from "@admetos/contracts";
import { checkManifest } from "@admetos/sdk/manifest";
import { runConformance, TEST_ORG } from "@admetos/conformance";
import { createFolder, getFile, memoryFiles, writeFile } from "../src/drive.js";
import { parseRange } from "../src/app.js";
import { ADA, AGENT, appP, BOB, http, ORG, OTHER_AGENT, person, text, world } from "./harness.js";

const manifest = JSON.parse(readFileSync(new URL("../admetos.app.json", import.meta.url), "utf8")) as unknown;

describe("the manifest", () => {
  it("is valid and declares the tools the endpoint lists, every read untrusted", async () => {
    const m = checkManifest(manifest);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.manifest.mcp?.tools).toEqual(DRIVE_TOOLS);
    for (const t of DRIVE_TOOLS.filter((t) => t.effect === "read")) expect(t.output).toBe("untrusted");
    const h = await http(world());
    const names = async (token: string) => {
      const listed = await h.mcp(token, "tools/list");
      return (listed.json.result as { tools: { name: string }[] }).tools.map(t => t.name);
    };
    const all = DRIVE_TOOLS.map(t => t.name);
    expect(await names(await h.personToken(ADA))).toEqual(all);
    expect(await names(await h.agentToken())).toEqual(all.filter(n => !["remember_folder", "forget_folder"].includes(n)));
    expect(await names(await h.personToken(BOB, "member", ORG, "drive:read"))).toEqual(
      DRIVE_TOOLS.filter(t => t.effect === "read").map(t => t.name));
  });

  it("gives every write a way back, and share_file its unshare", () => {
    for (const t of DRIVE_TOOLS.filter((t) => t.effect !== "read")) expect(t.compensation).toBeDefined();
    expect(DRIVE_TOOLS.find((t) => t.name === "share_file")).toMatchObject({ effect: "external", compensation: { tool: "unshare_file" } });
    expect(DRIVE_TOOLS.some((t) => t.name.startsWith("purge") || t.name.startsWith("delete"))).toBe(false);
  });
});

describe("the MCP endpoint", () => {
  it("lets an agent create, read, update, restore and trash a file, attributed to it", async () => {
    const w = world();
    const h = await http(w);
    const token = await h.agentToken();
    const made = await h.tool(token, "create_file", { name: "notes.md", text: "# One", mediaType: "text/markdown", idempotencyKey: "notes-0001" });
    expect(made.isError).toBeUndefined();
    const urn = made.structuredContent.urn as string;
    expect((await h.tool(token, "read_file", { file: urn })).structuredContent).toMatchObject({ content: "# One", truncated: false });
    const upd = await h.tool(token, "update_file", { file: urn, text: "# Two", idempotencyKey: "notes-0002" });
    expect(upd.structuredContent).toMatchObject({ version: 2, previousVersion: made.structuredContent.versionId });
    await h.tool(token, "restore_version", { file: urn, version: upd.structuredContent.previousVersion });
    expect((await h.tool(token, "read_file", { file: urn })).structuredContent.content).toBe("# One");
    expect((await h.tool(token, "search_files", { query: "one" })).structuredContent.files).toHaveLength(1);
    await h.tool(token, "trash_file", { file: urn });
    const id = urn.split(":").pop()!;
    expect((await getFile(w.drive, person(ADA), id)).file).toMatchObject({ createdBy: { type: "agent", id: AGENT.id } });
    expect(w.audit().filter((a) => a.actor_type === "agent").map((a) => a.action)).toEqual(["file.created", "file.versioned", "file.version_restored", "file.trashed"]);
  });

  it("answers a repeated key with the first result and refuses it with other arguments", async () => {
    const h = await http(world());
    const token = await h.agentToken();
    const a = await h.tool(token, "create_file", { name: "a.txt", text: "a", idempotencyKey: "once-0001" });
    const b = await h.tool(token, "create_file", { name: "a.txt", text: "a", idempotencyKey: "once-0001" });
    expect(b.structuredContent.urn).toBe(a.structuredContent.urn);
    expect(await h.tool(token, "create_file", { name: "b.txt", text: "b", idempotencyKey: "once-0001" })).toMatchObject({ isError: true, structuredContent: { error: "idempotency_conflict" } });
  });

  it("never lets an agent reach another workspace or another agent's private share", async () => {
    const w = world();
    const h = await http(w);
    const f = await writeFile(w.drive, person(BOB), { space: { kind: "private", userId: BOB }, name: "p.txt", bytes: text("p") });
    const urn = driveUrn("file", f.id);
    expect(await h.tool(await h.agentToken(), "read_file", { file: urn })).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
    expect(await h.tool(await h.agentToken(), "share_file", { file: urn, granteeKind: "workspace", granteeId: "org_other001", role: "viewer" })).toMatchObject({ isError: true, structuredContent: { error: "forbidden" } });
    const mine = await h.tool(await h.agentToken(), "create_file", { name: "m.txt", text: "m", idempotencyKey: "mine-0001" });
    expect(await h.tool(await h.agentToken(OTHER_AGENT, "org_other001"), "read_file", { file: mine.structuredContent.urn })).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
  });

  it("refuses an installed app's token: apps use the HTTP API", async () => {
    const h = await http(world());
    expect((await h.mcp(await h.appToken(), "tools/list")).status).toBe(403);
  });
});

describe("remembering a folder over MCP (decision 26)", () => {
  it("lets a person's assistant remember and forget a folder, tells Stored at once, and refuses an agent", async () => {
    const w = world();
    const h = await http(w);
    const dir = await createFolder(w.drive, person(ADA), { parentId: null, name: "Wiki" });
    const f = await writeFile(w.drive, person(ADA), { name: "a.md", bytes: text("alpha"), folderId: dir.id });
    const folder = driveUrn("folder", dir.id);
    expect(await h.tool(await h.agentToken(), "remember_folder", { folder })).toMatchObject({ isError: true, structuredContent: { error: "forbidden" } });
    const token = await h.personToken(BOB);
    expect((await h.tool(token, "remember_folder", { folder })).structuredContent).toEqual({ folder, remembered: true });
    expect((await h.tool(token, "get_file", { file: folder })).structuredContent).toMatchObject({ remembered: true });
    const stored = appP("stored");
    expect((await memoryFiles(w.drive, stored)).items.map((i) => i.fileId)).toEqual([f.id]);
    await h.tool(token, "forget_folder", { folder });
    expect((await memoryFiles(w.drive, stored)).items).toEqual([]);
    expect(w.audit().map((a) => a.action)).toEqual(expect.arrayContaining(["folder.remembered", "folder.forgotten"]));
  });
});

describe("the check before undo (ADR 0032 decision 5)", () => {
  const declared = (name: string) => DRIVE_TOOLS.find((t) => t.name === name)!;
  const same = (f: { value: unknown }, now: unknown) => JSON.stringify(f.value) === JSON.stringify(now);

  /** What the gateway would find on reading the record back now: the fields the call left that have moved, from the real answers. */
  async function check(h: Awaited<ReturnType<typeof http>>, token: string, name: string, args: Record<string, unknown>, result: Record<string, unknown>): Promise<string[]> {
    const observe = declared(name).observe!;
    const call = { arguments: args, result };
    expect(missingWrittenField(observe, call), name).toBeUndefined();
    const reader = buildCompensatingCall(observe, call);
    if (!reader.ok) throw new Error(`unresolved ${reader.unresolved}`);
    const read = await h.tool(token, reader.call.tool, reader.call.arguments);
    if (read.isError) return ["/result"];
    return changedFields(writtenFields(observe, call), read.structuredContent, same);
  }

  it("declares a check through get_file, a read, for every write with an inverse", () => {
    const withInverse = DRIVE_TOOLS.filter((t) => typeof t.compensation === "object");
    expect(withInverse.map((t) => t.name)).toEqual(["create_folder", "create_file", "update_file", "trash_file", "restore_file", "share_file", "copy_file", "remember_folder", "apply_bulk_plan"]);
    for (const t of withInverse) {
      expect(t.observe?.tool, t.name).toBe(t.name === "apply_bulk_plan" ? "get_bulk_plan" : "get_file");
      expect(Object.keys(t.observe!.fields ?? {}).length, t.name).toBeGreaterThan(0);
    }
    expect(declared("get_file")).toMatchObject({ effect: "read", output: "untrusted" });
  });

  it("finds a created file's version and an update's, and sees when someone edited since", async () => {
    const h = await http(world());
    const token = await h.agentToken();
    const ada = await h.personToken(ADA);
    const args = { name: "plan.md", text: "v1", idempotencyKey: "plan-00001" };
    const made = (await h.tool(token, "create_file", args)).structuredContent;
    expect(await check(h, token, "create_file", args, made)).toEqual([]);
    const upd = { file: made.urn, text: "v2", idempotencyKey: "plan-00002" };
    const updated = (await h.tool(ada, "update_file", upd)).structuredContent;
    // Trashing the file now would take Ada's edit with it.
    expect(await check(h, token, "create_file", args, made)).toEqual(["/result/versionId"]);
    expect(await check(h, ada, "update_file", upd, updated)).toEqual([]);
    await h.tool(token, "update_file", { file: made.urn, text: "v3", idempotencyKey: "plan-00003" });
    expect(await check(h, ada, "update_file", upd, updated)).toEqual(["/result/versionId"]);
  });

  it("reads a trashed file back, and sees it restored by someone else", async () => {
    const h = await http(world());
    const token = await h.agentToken();
    const made = (await h.tool(token, "create_file", { name: "old.txt", text: "x", idempotencyKey: "old-000001" })).structuredContent;
    const at = { file: made.urn };
    const trashed = (await h.tool(token, "trash_file", at)).structuredContent;
    expect(await check(h, token, "trash_file", at, trashed)).toEqual([]);
    const restored = (await h.tool(await h.personToken(ADA), "restore_file", at)).structuredContent;
    expect(await check(h, token, "trash_file", at, trashed)).toEqual(["/result/trashed"]);
    expect(await check(h, token, "restore_file", at, restored)).toEqual([]);
  });

  it("sees a created folder that someone has put a file in", async () => {
    const h = await http(world());
    const token = await h.agentToken();
    const args = { name: "Reports" };
    const made = (await h.tool(token, "create_folder", args)).structuredContent;
    expect(await check(h, token, "create_folder", args, made)).toEqual([]);
    await h.tool(await h.personToken(ADA), "create_file", { name: "q3.txt", folder: made.urn, text: "q3", idempotencyKey: "q3-0000001" });
    expect(await check(h, token, "create_folder", args, made)).toEqual(["/result/items"]);
  });

  it("finds a share by its id, and not once it ended", async () => {
    const h = await http(world());
    const token = await h.agentToken();
    const made = (await h.tool(token, "create_file", { name: "brief.md", text: "b", idempotencyKey: "brief-0001" })).structuredContent;
    const args = { file: made.urn, granteeKind: "person", granteeId: BOB, role: "viewer" };
    const shared = (await h.tool(token, "share_file", args)).structuredContent;
    expect(await check(h, token, "share_file", args, shared)).toEqual([]);
    await h.tool(await h.personToken(ADA), "unshare_file", { share: shared.shareId });
    expect(await check(h, token, "share_file", args, shared)).toEqual(["/result/share/role"]);
  });

  it("answers no content, and nothing of another workspace's file", async () => {
    const w = world();
    const h = await http(w);
    const token = await h.agentToken();
    const made = (await h.tool(token, "create_file", { name: "s.txt", text: "secret", idempotencyKey: "sec-000001" })).structuredContent;
    const got = (await h.tool(token, "get_file", { file: made.urn })).structuredContent;
    expect(got).toMatchObject({ urn: made.urn, kind: "file", versionId: made.versionId, trashed: false });
    expect(JSON.stringify(got)).not.toContain("secret");
    expect(await h.tool(await h.agentToken(OTHER_AGENT, "org_other001"), "get_file", { file: made.urn })).toMatchObject({ isError: true, structuredContent: { error: "not_found" } });
  });
});

describe("the HTTP API", () => {
  it("uploads with a ticket, serves sniffed types inline only when safe, and ranges", async () => {
    const w = world();
    const h = await http(w);
    const auth = { authorization: `Bearer ${await h.personToken(ADA)}`, "content-type": "application/json" };
    const start = await h.req("/v1/uploads", { method: "POST", headers: auth, body: JSON.stringify({ name: "x.html", bytes: 30, mediaType: "text/plain" }) });
    expect(start.status).toBe(201);
    const t = (await start.json()) as { uploadId: string; token: string };
    const put = await h.req(`/v1/uploads/${t.uploadId}/parts/1`, { method: "PUT", headers: { authorization: `Bearer ${t.token}` }, body: "<html><script>x()</script></h>" });
    expect(put.status).toBe(200);
    const done = await h.req(`/v1/uploads/${t.uploadId}/complete`, { method: "POST", headers: { authorization: `Bearer ${t.token}` } });
    const file = (await done.json()) as { id: string; mediaType: string };
    expect(file.mediaType).toBe("text/html");
    const got = await h.req(`/v1/files/${file.id}/content`, { headers: auth });
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    expect(got.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(got.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    const part = await h.req(`/v1/files/${file.id}/content`, { headers: { ...auth, range: "bytes=0-5" } });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe("<html>");
  });

  it("lets an installed app attach into its own space and hand out a short URL", async () => {
    const w = world();
    const h = await http(w);
    const app = { authorization: `Bearer ${await h.appToken("operate")}`, "content-type": "application/json" };
    const t = (await (await h.req("/v1/uploads", { method: "POST", headers: app, body: JSON.stringify({ name: "shot.png", bytes: 8 }) })).json()) as { uploadId: string; token: string };
    await h.req(`/v1/uploads/${t.uploadId}/parts/1`, { method: "PUT", headers: { authorization: `Bearer ${t.token}` }, body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) });
    const file = (await (await h.req(`/v1/uploads/${t.uploadId}/complete`, { method: "POST", headers: { authorization: `Bearer ${t.token}` } })).json()) as { id: string; space: unknown };
    expect(file.space).toEqual({ kind: "app", appId: "operate" });
    const u = (await (await h.req(`/v1/files/${file.id}/url`, { method: "POST", headers: app, body: "{}" })).json()) as { url: string };
    const img = await h.req(new URL(u.url).pathname + new URL(u.url).search);
    expect(img.status).toBe(200);
    expect(img.headers.get("content-type")).toBe("image/png");
    // A member reaches nothing in the app's space through Drive itself.
    expect((await h.req(`/v1/files/${file.id}`, { headers: { authorization: `Bearer ${await h.personToken(BOB, "member")}` } })).status).toBe(404);
  });

  it("parses ranges strictly", () => {
    expect(parseRange("bytes=0-0", 10)).toEqual({ offset: 0, length: 1 });
    expect(parseRange("bytes=-3", 10)).toEqual({ offset: 7, length: 3 });
    expect(parseRange("bytes=5-", 10)).toEqual({ offset: 5, length: 5 });
    expect(parseRange("bytes=10-", 10)).toBeNull();
    expect(parseRange("bytes=1-2,4-5", 10)).toBeNull();
  });
});

describe("Admetos conformance", () => {
  it("passes the kit's token and policy rules", async () => {
    const w = world();
    const h = await http(w);
    const call = async (token: string) => {
      const res = await h.app.request("https://drive.test/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_folder", arguments: { name: "probe" } } }) });
      if (res.status !== 200) return null;
      const body = (await res.json()) as { result: { isError?: boolean; structuredContent: Record<string, unknown> } };
      if (body.result.isError) return null;
      return w.audit().at(-1)?.actor_type === "agent" ? "agent" : "person";
    };
    const { results } = await runConformance(
      {
        manifest,
        acceptsToken: async (t) => (await call(t)) !== null,
        acceptsAgentToken: async (t) => (await call(t)) === "agent",
        requiredScopes: [DRIVE_WRITE_SCOPE],
        requiredAgentScopes: [DRIVE_WRITE_SCOPE],
        mcpTools: async () => (await h.mcp(await h.personToken(ADA, "admin", TEST_ORG.id), "tools/list")).json.result,
      },
      { issuer: h.iss },
    );
    const failed = results.filter((r) => !r.ok);
    // Accounts hands Drive its lifecycle events over the service binding, as for the card vault (ADR 0036);
    // the kit's declaration rules look for a bus subscription. Drive's reaction is tested in drive.test.ts.
    expect(failed.map((r) => r.id).sort()).toEqual(["lifecycle.agent-revoked-declared", "lifecycle.org-end-declared"]);
    const ran = results.filter((r) => r.ok && !r.notApplicable).map((r) => r.id);
    for (const id of ["token.valid-accepted", "token.missing-scope-refused", "token.agent-valid-accepted", "token.agent-person-token-refused", "policy.declarations-match-tools"]) expect(ran).toContain(id);
    expect(DRIVE_AUDIENCE).toBe("urn:admetos:app:drive");
  });
});
