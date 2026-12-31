import { describe, it, expect } from "vitest";
import type { DeviceCommand, DeviceScope, FileDevices } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { readContent, readLink, readSigned, share, signedUrl, streamContent, sweep, writeFile } from "../src/drive.js";
import { permissions } from "../src/delivery.js";
import { enforce, forRecipient, recipientPermissions } from "../src/access/delivery.js";
import { deviceAccess } from "../src/devices.js";
import type { Person } from "../src/guest.js";
import { world, text, person, agent, appP, ORG, ADA, BOB, CAROL } from "./harness.js";
const hour = 3600000;
function browser(id: string, session: string, manager = false) {
  return { ...person(id, manager ? "owner" : "member"), filesSession: session.repeat(43) } as Person;
}
async function setup() {
  const w = world(),
    d = w.drive;
  const owner = browser(ADA, "a", true),
    p = browser(BOB, "b"),
    other = browser(BOB, "c");
  const file = await writeFile(d, owner, { name: "Staff.txt", bytes: text("Staff distribution"), space: { kind: "workspace" } });
  const guard = (u: Person, revision = 1) => ({ revision, actor: { workspace: u.orgId, person: u.userId } });
  const run = (who: Person, task: DeviceCommand) => command(d, who, task) as Promise<FileDevices>;
  const policy = (exports: DeviceScope, offline: DeviceScope, revision = 0, who = owner) =>
    run(who, { op: "devicePolicy", exports, offline, transfers: false, ...guard(who, revision) });
  const request = (who = p) => run(who, { op: "requestDevice", label: "Work laptop", ...guard(who) });
  const approve = (id: string, code: string, who = owner) => run(who, { op: "approveDevice", hours: 1, id, code, ...guard(who) });
  const status = (who = p) => run(who, { op: "deviceStatus" });
  const authorize = async (who = p) => {
    const current = (await request(who)).current!;
    await approve(current.id, current.code!);
    return current.id;
  };
  const forget = (id: string, who = owner, approved = true) => run(who, { op: "forgetDevice", id, approved, ...guard(who) });
  return { w, d, owner, p, file, other, policy, status, request, approve, authorize, forget };
}
describe("Workspace export sessions", () => {
  it("keeps the issuer for auditing without carrying session approval to a recipient", async () => {
    const { w, d, p, file, policy, authorize } = await setup();
    await policy("approved", "approved");
    await authorize();
    const recipient = forRecipient(p);
    expect(recipient).toEqual({ kind: "recipient", actor: { type: "user", id: BOB } });
    const denials = () => w.raw.prepare("SELECT actor_type,actor_id FROM audit_log WHERE action='policy.denied' AND target=?").all(file.id);
    await enforce(d, p, ORG, file.id, ["apps"]);
    expect((await permissions(d, p, file.id)).approvedUntil).toBeDefined();
    const flags = await recipientPermissions(d, ORG, file.id);
    expect(await permissions(d, p, file.id, ORG, true)).toEqual(flags);
    expect(flags.denied).toContain("apps");
    expect(flags.approvedUntil).toBeUndefined();
    expect(denials()).toEqual([]);
    await expect(enforce(d, recipient, ORG, file.id, ["apps"])).rejects.toMatchObject({ code: "forbidden" });
    expect(denials()).toEqual([{ actor_type: "user", actor_id: BOB }]);
    await expect(enforce(d, forRecipient(null), ORG, file.id, ["apps"])).rejects.toMatchObject({ code: "forbidden" });
    expect(denials()).toContainEqual({ actor_type: "link", actor_id: "anonymous" });
  });

  it("checks a scoped private session, role, actor, revision and requester code", async () => {
    const { owner, p, other, policy, status, approve, request, w, d, forget } = await setup();
    expect(await status()).toMatchObject({ manager: false, exports: true, offline: true, policy: { revision: 0, transfers: false } });
    await expect(request()).rejects.toThrow();
    await expect(policy("approved", "all", 0, p)).rejects.toMatchObject({ code: "forbidden" });
    await expect(status(person(BOB) as Person)).rejects.toThrow();
    await expect(command(d, p, { op: "requestDevice", label: "device", actor: { person: ADA, workspace: ORG }, revision: 0 })).rejects.toThrow();
    await policy("approved", "all");
    await expect(policy("all", "all")).rejects.toThrow();
    const record = (await request()).current!;
    expect(record.code).toHaveLength(8);
    expect(JSON.stringify(await status(owner))).not.toContain(record.code!);
    expect(JSON.stringify(await status(other))).not.toContain(record.code!);
    expect((await status(browser(CAROL, "f"))).rows).toEqual([]);
    await expect(approve(record.id, record.code!, p)).rejects.toThrow();
    await expect(approve(record.id, "invalid")).rejects.toThrow();
    await approve(record.id, record.code!);
    await expect(approve(record.id, record.code!)).rejects.toThrow();
    await expect(forget(record.id, owner, false)).rejects.toThrow();
    await expect(forget(record.id, browser(CAROL, "f"))).rejects.toThrow();
    expect((await status()).exports).toBe(true);
    expect((await status(other)).exports).toBe(false);
    expect((await status(owner)).exports).toBe(false);
    expect((await status(browser(CAROL, "b"))).exports).toBe(false);
    expect((await status()).current?.code).toBeUndefined();
    expect(JSON.stringify(w.audit())).not.toContain(record.code!);
    expect(JSON.stringify(w.audit())).not.toContain(p.filesSession!);
    expect(JSON.stringify(w.audit())).not.toContain("Work laptop");
    expect(JSON.stringify(await status())).not.toContain(p.filesSession!);
    await forget(record.id, p);
    expect((await status()).exports).toBe(false);
  });
  it("gates originals, agents, ranges, apps and existing public capabilities without passing approval to a new URL", async () => {
    const { d, file, p, policy, owner, other, authorize, forget } = await setup();
    const link = (
      await share(d, owner, file.id, { grantee: { kind: "link" }, role: "viewer", expiresAt: new Date(d.now() + hour).toISOString() })
    )
      .linkUrl!.split("/")
      .at(-1)!;
    const url = new URL((await signedUrl(d, p, file.id)).url);
    const signed = () =>
      readSigned(d, file.id, file.versionId, Number(url.searchParams.get("exp")), url.searchParams.get("d")!, url.searchParams.get("sig")!);
    await policy("approved", "all");
    await expect(readLink(d, link)).rejects.toThrow();
    await expect(signed()).rejects.toThrow();
    expect(await permissions(d, p, file.id)).toMatchObject({
      session: true,
      denied: expect.arrayContaining(["download", "offline", "print", "copy", "apps"]),
    });
    for (const who of [p, owner, agent(), appP()]) await expect(readContent(d, who, file.id)).rejects.toThrow();
    const id = await authorize();
    expect((await streamContent(d, p, file.id, { range: "bytes=0-5" })).status).toBe(206);
    await expect(streamContent(d, other, file.id, { range: "bytes=0-5" })).rejects.toThrow();
    await expect(signedUrl(d, p, file.id)).rejects.toThrow();
    await forget(id);
    await expect(streamContent(d, p, file.id, {})).rejects.toThrow();
  });
  it("limits offline copies to the session expiry and rechecks approval after cleanup, departure and policy changes", async () => {
    const { w, d, file, p, owner, policy, authorize, status } = await setup();
    await policy("all", "approved");
    expect((await streamContent(d, p, file.id, {})).status).toBe(200);
    await expect(streamContent(d, p, file.id, { offline: true })).rejects.toThrow();
    await authorize();
    expect((await streamContent(d, p, file.id, { offline: true })).status).toBe(200);
    expect((await permissions(d, p, file.id)).approvedUntil).toBe(new Date(d.now() + hour).toISOString());
    w.clock.t += hour;
    await expect(streamContent(d, p, file.id, { offline: true })).rejects.toThrow();
    await sweep(d);
    expect(w.raw.prepare("select * from files_session_grant").all()).toEqual([]);
    await authorize();
    w.raw.prepare("INSERT INTO departed VALUES(?,?,?)").run(ORG, BOB, w.clock.t);
    expect((await status()).rows).toEqual([]);
    await authorize(owner);
    await policy("none", "all", 1);
    expect(await deviceAccess(d, owner)).toMatchObject({ offline: false, exports: false });
    expect((await status(owner)).rows).toEqual([]);
    w.raw.prepare("UPDATE org_usage SET deleting=1 WHERE org_id=?").run(ORG);
    expect(w.raw.prepare("select * from files_device_policy").all()).toEqual([]);
  });
});
