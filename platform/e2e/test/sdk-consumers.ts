import { expect } from "vitest";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import type { Installation } from "@admetos/accounts/src/installations.js";
import { EVENTS_AUDIENCE, MCP_AUDIENCE } from "@admetos/contracts";
import { appToken } from "@admetos/sdk";
import { consumerRegistry, pullConsumer } from "@admetos/sdk/consumers";
import { memoryStore } from "@admetos/sdk/storage";
import {
  approvePosition, completed, completionCount, followingNotes, openTaskWorker,
  requestPosition, taskAccess, withdrawPosition,
} from "../../packages/conformance/templates/notes/src/worker.js";
import type { DemoWorld } from "./demo.test.js";

interface Scenario {
  product: Awaited<ReturnType<DemoWorld["register"]>>;
  installation: Installation;
  bus: string;
  filters: readonly string[];
  advance(ms: number): void;
  withdraw(): Promise<void>;
}

export async function taskExample(w: DemoWorld, s: Scenario) {
  const { product, installation, filters } = s;
  const { organizationId: orgId, appId } = installation;
  expect(appId).toBe(followingNotes.manifest.id);
  expect(followingNotes.manifest.events.subscribes.map(sub => sub.filter)).not.toContain(completed);
  expect(installation.subscribes).toContain(completed);
  expect(filters).toContain(completed);
  const store = memoryStore();
  const grant = store.transaction(tx => taskAccess.install(tx, {
    orgId, accountsId: installation.id, scopes: installation.scopes, expectedRevision: 0,
  }));
  const machine = await appToken({
    issuer: ISSUER, clientId: product.clientId, clientSecret: product.clientSecret!,
    org: orgId, resource: EVENTS_AUDIENCE, scopes: ["events:subscribe"], fetch: w.accountsFetch,
  });
  const connection = { orgId, baseUrl: s.bus, fetch: w.busFetch, token: machine.access_token };
  const position = await requestPosition(connection);
  const { binding } = position;
  expect(position.created).toBe(true);
  expect(await requestPosition(connection)).toMatchObject({ created: false, binding });
  const registry = consumerRegistry({ ...connection, appId });
  expect(await registry.list()).toEqual([binding]);
  await expect(registry.ensure("wider", { filter: "com.admetos.operate.*", start: "now" })).rejects.toMatchObject({ status: 403 });
  store.transaction(tx => approvePosition(tx, orgId, binding, grant, filters));
  const client = pullConsumer({ ...connection, binding });

  const task = "urn:admetos:operate:task:launch";
  const agent = (await w.governMints("acme", MCP_AUDIENCE)).access_token;
  async function complete(title: string) {
    const r = await w.rpc(agent, "acme", "tools/call", {
      name: "operate_complete_task", arguments: { task, title },
    });
    expect(r.status).toBe(200);
    expect(r.json.error).toBeUndefined();
    expect(r.json.result?.isError).not.toBe(true);
  }
  const count = () => store.transaction(tx => completionCount(tx, orgId, task));
  let drop: "before" | "after" | null = "before";
  const accepted: number[] = [];
  const worker = openTaskWorker({
    ...connection, async fetch(url, init) {
      if (!String(url).endsWith("/ack")) return w.busFetch(url, init);
      const fault = drop;
      drop = null;
      if (fault === "before") throw new Error("Request dropped");
      const response = await w.busFetch(url, init);
      accepted.push(response.status);
      if (fault === "after") throw new Error("Reply dropped");
      return response;
    },
  }, store);

  await complete("First");
  await complete("Again");
  const lost = await worker.run();
  expect(lost.results).toMatchObject([{ local: "applied", settlement: "unconfirmed" }]);
  expect(count()).toBe(1);
  expect((await worker.run()).results).toEqual([]); // same subject held
  expect(accepted).toHaveLength(0);
  s.advance(61_000);
  const again = await worker.run();
  expect(again.results).toMatchObject([{
    eventId: lost.results[0]!.eventId, attempt: 2, local: "duplicate", settlement: "accepted",
  }]);
  expect(count()).toBe(1);
  drop = "after";
  expect((await worker.run()).results).toMatchObject([{ attempt: 1, local: "applied", settlement: "unconfirmed" }]);
  expect(count()).toBe(2);
  expect(accepted).toEqual([200, 200]);
  expect((await client.status()).lag.pending).toBe(0);
  s.advance(61_000);
  expect((await worker.run()).results).toEqual([]);

  // Local withdrawal wins before commit, even while the machine token works.
  await complete("After withdrawal");
  store.transaction(tx => withdrawPosition(tx, orgId, binding.id));
  expect((await worker.run()).results).toMatchObject([{ local: "withdrawn", settlement: "not_sent" }]);
  expect(count()).toBe(2);
  expect(() => openTaskWorker(connection, store)).toThrow(/No active/);
  await s.withdraw();
  await expect(worker.run()).rejects.toMatchObject({ status: 403 });
  await expect(client.status()).rejects.toMatchObject({ status: 403 });
  expect(count()).toBe(2);
  expect(JSON.stringify(store.snapshotForTests())).not.toContain(machine.access_token);
}
