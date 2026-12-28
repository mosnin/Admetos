import { describe, it, expect } from "vitest";
import type { AccountCopyCommand, AccountCopyReplies, CopyDestination } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { purge, readContent, renameFile, trash, writeFile, usage, sweep } from "../src/drive.js";
import type { Person } from "../src/guest.js";
import { ADA, BOB, ORG, OTHER_ORG, PERSONAL_ORG, world, person, text } from "./harness.js";
const actor = (p: Person) => ({ workspace: p.orgId, person: p.userId });
const browser = (user: string, role: Person["role"], org: string, key: string, personal = false): Person =>
  ({ ...person(user, role, org, { personal }), filesSession: key.repeat(43) }) as Person;
const email = (p: Person) => (p.userId === ADA ? "ada@example.test" : "bob@example.test");
const as = (user: Person, input: AccountCopyCommand) => ({ ...input, actor: actor(user) });
const sender = browser(ADA, "owner", ORG, "s"),
  recipient = browser(BOB, "owner", PERSONAL_ORG, "r");
const own = browser(ADA, "member", OTHER_ORG, "o");
const trust = browser(ADA, "admin", OTHER_ORG, "t");
const target = { ...recipient, personal: true };
async function setup(bytes = text("Only my client")) {
  const w = world(),
    d = w.drive;
  const run = <C extends AccountCopyCommand>(p: Person, op: C, verified = email(p)) =>
    command(d, p, op, verified ? { verifiedEmail: verified } : {}) as Promise<AccountCopyReplies[C["op"]]>;
  const policy = (p: Person, revision = 0, transfers = true) =>
    command(d, p, { op: "devicePolicy", actor: actor(p), revision, exports: "all", offline: "all", transfers });
  const list = (p = sender) => run(p, { op: "accountCopies", actor: actor(p) });
  const file = await writeFile(d, sender, { name: "Brief.bin", bytes, space: { kind: "workspace" } });
  const make = (destination: CopyDestination = { kind: "personal", email: "BoB@example.test" }, p = sender) => ({
    op: "offerCopy" as const,
    file: file.id,
    version: file.versionId,
    actor: actor(p),
    destination,
  });
  async function offer(destination?: CopyDestination, who = target) {
    const issued = await run(sender, make(destination));
    const check = { op: "reviewCopy" as const, actor: actor(who), code: issued.code };
    const review = async () => run(who, check);
    const meta = await review();
    const action = { op: "receiveCopy" as const, actor: actor(who), code: issued.code, review: meta.review };
    const cancel = (p = sender) => run(p, { op: "cancelCopy", actor: actor(p), id: issued.id });
    return { issued, meta, review, check, action, receive: () => run(who, action), cancel };
  }
  return { d, w, file, run, policy, list, offer, make };
}
describe("Reviewed one-use copies across accounts", () => {
  it("binds both verified identities, destination and session, separately charges and preserves an independent copy", async () => {
    const { d, w, file, run, policy, list, offer, make } = await setup();
    expect(await list()).toMatchObject({ allowed: false, verified: true });
    await expect(run(sender, make())).rejects.toMatchObject({ code: "forbidden" });
    await policy(sender);
    await expect(run(sender, make(), "")).rejects.toThrow();
    const { issued, meta, check, action, receive, cancel } = await offer();
    expect(meta).toMatchObject({
      sender: "ada@example.test",
      email: "bob@example.test",
      name: "Brief.bin",
      bytes: file.bytes,
      destination: "workspace",
    });
    const pending = await list();
    expect(pending.sent).toMatchObject([{ id: issued.id, name: file.name }]);
    const stored = JSON.stringify(w.raw.prepare("SELECT * FROM files_account_copy").all());
    expect(stored).not.toContain(issued.code);
    expect(stored).not.toContain("bob@example.test");
    for (const p of [sender, own, recipient, { ...target, filesSession: "" }]) {
      await expect(run(p, as(p, check))).rejects.toThrow();
      await expect(run(p, as(p, action))).rejects.toThrow();
    }
    await expect(run(target, check, "")).rejects.toThrow();
    await expect(run(target, check, "eli@example.test")).rejects.toThrow();
    await expect(run(target, { ...action, review: "f".repeat(64) })).rejects.toThrow();
    await expect(run({ ...target, filesSession: "b".repeat(43) }, action)).rejects.toThrow();
    const { file: id } = await receive();
    expect(id).not.toBe(file.id);
    expect(id).toBeTruthy();
    await expect(receive()).rejects.toThrow();
    await expect(cancel()).rejects.toThrow();
    expect((await list()).sent).toHaveLength(0);
    expect((await list(target)).receiving).toHaveLength(0);
    expect(w.usageRow(ORG)?.used_bytes).toBe(file.bytes);
    expect(w.usageRow(PERSONAL_ORG)).toMatchObject({ used_bytes: file.bytes, reserved_bytes: 0 });
    expect(w.raw.prepare("SELECT count(DISTINCT object_key) n FROM file_version").get()?.n).toBe(2);
    expect(w.raw.prepare("SELECT count(*) n FROM upload WHERE account_copy IS NOT NULL").get()?.n).toBe(0);
    await trash(d, sender, file.id);
    await purge(d, sender, file.id);
    expect(await new Response((await readContent(d, target, id!)).object.body).text()).toBe("Only my client");
    await expect(readContent(d, sender, id!)).rejects.toThrow();
    expect(JSON.stringify(w.audit())).not.toContain(issued.code);
    expect(JSON.stringify(w.outbox())).not.toContain("@example.test");
    expect(w.audit().map((a) => a.action)).toEqual(expect.arrayContaining(["copy.offered", "copy.sent", "copy.received"]));
  });
  it("allows only the same person's exact organization and selects Only me", async () => {
    const { d, run, policy, offer } = await setup();
    await policy(sender);
    await policy(trust);
    const { receive, meta, check } = await offer({ kind: "workspace", workspace: OTHER_ORG }, own);
    expect(meta.destination).toBe("private");
    const other = browser(BOB, "admin", OTHER_ORG, "b");
    await expect(run(other, as(other, check), email(own))).rejects.toThrow();
    const out = await receive();
    expect((await readContent(d, own, out.file!)).file).toMatchObject({ space_kind: "private", space_ref: ADA, org_id: OTHER_ORG });
    await expect(readContent(d, other, out.file!)).rejects.toThrow();
  });
  it("does not let an ordinary editor offer the shared workspace library", async () => {
    const { policy, make, run } = await setup();
    await policy(sender);
    const p = browser(BOB, "member", ORG, "b");
    await expect(run(p, make({ kind: "personal", email: "bob@example.test" }, p))).rejects.toThrow();
  });
  it.each(["changed", "expired", "blocked", "withdrawn", "policy", "target", "external", "delivery", "left", "quota"])(
    "rejects %s before use",
    async (reason) => {
      const { d, w, policy, offer, file } = await setup();
      await policy(sender);
      const { receive, cancel } = await offer();
      switch (reason) {
        case "changed":
          await renameFile(d, sender, file.id, "new file");
          break;
        case "expired":
          w.clock.t += 31 * 60000;
          await sweep(d);
          break;
        case "blocked":
          w.raw.prepare("INSERT INTO file_block(user_id,sender_id,sender_email,added_at) VALUES(?,?,?,?)").run(BOB, ADA, email(sender), d.now());
          break;
        case "withdrawn":
          await cancel();
          break;
        case "policy":
          await policy(sender, 1, false);
          break;
        case "target":
          await policy(target, 0, false);
          break;
        case "external":
          w.raw.prepare("INSERT INTO files_policy(org_id,allow_external) VALUES(?,0)").run(ORG);
          break;
        case "delivery":
          w.raw
            .prepare("INSERT INTO files_data_rule(id,org_id,name,actions,mode,created_by,created_at) VALUES('r',?,'Test',?,'block',?,?)")
            .run(ORG, '["copy"]', ADA, d.now());
          break;
        case "left":
          w.raw.prepare("INSERT INTO departed(org_id,user_id,at) VALUES(?,?,?)").run(ORG, ADA, d.now());
          break;
        case "quota":
          w.raw.prepare("UPDATE org_usage SET quota_bytes=0 WHERE org_id=?").run(PERSONAL_ORG);
          break;
      }
      await expect(receive()).rejects.toThrow();
      expect(w.usageRow(PERSONAL_ORG)).toMatchObject({ used_bytes: 0, reserved_bytes: 0 });
    },
  );
});

