import { describe, it, expect } from "vitest";
import type { FilesContext, RecordCommand, RecordReplies } from "@admetos/contracts";
import { command } from "../src/commands.js";
import { getFile, share, unshare, writeFile, purge, trash, sweep, versionAction } from "../src/drive.js";
import { ADA, BOB, CAROL, ORG, world, person, text } from "./harness.js";
import { sha256Hex } from "../src/util.js";

const day = 86400000,
  owner = person(ADA, "owner"),
  bob = person(BOB),
  carol = person(CAROL);
const pdf = "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF";
const members = [BOB, CAROL].map((userId) => ({ userId, role: "member" as const }));
const agree = { type: "read", agree: true } as const;

async function sample(privateFile = false, big = false) {
  const w = world(),
    d = w.drive;
  const source = big ? pdf + "\n" + " ".repeat(9 * 1024 * 1024) : pdf;
  const f = await writeFile(d, owner, {
    name: "Contract.pdf",
    mediaType: "application/pdf",
    bytes: text(source),
    ...(privateFile ? { space: { kind: "private", userId: ADA } as const } : {}),
  });
  const ref = { id: f.id, version: f.versionId };
  const run = async <T extends RecordCommand>(viewer: typeof owner, a: T, context: FilesContext = {}) => {
    const verifiedEmail = (viewer === bob ? "bob" : viewer === carol ? "carol" : "ada") + "@example.test";
    return (await command(d, viewer, a, { members, verifiedEmail, ...context })) as RecordReplies[T["op"]];
  };
  const request = (kind: "read" | "signature" = "signature", recipients = [BOB, CAROL]) => ({
    op: "requestRecord" as const,
    ...ref,
    kind,
    recipients,
    note: "Plan A",
    due: new Date(w.clock.t + day).toISOString(),
  });
  const ask = async (kind: "read" | "signature" = "signature", recipients = [BOB, CAROL]) => ({
    ...ref,
    record: (await run(owner, request(kind, recipients))).id,
  });
  const history = (who = owner) => run(who, { op: "documentRecords", id: f.id });
  const inbox = (who = bob) => run(who, { op: "recordQueue", view: "mine" });
  const prepare = (ticket: Awaited<ReturnType<typeof ask>>, who = bob) => run(who, { op: "prepareRecord", ...ticket });
  const digest = await sha256Hex(source);
  const sign = (ticket: Awaited<ReturnType<typeof ask>>, token: string, name = "Bob Elm") => ({
    op: "answerRecord" as const,
    ...ticket,
    token,
    decision: { type: "signature" as const, agree: true as const, digest, name },
  });
  const grant = async (id: string) => (await share(d, owner, f.id, { grantee: { kind: "person", userId: id }, role: "viewer" })).shareId;
  const update = () =>
    writeFile(d, owner, { name: f.name, bytes: text(pdf + "\n% Modified"), mediaType: "application/pdf", replaceFileId: f.id });
  return { ...w, d, f, ask, request, run, prepare, sign, digest, update, grant, inbox, history };
}
describe("Account confirmations and electronic consent on an exact Files version", () => {
  it("distinguishes passive opens, private acknowledgements and explicit signatures", async () => {
    const { ask, run, inbox, history, f, d, prepare, sign } = await sample();
    const t = await ask("read");
    expect((await inbox()).items).toMatchObject([{ mine: true, kind: "read", recipients: [{ user: BOB }] }]);
    await getFile(d, bob, f.id);
    const { token } = await prepare(t);
    expect((await history()).items[0]?.recipients[0]?.decision).toBeUndefined();
    await expect(run(bob, sign(t, token))).rejects.toThrow();
    await run(bob, { op: "answerRecord", ...t, token, decision: agree });
    expect((await inbox()).items).toHaveLength(0);
    expect((await history()).items[0]?.state).toBe("pending");
    expect((await history(carol)).items[0]?.recipients).toEqual([{ user: CAROL }]);
    await run(carol, { op: "answerRecord", ...t, token: (await prepare(t, carol)).token, decision: agree });
    expect((await history()).items).toMatchObject([
      { state: "completed", kind: "read", mayExport: false, recipients: [{ decision: "read" }, { decision: "read" }] },
    ]);
    await expect(run(owner, { op: "exportRecord", ...t })).rejects.toThrow();
  });
  it("keeps an immutable completed record beside the exact PDF after edits, including multipart bytes", async () => {
    const { ask, run, prepare, sign, raw, digest, update, history, f, d } = await sample(false, true);
    const t = await ask();
    expect((await history()).items[0]?.sha256).toBe(digest);
    expect(f.sha256).not.toBe(digest);
    const b = await prepare(t),
      c = await prepare(t, carol);
    await run(bob, sign(t, b.token));
    await expect(run(bob, sign(t, b.token))).rejects.toThrow();
    await expect(run(owner, { op: "exportRecord", ...t })).rejects.toThrow();
    await run(carol, sign(t, c.token, "Carol Example"));
    expect((await history()).items[0]).toMatchObject({ state: "completed", mayExport: true });
    const packet = await run(bob, { op: "exportRecord", ...t });
    const certificate = JSON.parse(packet.certificate);
    expect(certificate.document.sha256).toBe(digest);
    expect(certificate.signatures.map((t: { typedName: string }) => t.typedName)).toEqual(["Bob Elm", "Carol Example"]);
    expect(certificate.signatures[0].verifiedEmail).toBe("bob@example.test");
    expect(certificate.signatures[0].receipt).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(await history())).not.toContain("bob@example.test");
    expect(() => raw.prepare("DELETE FROM files_recipient WHERE record_id=?").run(t.record)).toThrow();
    expect(() => raw.prepare("UPDATE files_record SET note='replaced' WHERE id=?").run(t.record)).toThrow();
    await update();
    expect(await run(owner, { op: "exportRecord", ...t })).toEqual(packet);
    expect(await run(carol, { op: "verifyRecord", ...t, certificate: packet.digest, original: digest })).toEqual({ matches: true });
    expect(await run(carol, { op: "verifyRecord", ...t, certificate: await sha256Hex("another"), original: digest })).toEqual({
      matches: false,
    });
    await expect(versionAction(d, owner, f.id, f.versionId, "release")).rejects.toThrow();
    await expect(versionAction(d, owner, f.id, f.versionId, "delete")).rejects.toThrow();
    expect((await getFile(d, owner, f.id)).versions.find((v) => v.id === f.versionId)?.retained?.canRelease).toBe(false);
    await trash(d, owner, f.id);
    await expect(run(owner, { op: "exportRecord", ...t })).rejects.toThrow();
    await purge(d, owner, f.id);
    expect(raw.prepare("SELECT 1 FROM files_record").get()).toBeUndefined();
    expect(raw.prepare("SELECT 1 FROM files_recipient").get()).toBeUndefined();
  });
  it("links back to one old request without revealing another recipient's requests", async () => {
    const { run, ask, f, clock, history } = await sample();
    const first = await ask("read", [BOB]);
    await run(owner, { op: "cancelRecord", ...first });
    for (let i = 0; i < 17; i++) {
      clock.t += 25;
      const t = await ask("read", [CAROL]);
      await run(owner, { op: "cancelRecord", ...t });
    }
    expect((await history()).items).toHaveLength(16);
    expect((await history()).items.some((t) => t.id === first.record)).toBe(false);
    const req = { op: "documentRecords" as const, id: f.id, focus: first.record };
    expect((await run(owner, req)).items).toMatchObject([{ id: first.record }]);
    expect((await run(bob, req)).items).toMatchObject([{ id: first.record }]);
    expect((await run(carol, req)).items).toEqual([]);
  });
  it("checks the current recipient, account, explicit agreement and exact file digest before accepting", async () => {
    const { ask, run, prepare, sign, clock } = await sample();
    const t = await ask("signature", [BOB]);
    const a = await prepare(t),
      b = await prepare(t);
    await expect(run(bob, sign(t, a.token))).rejects.toThrow();
    await expect(run(carol, sign(t, b.token))).rejects.toThrow();
    const act = sign(t, b.token);
    await expect(run(bob, act, { verifiedEmail: "" })).rejects.toThrow();
    await expect(run(bob, act, { verifiedEmail: "other@example.test" })).rejects.toThrow();
    await expect(run(bob, { ...act, decision: { ...act.decision, digest: "0".repeat(64) } })).rejects.toThrow();
    await expect(run(bob, { ...act, decision: { ...act.decision, agree: false } } as unknown as typeof act)).rejects.toThrow();
    clock.t += 11 * 60000;
    await expect(run(bob, act)).rejects.toThrow();
    const c = await prepare(t);
    await run(bob, sign(t, c.token));
    await expect(run(carol, { op: "exportRecord", ...t })).rejects.toThrow();
  });
  it("respects current grants and roster, separates managers from editors, and supersedes an old invitation", async () => {
    const { ask, grant, run, request, history, prepare, inbox, d, sign, update } = await sample(true);
    await expect(ask()).rejects.toThrow();
    const s = await grant(BOB);
    await expect(run(owner, request("read", [BOB]), { members: [] })).rejects.toThrow();
    await expect(run(bob, request("signature", [BOB]))).rejects.toThrow();
    const t = await ask("signature", [BOB]);
    const q = await prepare(t);
    await unshare(d, owner, s);
    expect((await inbox()).items).toEqual([]);
    await expect(run(bob, sign(t, q.token))).rejects.toThrow();
    await grant(BOB);
    await update();
    expect((await history()).items[0]?.state).toBe("superseded");
    await expect(run(bob, sign(t, q.token))).rejects.toThrow();
  });
  it("handles decline, manager cancellation, member departure and private retention cleanup", async () => {
    const { ask, run, raw, clock, d, history, prepare } = await sample();
    const first = await ask("read");
    await run(bob, { op: "answerRecord", ...first, token: (await prepare(first)).token, decision: { type: "decline" } });
    expect((await history()).items[0]?.state).toBe("declined");
    const second = await ask("read");
    await run(owner, { op: "cancelRecord", ...second });
    await expect(prepare(second)).rejects.toThrow();
    const last = await ask("read");
    raw.prepare("INSERT INTO departed VALUES(?,?,?)").run(ORG, BOB, clock.t);
    expect((await history()).items.find((r) => r.id === last.record)?.state).toBe("canceled");
    clock.t += 182 * day;
    expect((await history()).items).toEqual([]);
    await sweep(d);
    expect(raw.prepare("SELECT 1 FROM files_recipient").get()).toBeUndefined();
  });
});
