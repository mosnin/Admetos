import { describe, expect, it } from "vitest";
import { DRIVE_DEFAULT_QUOTA, type CapacityCommand, type CapacityReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { setQuota, usage, startUpload, abortUpload, sweep } from "../src/drive.js";
import { ADA, BOB, ORG, OTHER_ORG, person, world } from "./harness.js";

const GiB = 1024 ** 3;
const owner = person(ADA, "owner"),
  member = person(BOB),
  other = person("usr_casey");
async function setup() {
  const w = world(),
    d = w.drive;
  await setQuota(d, owner, GiB);
  const run = <T extends CapacityCommand>(a: T, p = member) => command(d, p, a) as Promise<CapacityReplies[T["op"]]>;
  const ask = { op: "askCapacity", wanted: 3 * GiB, prior: GiB, reason: "project" } as const;
  const decide = (id: string, accept = true) => ({ op: "decideCapacity" as const, id, accept, prior: GiB, wanted: 3 * GiB });
  const list = (p = member) => run({ op: "capacityRequests" }, p);
  return { ...w, d, run, ask, decide, list };
}
describe("workspace capacity requests", () => {
  it("shows managers only pending requests and keeps the rate, usage and wallet hold independent", async () => {
    const { raw, run, d, ask, list, usageRow, decide, audit } = await setup();
    const ticket = await startUpload(d, owner, { name: "Private payroll.pdf", space: { kind: "private", userId: ADA }, bytes: 1024 });
    const { id } = await run(ask);
    await expect(run(ask)).rejects.toMatchObject({ code: "conflict" });
    expect((await list()).own).toMatchObject({ id, state: "pending" });
    expect(await list(other)).toMatchObject({ requests: [] });
    expect((await list(other)).own).toBeUndefined();
    const queue = await list(owner);
    expect(queue.requests).toHaveLength(1);
    expect(JSON.stringify(queue)).not.toContain("payroll");
    expect(queue).toMatchObject({ current: GiB, occupied: 1024, ceiling: DRIVE_DEFAULT_QUOTA.team });
    expect(await usage(d, owner)).toMatchObject({ storageRequests: 1 });
    await expect(run(decide(id), other)).rejects.toMatchObject({ code: "forbidden" });
    await expect(run(decide(id), person(BOB, "admin"))).rejects.toMatchObject({ code: "conflict" });
    await expect(run(decide(id), person(ADA, "owner", OTHER_ORG))).rejects.toMatchObject({ code: "conflict" });
    await expect(run({ ...decide(id), wanted: 4 * GiB }, owner)).rejects.toMatchObject({ code: "conflict" });
    raw.prepare("UPDATE org_usage SET writes_held=1 WHERE org_id=?").run(ORG);
    const duplicate = await Promise.allSettled([run(decide(id), owner), run(decide(id), person("usr_reviewer", "admin"))]);
    expect(duplicate.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(usageRow()).toMatchObject({ quota_bytes: 3 * GiB, reserved_bytes: 1024, writes_held: 1 });
    expect((await list(owner)).requests).toEqual([]);
    expect((await list()).own).toMatchObject({ id, seen: false, state: "approved" });
    expect(await usage(d, member)).toMatchObject({ storageRequests: 1 });
    await expect(run({ op: "readCapacity", id }, other)).rejects.toMatchObject({ code: "conflict" });
    await run({ op: "readCapacity", id });
    expect((await usage(d, member)).storageRequests).toBeUndefined();
    expect(audit().filter((a) => a.action === "quota.set")).toHaveLength(2);
    await abortUpload(d, ticket.uploadId, ticket.token);
  });
  it("invalidates competing limits, including a later return to the same amount, and rejects a stale settings form", async () => {
    const { d, run, ask, usageRow, decide, list } = await setup();
    const a = await run(ask),
      b = await run(ask, other);
    await setQuota(d, owner, 2 * GiB, GiB);
    await expect(setQuota(d, owner, 10 * GiB, GiB)).rejects.toMatchObject({ code: "conflict" });
    await setQuota(d, owner, GiB, 2 * GiB);
    for (const item of [a, b]) await expect(run(decide(item.id), owner)).rejects.toMatchObject({ code: "conflict" });
    expect((await list()).own?.state).toBe("changed");
    const c = await run(ask),
      e = await run(ask, other);
    await run(decide(c.id), owner);
    await expect(run(decide(e.id), owner)).rejects.toMatchObject({ code: "conflict" });
    expect((await list(other)).own?.state).toBe("changed");
    expect(usageRow()?.quota_bytes).toBe(3 * GiB);
  });
  it("checks scope, hard ceiling, withdrawal, expiry, decline and eventual cleanup", async () => {
    const { d, raw, clock, run, ask, usageRow, decide, list } = await setup();
    await expect(run(ask, owner)).rejects.toMatchObject({ code: "forbidden" });
    await expect(run(ask, { ...member, personal: true } as typeof member)).rejects.toMatchObject({ code: "forbidden" });
    await expect(run(ask, { ...member, scopes: ["drive:read"] } as typeof member)).rejects.toMatchObject({ code: "forbidden" });
    await expect(run({ ...ask, wanted: DRIVE_DEFAULT_QUOTA.team + 1 })).rejects.toMatchObject({ code: "invalid" });
    await expect(run({ ...ask, wanted: GiB })).rejects.toMatchObject({ code: "invalid" });
    const { id } = await run(ask);
    await expect(run({ op: "withdrawCapacity", id }, other)).rejects.toMatchObject({ code: "conflict" });
    await run({ op: "withdrawCapacity", id });
    await expect(run(decide(id), owner)).rejects.toMatchObject({ code: "conflict" });
    const b = await run(ask);
    await run(decide(b.id, false), owner);
    expect((await list()).own?.state).toBe("declined");
    const c = await run(ask);
    clock.t += 7 * 86400000;
    await expect(run(decide(c.id), owner)).rejects.toMatchObject({ code: "conflict" });
    expect((await list()).own?.state).toBe("expired");
    expect(usageRow()?.quota_bytes).toBe(GiB);
    clock.t += 31 * 86400000;
    await sweep(d);
    expect(raw.prepare("SELECT * FROM files_capacity_request").all()).toEqual([]);
  });
  it("forgets departed members and erases remaining requests at workspace closure", async () => {
    const { raw, clock, run, ask, usageRow, decide, list } = await setup();
    const { id } = await run(ask);
    await run(ask, other);
    raw.prepare("INSERT INTO departed(org_id,user_id,at) VALUES(?,?,?)").run(ORG, BOB, clock.t);
    await expect(run(decide(id), owner)).rejects.toMatchObject({ code: "conflict" });
    await expect(run(ask)).rejects.toMatchObject({ code: "conflict" });
    expect((await list(owner)).requests).toHaveLength(1);
    raw.prepare("UPDATE org_usage SET deleting=1 WHERE org_id=?").run(ORG);
    expect(raw.prepare("SELECT * FROM files_capacity_request").all()).toEqual([]);
    expect(usageRow()?.quota_bytes).toBe(GiB);
  });
});
