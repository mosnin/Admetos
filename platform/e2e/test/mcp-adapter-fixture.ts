/**
 * Exercise actual gateway and Accounts paths with disposable linked reads.
 * Use imported, trusted test code and synthetic data only. No dynamic
 * module loaders, external services or production policy decisions.
 */
import { expect } from "vitest";
import { federatedToolName, type McpReadGroup } from "@admetos/contracts";
import type { McpCatalog } from "@admetos/sdk/mcp";
import { selectPreparedReads } from "@admetos/sdk/mcp-client";
import { createReadNetwork, type ReadNetworkIdentity } from "./mcp-read-network.js";

type Data = Record<string, unknown>;
export interface AdapterExample {
  catalog: McpCatalog;
  fetch(req: Request): Promise<Response>;
  arguments: Data;
  expected: Data;
  /** Counter at the entrance to the read query, before its final ACL. */
  queries(): number;
  /** Remove this link inside the next query, before returning any value.
   * Future lookups must see it as inactive. Use disposable storage. */
  withdrawDuringNextRead(): void;
  dispose?(): void | Promise<void>;
}
export type AdapterFactory = (identity: ReadNetworkIdentity) => AdapterExample | Promise<AdapterExample>;

export async function exerciseMcpReadAdapters(factories: readonly AdapterFactory[]) {
  if (factories.length < 2 || factories.length > 12) throw Error("Supply 2–12 local product fixtures");
  const network = await createReadNetwork();
  const instances: AdapterExample[] = [];
  try {
    for (const factory of factories) {
      const product = await factory(network.identity);
      instances.push(product);
      const { catalog } = product;
      const [only] = catalog.mcp.tools;
      if (!only || catalog.tools.length !== 1 || !only.access?.principals.includes("person") || only.output !== "untrusted") {
        throw Error("Expose one explicitly permitted untrusted read per fixture");
      }
      expect(product.queries()).toBe(0);
      await network.add(catalog, product);
    }
    const products = instances.map(product => {
      const app = product.catalog.appId;
      const tool = product.catalog.mcp.tools[0]!;
      return { name: federatedToolName(app, tool.name), app, tool: tool.name,
        scopes: tool.access!.scopes, product };
    });
    const { list, auth, replica, policy, directories, revoke } =
      await network.issue(products.map(({ name, scopes }) => ({ name, scopes })));
    const a = replica(), b = replica();
    const inspection = await a.prepareReadList({ ...auth(), list, principal: "person" });
    if (!inspection.complete) throw Error("Product discovery and reviewed declarations disagree");
    expect(inspection.reads.map(row => row.name)).toEqual(products.map(p => p.name).sort());
    expect(inspection.plan.productListings).toBe(products.length);
    for (const product of products) {
      expect(network.listings.find(x => x.app === product.app)).toMatchObject({
        names: [product.tool], selected: [product.tool], scopes: [...product.scopes].sort(),
      });
    }
    expect(network.calls).toHaveLength(0);
    expect(policy.requests).toHaveLength(0);
    const counters = () => products.map(({ product }) => product.queries());
    expect(counters()).toEqual(products.map(() => 0));
    const receipts = new Set<string>();
    const queries = new Map<string, number>();
    let delivered = 0, initialGroups = 0, partial = 0, stopped = 0;
    const select = (members: typeof products) => ({
      prepared: selectPreparedReads(inspection, members.map(p => p.name)),
      reads: members.map(p => ({ name: p.name, arguments: p.product.arguments })),
    });
    const check = (members: typeof products, result: McpReadGroup, lose?: string) => {
      if (result.status !== "returned") throw Error("Unexpected preflight refusal");
      expect(result.complete).toBe(!lose);
      expect(result.outcomes.map(row => row.name)).toEqual(members.map(p => p.name));
      for (const [i, row] of result.outcomes.entries()) {
        const { product, app, tool, name } = members[i]!;
        expect(receipts.has(row.receipt)).toBe(false);
        receipts.add(row.receipt);
        queries.set(app, (queries.get(app) ?? 0) + 1);
        if (name === lose) {
          expect(row).toEqual({ name, receipt: row.receipt, state: "tool_error" });
          continue;
        }
        if (row.state !== "success") throw Error("A neighboring query could not be confirmed");
        expect(row.untrustedOutput).toMatchObject({ app, tool });
        expect(row.structuredContent).toEqual(product.expected);
        expect(row.text).toEqual([JSON.stringify(row.structuredContent)]);
        delivered++;
      }
      for (const { app, product } of products) expect(product.queries()).toBe(queries.get(app) ?? 0);
    };
    // No isolated remainder. Use a pair when four reads remain.
    for (let i = 0; i < products.length;) {
      const members = products.slice(i, i + (products.length - i === 4 ? 2 : 3));
      const request = select(members);
      check(members, await b.readGroup({ ...auth(), ...request }));
      initialGroups++;
      i += members.length;
    }
    // Withdraw in invocation order, alternating the affected position.
    // A healthy neighbor becomes the next case. The final one survives.
    for (let i = 0; i + 1 < products.length; i++) {
      const affected = products[i]!;
      const members = products.slice(i, i + 2);
      if (i % 2) members.reverse();
      const request = select(members);
      affected.product.withdrawDuringNextRead();
      check(members, await b.readGroup({ ...auth(), ...request }), affected.name);
      partial++;
      const before = { requests: policy.requests.length, calls: network.calls.length, counters: counters() };
      const held = await a.readGroup({ ...auth(), ...request });
      expect(held).toMatchObject({ status: "refused", reason: "confirmation", complete: false });
      expect(policy.requests).toHaveLength(before.requests);
      expect(network.calls).toHaveLength(before.calls);
      expect(counters()).toEqual(before.counters);
      stopped++;
    }
    const last = products.at(-1)!;
    const request = select([last]);
    const alive = await b.readPrepared({ ...auth(), ...request });
    expect(alive.complete).toBe(true);
    const [one] = alive.outcomes;
    if (one?.state !== "success") throw Error("The surviving product is inaccessible");
    expect(one.result.structuredContent).toEqual(last.product.expected);
    expect(receipts.has(one.receipt)).toBe(false);
    receipts.add(one.receipt);
    delivered++;
    const before = { count: counters(), directories: directories.length };
    await revoke();
    const blocked = await a.readPrepared({ ...auth(), ...request });
    expect(blocked.outcomes).toEqual([expect.objectContaining({ state: "http_error", status: 401 })]);
    expect(directories).toHaveLength(before.directories);
    expect(counters()).toEqual(before.count);
    expect(policy.requests).toHaveLength(receipts.size);
    expect(network.calls).toHaveLength(receipts.size);
    expect(before.count.reduce((n, k) => n + k, 0)).toBe(receipts.size);
    // Review + first execution + two checks per pair twice + last survivor.
    expect(network.listings).toHaveLength(2 * products.length + 4 * (products.length - 1) + 1);
    return { products: products.length, initialGroups, partial, stopped, delivered, decisions: receipts.size,
      productLists: network.listings.length, revoked: true, approved: false, live: false };
  } finally {
    try {
      for (const instance of instances) await instance.dispose?.();
    } finally { network.close(); }
  }
}