describe("Cross-account transfer publication", () => {
  it.each(["withdrawn", "source policy", "target policy", "new rule", "manager changed", "block", "outage", "timeout"])(
    "does not publish after %s during scanning",
    async (change) => {
      const { d, w, policy, offer } = await setup();
      await policy(sender);
      const { receive, cancel } = await offer();
      d.scanner = {
        managed: true,
        scan: async () => {
          switch (change) {
            case "withdrawn":
              await cancel();
              break;
            case "source policy":
              await policy(sender, 1, false);
              break;
            case "target policy":
              await policy(target, 0, false);
              break;
            case "new rule":
              w.raw
                .prepare("INSERT INTO files_data_rule(id,org_id,name,actions,mode,created_by,created_at) VALUES('rule',?,'Test',?,'block',?,?)")
                .run(PERSONAL_ORG, '["external"]', BOB, d.now());
              break;
            case "manager changed":
              w.raw.prepare("INSERT INTO departed(org_id,user_id,at) VALUES(?,?,?)").run(ORG, ADA, d.now());
              break;
            case "block":
              return "blocked";
            case "outage":
              throw Error("temporary scan failure");
            case "timeout":
              w.clock.t += 31 * 60000;
              break;
          }
          return "clean";
        },
      };
      await expect(receive()).rejects.toThrow();
      expect(w.usageRow(PERSONAL_ORG)).toMatchObject({ used_bytes: 0, reserved_bytes: 0 });
      expect(w.audit().filter((e) => e.action === "copy.sent")).toEqual([]);
      expect(w.raw.prepare("SELECT count(*) n FROM file WHERE org_id=?").get(PERSONAL_ORG)?.n).toBe(0);
    },
  );
  it("only publishes once under concurrent acceptance", async () => {
    const { w, policy, offer } = await setup();
    await policy(sender);
    const { receive } = await offer();
    const result = await Promise.allSettled([receive(), receive(), receive()]);
    expect(result.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(w.audit().filter((a) => a.action === "copy.received")).toHaveLength(1);
    expect(w.usageRow(PERSONAL_ORG)?.reserved_bytes).toBe(0);
  });
  it("accepts empty objects", async () => {
    const { policy, offer } = await setup(text(""));
    await policy(sender);
    const { receive } = await offer();
    expect(await receive()).toMatchObject({ transferred: 0, file: expect.any(String) });
  });
  it("keeps large copies private, resumable and cancellable between steps", async () => {
    const size = 32 * 1024 * 1024 + 7;
    const input = new Uint8Array(size);
    input.set(text("trailer"), size - 7);
    const { d, w, policy, offer, list, file } = await setup(input);
    await policy(sender);
    const first = await offer();
    const burst = await first.receive();
    expect(burst).toEqual({ transferred: size - 7 });
    expect(w.usageRow(PERSONAL_ORG)).toMatchObject({ used_bytes: 0, reserved_bytes: size });
    expect((await list(target)).receiving).toMatchObject([{ id: first.issued.id, name: file.name }]);
    await first.cancel(target);
    expect(w.usageRow(PERSONAL_ORG)?.reserved_bytes).toBe(0);
    await expect(first.receive()).rejects.toThrow();
    const next = await offer();
    await next.receive();
    const check = await next.review();
    expect(check.transferred).toBe(size - 7);
    expect(check.review).toBe(next.meta.review);
    const out = await next.receive();
    const copy = await readContent(d, target, out.file!, { range: { offset: size - 7, length: 7 } });
    expect(copy.file.sha256).toBe(file.sha256);
    expect(await new Response(copy.object.body).text()).toBe("trailer");
    expect(await usage(d, target)).toMatchObject({ bytes: size, reservedBytes: 0 });
  });
});
