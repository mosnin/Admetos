import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { argumentsHash, MCP_AUDIENCE, MCP_ORIGIN, UNTRUSTED_INPUT_META } from "@admetos/contracts";
import { captureAppContract, formatAppContract } from "@admetos/conformance/review";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { connectGateway } from "@admetos/sdk/gateway";
import { commitLog } from "@admetos/sdk/records";
import { memoryStore, sqliteStore } from "@admetos/sdk/storage";
import { resumeNoteEdit } from "../../packages/conformance/templates/notes/src/agent.js";
import { notes } from "../../packages/conformance/templates/notes/src/contract.js";
import { createService, registry } from "../../packages/conformance/templates/notes/src/server.js";
import type { DemoWorld } from "./demo.test.js";

const script = fileURLToPath(new URL("./agent-host.py", import.meta.url));
type Mode = "first" | "recover" | "confirm";

export async function pythonExample(w: DemoWorld, installation: Installation, agentId: string, executable: string) {
  const orgId = installation.organizationId, slug = "acme";
  const store = memoryStore();
  store.transaction((tx) => {
    registry.install(tx, { orgId, accountsId: installation.id, scopes: installation.scopes, expectedRevision: 0 });
    registry.admitAgent(tx, orgId, agentId);
  });
  const app = createService({
    issuer: ISSUER, jwks: w.jwks, store, lookup: () => null,
    permit: (_tx, { principal }) => principal.kind === "agent" && principal.id === agentId && principal.org.id === orgId,
  });
  let saves = 0, drops = 0;
  w.appsByHost[new URL(notes.manifest.mcp.url).host] = async (request) => {
    const body = await request.clone().json() as { params?: { name?: string } };
    if (body.params?.name === "save") saves++;
    return app.fetch(request);
  };

  const root = mkdtempSync(join(tmpdir(), "admetos-interop-"));
  const path = join(root, "caller.db");
  const url = MCP_ORIGIN + "/" + slug + "/all";
  const snapshot = captureAppContract(notes);
  const contract = formatAppContract(snapshot), digest = await argumentsHash(snapshot);
  const keys = await (await w.env.app.request(ISSUER + "/.well-known/jwks.json")).json();
  const token = (await w.governMints(slug, MCP_AUDIENCE)).access_token;

  async function run(mode: Mode, expected: number) {
    // The optional interpreter must point at an explicitly installed wheel.
    // Feed only a short-lived synthetic fixture over the child's private pipe.
    const child = spawn(executable, ["-IB", script], { env: {}, cwd: root, timeout: 35_000 });
    const exit = new Promise<number | null>((resolve) => {
      child.once("exit", resolve);
      child.once("error", () => resolve(null));
    });
    child.stdin.on("error", () => child.kill());
    child.stderr.resume();
    const send = (data: unknown) => child.stdin.write(JSON.stringify(data) + "\n");
    send({ mode, path, contract, digest, keys, token, issuer: ISSUER, origin: MCP_ORIGIN, url, orgId, agentId });
    let count = 0, done = false;
    try {
      for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
        if (line.length > 1_048_576 || done) throw new Error("Unexpected frame");
        const frame = JSON.parse(line) as { done?: string; posts?: number; body?: string; protocol?: string };
        if (frame.done) {
          done = frame.done === mode && frame.posts === count && count === expected;
          child.stdin.end();
          continue;
        }
        if (!frame.body || frame.body.includes(token) || ++count > expected) throw new Error("Unexpected request");
        const headers = {
          "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token,
          ...(frame.protocol ? { "mcp-protocol-version": frame.protocol } : {}),
        };
        const rpc = JSON.parse(frame.body);
        if (rpc.params?.name === "fieldnotes_save" && mode === "recover") {
          expect(rpc.params._meta[UNTRUSTED_INPUT_META]).toMatchObject({ app: "fieldnotes", tool: "get" });
        }
        const response = await w.gateway.fetch(new Request(url, { method: "POST", headers, body: frame.body }));
        const text = await response.text();
        if (mode === "first" && rpc.params?.name === "fieldnotes_save") {
          expect(JSON.parse(text).result.structuredContent.version).toBe(1);
          drops++;
          send({ drop: true });
        } else {
          send({ status: response.status, headers: { "content-type": response.headers.get("content-type") ?? "" }, body: text });
        }
      }
      if (await exit !== 0 || !done) throw new Error(`Python host failed at ${mode} after ${count} requests`);
    } finally {
      if (child.exitCode === null) child.kill();
      await exit;
    }
  }

  const urn = "urn:admetos:fieldnotes:note:bridge";
  const first = { urn, version: 0, value: { text: "One crossing" }, requestId: "python-1" };
  const second = { urn, version: 1, value: { text: "After review" }, requestId: "python-2" };
  try {
    await run("first", 6);
    expect([saves, drops]).toEqual([1, 1]);
    const fetch: typeof globalThis.fetch = (url, init) => w.gateway.fetch(new Request(url, init));
    const client = await connectGateway({ fetch, mode: "all", token, slug });
    const db = new DatabaseSync(path);
    try {
      const journal = sqliteStore(db);
      const log = commitLog(notes, { client, orgId, principal: { kind: "agent", id: agentId }, store: journal });
      expect(await log.submit("save", first, { expectedVersion: 0 })).toMatchObject({ kind: "observe" });
      expect(saves).toBe(1);
      w.policy.decide = memoryPolicy({ rule(req) {
        if (req.action.tool === "save") return { decision: "require_approval", reasons: [{ code: "policy.requires_approval" }] };
      } }).decide;
      await run("recover", 13);
      const held = log.lookup(urn, second.requestId);
      expect(held).toMatchObject({ attemptVersion: 2, proposalLabel: { app: "fieldnotes", tool: "get" } });
      if (!held?.approval) throw new Error("Missing held edit");
      const host = {
        issuer: ISSUER, jwks: w.jwks, slug, orgId, agentId, store: journal, token: () => token, fetch,
        durationMs: 10_000, catalogCheck: "individual" as const,
      };
      expect(await resumeNoteEdit(host, second, () => { throw new Error("No decision yet"); }))
        .toMatchObject({ kind: "held", hold: { status: "pending" } });
      expect(saves).toBe(1);
      expect(w.decisions.vote(held.approval, {
        principal: { kind: "person", id: "usr_admin0001", role: "admin" }, decision: "approve", at: new Date().toISOString(),
      })).toBe("approved");
      expect(await resumeNoteEdit(host, second, request => request.hold.id === held.approval))
        .toMatchObject({ kind: "confirmed", via: "resume", receipt: { version: 2 } });
    } finally {
      db.close();
    }
    await run("confirm", 6);
    expect([saves, drops]).toEqual([2, 1]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
