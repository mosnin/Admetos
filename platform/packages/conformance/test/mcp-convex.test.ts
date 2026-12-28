import { expect, it } from "vitest";
import { defineTestApp } from "convex-test";
import { mcpDigest } from "@admetos/contracts";
import * as mcpCommands from "../templates/convex/mcpCommands.js";
import schema from "../templates/convex/schema.js";
import { convexMcpCommands, convexMcpReadRedemptions } from "../templates/convex/mcpAdapter.js";
import { verifyMcpReadRedemptions } from "../src/mcp-redemptions.js";
import { verifyMcpCommandOrder } from "../src/mcp-command-order.js";
import { verifyMcpCommands } from "../src/mcp-commands.js";

const { internal, createTest } = defineTestApp({ schema }).defineModules({ mcpCommands });

it("admits single-use reads through the internal Convex mutation and bounds cleanup by bucket", async () => {
  const t = createTest({ transactionLimits: true });
  const claims = await t.action(ctx => verifyMcpReadRedemptions({ open: () => convexMcpReadRedemptions(ctx, internal.mcpCommands) }));
  expect(claims).toMatchObject({ ok: true, contenders: 32, unique: 34, repeats: 65 });
  const now = Math.floor(Date.now() / 1000);
  const key = (bucket: string, i: number) => "sha256:" + bucket + String(i).padStart(63, "0");
  await t.run(async ctx => {
    for (const bucket of ["a", "f"]) for (let i = 0; i <= 9; i++) {
      await ctx.db.insert("mcpReadRedemptions", { ticket: key(bucket, i), expiresAt: i === 0 ? now - 500 : 1, bucket });
    }
  });
  const redeem = (ticket: string) => t.mutation(internal.mcpCommands.redeem, { ticket, expiresAt: now + 30 });
  expect(await redeem(key("a", 10))).toBe(true);
  expect(await redeem(key("a", 10))).toBe(false);
  const old = (await t.run(ctx => ctx.db.query("mcpReadRedemptions").collect())).filter(row => row.expiresAt < now);
  expect(old.filter(row => row.bucket === "a")).toHaveLength(2);
  expect(old.filter(row => row.bucket === "f")).toHaveLength(10);
  expect(old.map(row => row.ticket)).toContain(key("a", 0));
});

it("runs the actual internal Convex template and preserves unresolved operations through cleanup", async () => {
  const t = createTest({ transactionLimits: true });
  const check = await t.action(ctx => verifyMcpCommands({ open: () => convexMcpCommands(ctx, internal.mcpCommands) }));
  expect(check).toMatchObject({ ok: true, contenders: 8, completed: 1, unresolved: 2, observations: 11 });
  const all = () => t.run(ctx => ctx.db.query("mcpCommands").collect());
  const records = await all();
  expect(records).toHaveLength(3);
  const old = Date.now() - 40 * 86_400_000;
  await t.run(async ctx => {
    for (const row of records) await ctx.db.patch("mcpCommands", row._id, {
      startedAt: old, completedAt: row.completedAt === null ? null : old,
    });
  });
  expect(await t.mutation(internal.mcpCommands.prune, {})).toBe(1);
  expect((await all()).map(t => t.completedAt)).toEqual([null, null]);
  expect(await t.mutation(internal.mcpCommands.prune, {})).toBe(0);
  const order = await t.action(ctx => verifyMcpCommandOrder({ open: () => convexMcpCommands(ctx, internal.mcpCommands) }));
  expect(order.ok).toBe(true);
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_CONVEX_ORDER " + JSON.stringify(order));
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_CONVEX " + JSON.stringify(check));
});

it("refuses a malformed address and a duplicated document without issuing a new reservation", async () => {
  const t = createTest();
  const operation = await mcpDigest("command"), digest = await mcpDigest("input");
  const address = { orgId: "org_demo", operation };
  const write = { ...address, digest };
  await expect(t.mutation(internal.mcpCommands.reserve, { ...write, orgId: "" })).rejects.toThrow();
  await expect(t.mutation(internal.mcpCommands.reserve, { ...write, digest: "missing" })).rejects.toThrow();
  await t.run(async ctx => {
    for (let i = 0; i < 2; i++) await ctx.db.insert("mcpCommands", { ...write, startedAt: Date.now(), completedAt: null });
  });
  await expect(t.mutation(internal.mcpCommands.reserve, write)).rejects.toThrow();
  await expect(t.mutation(internal.mcpCommands.complete, write)).rejects.toThrow();
  await expect(t.query(internal.mcpCommands.observe, address)).rejects.toThrow();
  expect((await t.run(ctx => ctx.db.query("mcpCommands").collect())).map(row => row.completedAt)).toEqual([null, null]);
});
