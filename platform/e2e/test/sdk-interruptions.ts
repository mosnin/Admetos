import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { mintAccessKey } from "@admetos/accounts/src/access-keys.js";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { MCP_AUDIENCE, formatUrn, type EventEnvelope } from "@admetos/contracts";
import { connectGateway } from "@admetos/sdk/gateway";
import { mcp20260728 } from "@admetos/sdk/mcp";
import { compareReceipt, expectCommit } from "@admetos/sdk/records";
import { memoryStore } from "@admetos/sdk/storage";
import { notes } from "../../packages/conformance/templates/notes/src/contract.js";
import { recoverNote, saveNote } from "../../packages/conformance/templates/notes/src/client.js";
import { createService, createPublisher, registry } from "../../packages/conformance/templates/notes/src/server.js";
import type { DemoWorld } from "./demo.test.js";

type Run = () => Promise<Response>;
export type DirectoryBoundary = (path: string, run: Run) => Promise<Response>;
interface Scenario {
  product: Awaited<ReturnType<DemoWorld["register"]>>;
  installation: Installation;
  modern: boolean;
  agentId: string;
  bus: string;
  directory(callback: DirectoryBoundary): void;
}

const points = ["command", "directory", "exchange", "list", "save", "receipt", "grant", "event"] as const;
type Point = typeof points[number];
type Fault = "ok" | "down" | "503" | "slow" | "lost" | "duplicate" | "late";
type Case = { point: Point; fault: Fault };
function* cases(): Iterable<Case> {
  yield { point: "command", fault: "ok" };
  for (const point of points) {
    for (const fault of ["down", "503", "slow", "lost"] as const) yield { point, fault };
    if (["command", "save", "receipt", "event"].includes(point)) yield { point, fault: "duplicate" };
  }
  yield { point: "command", fault: "late" };
}

function counts() {
  return { command: 0, directory: 0, exchange: 0, list: 0, save: 0, receipt: 0, grant: 0, event: 0 };
}

// Sequentially open one synthetic exchange at a time. Report only counts and
// verdicts. The directory port never sees credentials or reads a request body.
class Interruption {
  called = counts();
  executed = counts();
  reached = 0;
  inCommand = false;
  sawDirectory = false;
  delayMs = 0;
  late?: Run;
  ok = true;

  constructor(readonly target: Case, readonly delay: number) {}

  async through(point: Point, run: Run): Promise<Response> {
    this.called[point]++;
    const execute = () => { this.executed[point]++; return run(); };
    if (point !== this.target.point || this.reached) return execute();
    this.reached++;
    const fault = this.target.fault;
    if (fault === "down") throw new TypeError("Local transport unavailable");
    if (fault === "503") return new Response(null, { status: 503 });
    if (fault === "slow") {
      const start = performance.now();
      // A timer can return a little early. Measure at the boundary.
      do {
        await new Promise(resolve => setTimeout(resolve, Math.ceil(this.delay - this.delayMs)));
        this.delayMs = performance.now() - start;
      } while (this.delayMs < this.delay);
    }
    if (fault === "late") {
      this.late = execute;
      throw new TypeError("Delivery still in flight");
    }
    const result = await execute();
    if (fault === "lost") {
      this.ok = result.ok;
      await result.body?.cancel();
      throw new TypeError("Local response lost");
    }
    if (fault === "duplicate") {
      const second = await execute();
      this.ok = result.ok && second.ok;
      await second.body?.cancel();
    }
    return result;
  }

  directory: DirectoryBoundary = (path, run) => {
    if (this.inCommand) {
      if (path === "/mcp/apps") {
        this.sawDirectory = true;
        return this.through("directory", run);
      }
      // Person callers can have a distinct step before listing.
      if (this.sawDirectory && path === "/oauth2/token") return this.through("exchange", run);
    }
    return run();
  };

  async send(run: Run) {
    const result = await this.through("command", async () => {
      this.inCommand = true;
      this.sawDirectory = false;
      try { return await run(); } finally { this.inCommand = false; }
    });
    // To exercise the first receipt read, always lose this successful reply.
    if (this.target.point === "receipt") {
      this.ok = result.ok;
      await result.body?.cancel();
      throw new TypeError("Read back this operation");
    }
    return result;
  }
}

