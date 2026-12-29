/**
 * Rehearse fixed, metered reads across independent product services.
 * All credentials, stores and account links in this file are disposable.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { decodeJwt } from "jose";
import { expect } from "vitest";
import { federatedToolName, formatMcpReadList, mcpDigest } from "@admetos/contracts";
import { MCP_READ_REDEMPTIONS_SQL, sqliteMcpReadRedemptions, type McpReadRedemptions } from "@admetos/sdk/mcp";
import { selectPreparedReads } from "@admetos/sdk/mcp-client";
import type { AdapterExample } from "./mcp-adapter-fixture.js";
import { createReadNetwork, type ReadNetworkIdentity } from "./mcp-read-network.js";

export type TicketFactory = (
  identity: ReadNetworkIdentity, redemptions: McpReadRedemptions,
) => AdapterExample | Promise<AdapterExample>;

type Phase = "deliver" | "lost" | "withdraw";
const phases: Phase[] = ["deliver", "lost", "withdraw"];
const result = async (res: Response) => (await res.clone().json() as { result: unknown }).result;

async function pair(
  create: TicketFactory, file: string, identity: ReadNetworkIdentity, cleanup: Array<() => void | Promise<void>>,
) {
  const make = async (id: number) => {
    const db = new DatabaseSync(file);
    cleanup.push(() => db.close());
    if (!id) db.exec(MCP_READ_REDEMPTIONS_SQL);
    const primary = sqliteMcpReadRedemptions(db);
    const product = await create(identity, {
      async redeem(ticket, expires) {
        if (!pending) throw Error("Unexpected ticket");
        return pending(id, primary, ticket, expires);
      },
    });
    cleanup.push(() => product.dispose?.());
    return { db, product };
  };
  type Redemption = (id: number, primary: McpReadRedemptions, ticket: string, expires: number) => Promise<boolean>;
  let pending: Redemption | undefined;
  const a = await make(0), b = await make(1);
  const { catalog, arguments: args, expected } = a.product;
  const [only] = catalog.mcp.tools;
  if (!only || catalog.tools.length !== 1 || only.output !== "untrusted" || only.readTicket !== "fixed-single-use" ||
      !only.access?.principals.includes("person")) throw Error("Expose one fixed single-use person read");
  expect(b.product.catalog.mcp).toEqual(catalog.mcp);
  expect(b.product.arguments).toEqual(args);
  expect(b.product.expected).toEqual(expected);
  const app = catalog.appId;
  const denied = {
    _meta: { "io.modelcontextprotocol/serverInfo": { name: app, version: expect.any(String) } },
    resultType: "complete", isError: true, content: [{ type: "text", text: "Read grant unavailable. Do not repeat this request." }],
  };
  const name = federatedToolName(app, only.name);
  const queries = () => a.product.queries() + b.product.queries();
  const records = () => b.db.prepare("select ticket, expires_at from admetos_mcp_read_redemptions").all();
  expect(queries()).toBe(0);
  expect(records()).toHaveLength(0);
  let completed = 0;
  async function race(req: Request, phase: Phase) {
    expect(phases[completed]).toBe(phase);
    const token = decodeJwt(req.headers.get("authorization")!.slice(7));
    expect(token.admetos_mcp).toMatchObject({ purpose: "call", tool: only!.name, effect: "read",
      singleUse: true, fixedInput: { v: 1, app } });
    const ticket = await mcpDigest(["admetos.mcp-read-ticket/v1", identity.issuer, app, token.jti]);
    const before = queries();
    const entrants = new Set<number>();
    const winners: number[] = [];
    let open!: () => void;
    const ready = new Promise<void>(resolve => { open = resolve; });
    // Both verifiers and both local ACL checks finish before either
    // connection is allowed to commit. Never depend on scheduler order.
    const timeout = setTimeout(open, 2000);
    pending = async (id, primary, actual, expiry) => {
      if (ticket !== actual || token.exp !== expiry || entrants.has(id)) throw Error("Invalid ticket");
      entrants.add(id);
      if (entrants.size === 2) open();
      await ready;
      if (entrants.size !== 2 || !await primary.redeem(actual, expiry)) return false;
      winners.push(id);
      if (phase === "lost") throw Error("Commit succeeded. Reply lost.");
      return true;
    };
    try {
      if (phase === "withdraw") {
        a.product.withdrawDuringNextRead();
        b.product.withdrawDuringNextRead();
      }
      const body = await req.clone().arrayBuffer();
      const copy = () => new Request(req.url, { method: req.method, headers: req.headers, body, signal: req.signal });
      const responses = await Promise.all([a.product.fetch(copy()), b.product.fetch(copy())]);
      expect([...entrants].sort()).toEqual([0, 1]);
      expect(winners).toHaveLength(1);
      const winner = winners[0]!;
      const delivered = responses[winner]!;
      expect(await result(responses[1 - winner]!)).toEqual(denied);
      expect(await result(delivered)).toMatchObject(phase === "deliver" ? { structuredContent: expected } :
        phase === "lost" ? denied : { isError: true });
      expect(queries()).toBe(before + Number(phase !== "lost"));
      expect(records()).toHaveLength(completed + 1);
      expect(records()).toContainEqual({ ticket, expires_at: token.exp });

      // Reopen on a fresh connection and a new ACL instance with access.
      // A spent ticket must remain spent even after a process replacement.
      const db = new DatabaseSync(file);
      let fresh: AdapterExample | undefined;
      try {
        fresh = await create(identity, sqliteMcpReadRedemptions(db));
        expect(await result(await fresh.fetch(req))).toEqual(denied);
        expect(fresh.queries()).toBe(0);
      } finally {
        try { await fresh?.dispose?.(); } finally { db.close(); }
      }
      completed++;
      return delivered;
    } finally { pending = undefined; clearTimeout(timeout); open(); }
  }
  return { app, name, catalog, args, expected, scopes: only.access.scopes, queries, race,
    list: (req: Request) => a.product.fetch(req), count: () => completed };
}

export async function exerciseMcpTicketAdapters(factories: readonly TicketFactory[]) {
  const products: Awaited<ReturnType<typeof pair>>[] = [];
  const n = factories.length;
  if (n < 2 || n > 12) throw Error("Supply 2–12 local product fixtures");
  const network = await createReadNetwork();
  const cleanup: Array<() => void | Promise<void>> = [() => { network.close(); }];
  try {
    const dir = mkdtempSync(join(tmpdir(), "admetos-ticket-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    let phase: Phase = "deliver";
    const failures: unknown[] = [];
    for (const [i, create] of factories.entries()) {
      const service = await pair(create, join(dir, i + ".sqlite"), network.identity, cleanup);
      products.push(service);
      await network.add(service.catalog, { async fetch(req) {
        try {
          return await (req.headers.get("mcp-method") === "tools/list" ? service.list(req) : service.race(req, phase));
        } catch (error) { failures.push(error); throw error; }
      } });
    }
    const rows = products.map(({ name, scopes }) => ({ name, scopes }));
    const list = formatMcpReadList({ principal: "person", rows });
    const readGrantLimit = String(phases.length * n);
    const readInputs = JSON.stringify(Object.fromEntries(products.map(p => [p.name, p.args])));
    for (const options of [{}, { readGrantLimit }, { readInputs }]) {
      expect((await network.propose(list, options)).status).toBe(400);
    }
    const key = await network.issue(rows, { readInputs, readGrantLimit });
    const first = key.replica(), second = key.replica();
    const checked = await first.prepareReadList({ ...key.auth(), list, principal: "person" });
    if (failures.length) throw failures[0];
    expect(checked.complete).toBe(true);
    expect(key.used()).toBe(0);
    const select = (group: typeof products) => ({
      ...key.auth(), prepared: selectPreparedReads(checked, group.map(p => p.name)),
      reads: group.map(p => ({ name: p.name, arguments: p.args })),
    });
    const wrong = select(products.slice(0, 2));
    wrong.reads[0]!.arguments = { ...wrong.reads[0]!.arguments, unexpected: true };
    await expect(async () => second.readGroup(wrong)).rejects.toThrow(/independent reads/);
    // Change a value, keeping the same input names. This reaches the
    // gateway and exercises its signed input check before policy.
    let inputDenials = 0;
    for (const [index, p] of products.entries()) {
      const field = Object.keys(p.args)[0];
      if (!field) continue;
      const changed = select([p, products[(index + 1) % n]!]);
      changed.reads[0]!.arguments = { ...p.args, [field]: "changed-reference" };
      expect(await second.readGroup(changed)).toMatchObject({ status: "refused", reason: "confirmation" });
      inputDenials++;
    }
    expect(key.used()).toBe(0);
    expect(key.policy.requests).toHaveLength(0);
    expect(network.calls).toHaveLength(0);
    const receipts = new Set<string>();
    for (const [i, mode] of phases.entries()) {
      phase = mode;
      for (let j = 0; j < n;) {
        const group = products.slice(j, j + (n - j === 4 ? 2 : 3));
        const result = await (i % 2 ? first : second).readGroup(select(group));
        if (failures.length) throw failures[0];
        if (result.status !== "returned") throw Error("Approved group refused");
        expect(result.complete).toBe(phase === "deliver");
        expect(result.outcomes).toHaveLength(group.length);
        for (const [k, row] of result.outcomes.entries()) {
          const p = group[k]!;
          expect(row.name).toBe(p.name);
          if (phase === "deliver") expect(row).toMatchObject({ state: "success", structuredContent: p.expected });
          else expect(row).toEqual({ name: p.name, receipt: row.receipt, state: "tool_error" });
          expect(receipts.has(row.receipt)).toBe(false);
          receipts.add(row.receipt);
        }
        j += group.length;
        expect(key.used()).toBe(receipts.size);
      }
      for (const p of products) {
        expect(p.count()).toBe(i + 1);
        expect(p.queries()).toBe(phase === "withdraw" ? 2 : 1);
      }
    }
    const blocked = await first.readPrepared(select(products.slice(0, 1)));
    expect(blocked.outcomes).toEqual([expect.objectContaining({ state: "http_error", status: 401 })]);
    expect(key.policy.requests).toHaveLength(3 * n);
    expect(network.calls).toHaveLength(3 * n);
    expect(receipts.size).toBe(3 * n);
    return { products: n, inputDenials, issued: receipts.size, delivered: n, competingClaims: 6 * n, restartDenials: 3 * n,
      lostAcknowledgments: n, lateWithdrawals: n, exhausted: true, approved: false, live: false };
  } finally {
    const failures: unknown[] = [];
    for (const close of cleanup.reverse()) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "Adapter cleanup failed");
  }
}
