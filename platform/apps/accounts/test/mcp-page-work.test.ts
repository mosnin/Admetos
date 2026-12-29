import { expect, it, vi } from "vitest";
import { MCP_CATALOG_PAGE_SIZE, MCP_READ_LIST_APPS, mcpAccess } from "@admetos/contracts";
import { catalogWindow, permitted } from "../src/mcp-directory.js";
import type { Subject } from "../src/mcp.js";
import { org, setup } from "./helpers.js";
import { registerDirectory } from "./mcp-page-fixture.js";

const bench = process.env.MCP_PAGE_WORK === "1";
const fixtures = [
  // A final space on the serialized metadata leaves valid JSON but
  // prevents admission to the compilation cache in either treatment.
  { key: "full", count: 20, tools: 500, every: 1, maxTools: 2048, size: MCP_CATALOG_PAGE_SIZE },
  { key: "editor", count: 13, tools: 500, every: 1, maxTools: 1000, size: MCP_READ_LIST_APPS },
  { key: "narrow", count: 20, tools: 500, every: 4, maxTools: 2048, size: MCP_CATALOG_PAGE_SIZE },
  { key: "small", count: 24, tools: 32, every: 1, maxTools: 2048, size: MCP_CATALOG_PAGE_SIZE },
];

function viewer(acme: Awaited<ReturnType<typeof org>>): Subject {
  return {
    kind: "person", org: { id: acme.id, name: "Acme", slug: "acme", role: "owner" }, userId: acme.owner.id,
    scopes: ["context:read"], clientId: "fixture", exp: 2_000_000_000,
  };
}

it.each(fixtures)("bounds projection work for $key page", async ({ key, count, tools, every, maxTools, size }) => {
  const env = await setup();
  try {
    const acme = await org(env, "acme");
    registerDirectory(env, acme, Array(count).fill(tools), i => i % every === 0 ? tools : 0, key === "small" ? "" : " ");
    const who = viewer(acme);
    const access = mcpAccess([]);
    async function page(eager: boolean) {
      let opened = 0;
      let batches = 0;
      const t = performance.now();
      const result = await catalogWindow(env.auth.security.db, acme.id, undefined, undefined, size, async rows => {
        opened += rows.length;
        batches++;
        return permitted(rows, who, access);
      }, { maxTools, prefetchTools: eager ? Infinity : undefined, reach: { scopes: who.scopes, agent: false } });
      const time = performance.now() - t;
      return { time, opened, batches, result };
    }
    const eager = await page(true);
    const limited = await page(false);
    expect(limited.result).toEqual(eager.result);
    const expected = JSON.stringify(eager.result);
    const visible = Math.ceil(count / every);
    const returned = Math.min(visible, Math.floor(maxTools / tools));
    expect(eager.result.apps).toHaveLength(returned);
    expect(eager.result.next).toBe(visible > returned ? eager.result.apps.at(-1)!.id : undefined);
    expect(eager.opened).toBe(count);
    expect(limited.opened).toBe(visible > returned ? returned * every + 1 : count);
    if (!bench) return;
    const trials = [];
    for (let i = 0; i < 24; i++) {
      const eagerFirst = i % 2 === 0;
      const a = await page(eagerFirst);
      const b = await page(!eagerFirst);
      const [x, y] = eagerFirst ? [a, b] : [b, a];
      expect(JSON.stringify(x.result) === expected && JSON.stringify(y.result) === expected).toBe(true);
      expect([x.opened, x.batches, y.opened, y.batches]).toEqual([eager.opened, eager.batches, limited.opened, limited.batches]);
      if (i >= 4) trials.push([Number(eagerFirst), x.time, y.time]);
    }
    console.log("MCP_PAGE_WORK " + JSON.stringify({ key, count, tools, every, maxTools, size, returned,
      opened: [eager.opened, limited.opened], batches: [eager.batches, limited.batches], trials }));
  } finally { env.sqlite.close(); }
}, bench ? 240_000 : 30_000);