export async function saveInterruptions(w: DemoWorld, s: Scenario) {
  const dir = process.env.ADMETOS_INTERRUPTION_REPORTS;
  const delay = dir ? 3000 : 5;
  const { product, installation, agentId, modern } = s;
  const orgId = installation.organizationId;
  const member = w.env.sqlite.prepare(`select m.userId, m.role, v.version as membershipVersion
    from member m join membershipVersion v on v.organizationId = m.organizationId and v.userId = m.userId
    where m.organizationId = ? and m.role = 'owner'`).get(orgId) as { userId: string; role: "owner"; membershipVersion: number };
  const { key } = await mintAccessKey(
    w.env.auth.security.db, (await w.env.auth.$context).adapter, w.env.auth.security.audit,
    { userId: member.userId, organizationId: orgId, name: "Field Notes", days: 1, scopes: ["org:read", "context:read", "context:write"] },
  );
  const store = memoryStore();
  store.transaction(tx => {
    registry.install(tx, { orgId, accountsId: installation.id, scopes: installation.scopes, expectedRevision: 0 });
    expect(registry.enroll(tx, { ...member, orgId })).toBe(true);
    expect(registry.admitAgent(tx, orgId, agentId)).toBe(true);
  });
  const protocol = modern ? { mcp: mcp20260728 } : {};
  const app = createService({
    ...protocol, store, issuer: ISSUER, jwks: w.jwks, lookup: () => null,
    permit: (_tx, { principal }) => principal.org.id === orgId &&
      (principal.kind === "person" ? principal.id === member.userId : principal.id === agentId),
  });
  const rows = [];
  for (const kind of ["person", "agent"] as const) {
    const token = kind === "person" ? key : (await w.governMints("acme", MCP_AUDIENCE)).access_token;
    const principal = { kind, id: kind === "person" ? member.userId : agentId };
    const caller = { orgId, principal, store: memoryStore() };
    for (const scenario of cases()) {
      const { point, fault } = scenario;
      const name = [kind, point, fault].join("-");
      const probe = new Interruption(scenario, delay);
      s.directory(probe.directory);
      const fetch: typeof globalThis.fetch = async (input, init) => {
        const run = () => w.gateway.fetch(new Request(input, init));
        if (typeof init?.body === "string" && JSON.parse(init.body).params?.name === "fieldnotes_save") {
          return probe.send(run);
        }
        return run();
      };
      const connect = () => connectGateway({ ...protocol, token, mode: "all", slug: "acme", fetch, onRequest() {} });
      w.appsByHost[new URL(notes.manifest.mcp.url).host] = async req => {
        const msg = await req.clone().json() as { method: string; params?: { name?: string } };
        const run = () => app.fetch(req.clone() as Request);
        if (probe.inCommand && msg.method === "tools/list") return probe.through("list", run);
        if (msg.params?.name === "save") return probe.through("save", run);
        if (msg.params?.name === "receipt") return probe.through("receipt", run);
        return run();
      };
      const urn = formatUrn(notes.manifest.id, "note", name);
      const expected = await expectCommit(notes, "save", { urn, requestId: name, version: 0, value: { text: name } },
        { orgId, principal, expectedVersion: 0 });
      const first = await saveNote(await connect(), caller, urn, name, name);
      const evidence = first.kind === "reconciliation" ? first.evidence?.kind : undefined;
      const check = first.kind === "reconciliation" ? first.check.kind : null;
      // The selected read must happen in the initial recovery, before a fresh client connects.
      if (point === "receipt") {
        expect(probe.reached, name).toBe(1);
        expect(first.kind, name).toBe("reconciliation");
        expect(evidence, name).toBe(["slow", "duplicate"].includes(fault) ? "match" : undefined);
      }
      if (first.kind === "result") expect(compareReceipt(expected, first.value).kind, name).toBe("match");
      if (fault === "late") {
        expect(evidence, name).toBe("missing");
        expect(probe.executed.save, name).toBe(0);
        const delayed = await probe.late!();
        expect(delayed.ok, name).toBe(true);
        await delayed.body?.cancel();
      }

      const canCommit = ["receipt", "grant", "event"].includes(point) ||
        ["ok", "duplicate", "slow", "late"].includes(fault) || (fault === "lost" && (point === "save" || point === "command"));
      const after = await connect();
      const recovered = await recoverNote(after, caller, urn, name);
      const repeat = await saveNote(after, caller, urn, name, name);
      const final = canCommit ? "match" : "missing";
      for (const answer of [recovered, repeat]) {
        expect(answer, name).toMatchObject({ kind: "reconciliation", evidence: { kind: final } });
      }
      const receipt = recovered.kind === "reconciliation" && recovered.evidence?.kind === "match"
        ? recovered.evidence.receipt : null;
      expect(compareReceipt(expected, receipt).kind, name).toBe(final);
      if (first.kind === "result") expect(first.value, name).toEqual(receipt);
      if (evidence === "match") expect(canCommit, name).toBe(true);
      if (canCommit && point !== "receipt" && fault !== "late") {
        expect(first.kind === "result" || evidence === "match", name).toBe(true);
      }
      expect(await after.call(notes, "get", { urn }), name).toMatchObject({
        kind: "result", value: canCommit ? { version: 1, value: { text: name } } : { version: 0, value: null },
      });

      let now = Date.now();
      const sent: EventEnvelope[] = [];
      const accepted: string[] = [];
      const offset = w.queued.length;
      const publisher = createPublisher({
        store, issuer: ISSUER, eventsUrl: s.bus, now: () => now, onRequest() {},
        clientId: product.clientId, clientSecret: product.clientSecret!,
        fetch: async (input, init) => {
          if (String(input).startsWith(ISSUER + "/")) return probe.through("grant", () => w.accountsFetch(input, init));
          sent.push(...JSON.parse(String(init?.body)).events);
          return probe.through("event", async () => {
            const result = await w.busFetch(input, init);
            if (result.ok) accepted.push(...(await result.clone().json() as { accepted: string[] }).accepted);
            return result;
          });
        },
      });
      const pending = (point === "grant" || point === "event") && ["down", "503", "lost"].includes(fault);
      const claimed = Number(canCommit);
      expect(await publisher.drain(), name).toMatchObject({ claimed, pending: Number(pending), sent: claimed - Number(pending) });
      expect((await publisher.drain()).claimed, name).toBe(0);
      if (pending) {
        expect(publisher.nextAttemptAt(), name).toBeGreaterThan(now);
        now = publisher.nextAttemptAt()!;
        expect(await publisher.drain(), name).toMatchObject({ claimed: 1, sent: 1 });
      }
      expect((await publisher.drain()).claimed, name).toBe(0);
      const fanouts = w.queued.slice(offset).filter(m => m.kind === "fanout");
      expect(fanouts, name).toHaveLength(claimed);
      if (receipt) {
        expect(receipt.eventId, name).toBeTruthy();
        expect(fanouts[0], name).toMatchObject({ id: receipt.eventId });
        expect(sent, name).toHaveLength(1 + Number(point === "event" && pending));
        for (const data of sent) {
          expect(data, name).toMatchObject({ id: receipt.eventId, orgid: orgId, subject: urn, data: { version: 1 } });
          expect(data, name).toEqual(sent[0]);
        }
        expect(accepted, name).toEqual(Array(1 + Number(point === "event" && ["lost", "duplicate"].includes(fault))).fill(receipt.eventId));
      } else {
        expect(sent, name).toHaveLength(0);
        expect(accepted, name).toHaveLength(0);
      }
      expect(probe.reached, name).toBe(1);
      expect(probe.ok, name).toBe(true);
      expect(probe.called.command, name).toBe(1);
      expect(probe.executed.save, name).toBe(claimed + Number(fault === "duplicate" && ["save", "command"].includes(point)));
      rows.push({ kind, point, fault, first: first.kind, check, evidence: evidence ?? null, final, pending,
        called: probe.called, executed: probe.executed, delayMs: Math.floor(probe.delayMs), accepted: accepted.length, fanouts: fanouts.length });
    }
  }
  expect(rows).toHaveLength(76);
  if (dir) writeFileSync(join(dir, modern ? "modern.json" : "handshake.json"),
    JSON.stringify({ node: process.version, modern, delay, rows }) + "\n", { flag: "wx" });
}
