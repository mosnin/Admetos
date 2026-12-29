import { describe, it, expect } from "vitest";
import type { FileApprovals } from "@admetos/contracts";
import { command } from "../src/commands.js";
import {
  planBulk,
  applyBulkPlan,
  completeUpload,
  createFolder,
  getFile,
  putPart,
  restoreVersion,
  setEditLinks,
  share,
  startEditUpload,
  startUpload,
  trash,
  unshare,
  versionAction,
  writeFile,
} from "../src/drive.js";
import { ADA, BOB, CAROL, ORG, OTHER_ORG, agent, person, text, world } from "./harness.js";

async function fixture(restricted = false) {
  const w = world(),
    d = w.drive,
    owner = person(ADA, "owner"),
    bob = person(BOB),
    carol = person(CAROL);
  const folder = await createFolder(d, owner, {
    name: "Legal",
    parentId: null,
    ...(restricted ? { space: { kind: "private" as const, userId: ADA } } : {}),
  });
  const name = "Offer.txt";
  const file = await writeFile(d, owner, { name, folderId: folder.id, bytes: text("one") });
  const ref = { id: file.id, version: file.versionId };
  const request = {
    op: "requestApproval" as const,
    ...ref,
    due: new Date(w.clock.t + 86400000).toISOString(),
    reviewers: [BOB, CAROL],
    note: "Check appendix",
  };
  const context = { members: request.reviewers.map((userId) => ({ role: "member" as const, userId })) };
  const ask = async (reviewers = request.reviewers) => ((await command(d, owner, { ...request, reviewers }, context)) as { id: string }).id;
  const vote = (id: string) => ({ op: "decideApproval" as const, request: id, ...ref, decision: "approve" as const, comment: "Reviewed" });
  const status = async (who = owner) => (await command(d, who, { op: "approvals", id: file.id })) as FileApprovals;
  const freeze = { op: "lockContent" as const, ...ref, mode: "freeze" as const, reason: "Signed release" };
  const checkout = { ...freeze, mode: "checkout" as const, hours: 2, reason: "Local edits" };
  const replace = { name, bytes: 3, replaceFileId: file.id, baseVersionId: file.versionId };
  const upload = async (who = bob) => {
    const t = await startUpload(d, who, replace);
    await putPart(d, t.uploadId, t.token, 1, text("two"));
    return () => completeUpload(d, t.uploadId, t.token);
  };
  return { ...w, d, owner, bob, carol, folder, file, ref, request, context, ask, vote, status, freeze, checkout, replace, upload };
}
const conflict = { code: "conflict" };
describe("revision approvals", () => {
  it("binds each decision to a person and the reviewed revision and retains approved bytes until retirement", async () => {
    const { d, owner, bob, carol, ask, vote, ref, status, file, audit } = await fixture();
    const request = await ask();
    await expect(ask()).rejects.toMatchObject(conflict);
    await expect(command(d, owner, vote(request))).rejects.toMatchObject(conflict);
    await expect(versionAction(d, owner, ref.id, ref.version, "release")).rejects.toMatchObject(conflict);
    expect((await getFile(d, owner, file.id)).versions[0]?.retained?.canRelease).toBe(false);
    await command(d, bob, vote(request));
    expect((await status(bob)).requests[0]).toMatchObject({ mayVote: false, state: "pending" });
    await expect(command(d, bob, vote(request))).rejects.toMatchObject(conflict);
    await command(d, carol, vote(request));
    expect((await status()).requests[0]).toMatchObject({ state: "approved", mayRetire: true });
    expect(audit().filter((v) => v.action === "approval.approve")).toHaveLength(2);
    await expect(versionAction(d, owner, ref.id, ref.version, "release")).rejects.toMatchObject(conflict);
    await expect(command(d, bob, { op: "cancelApproval", request, ...ref, retire: true })).rejects.toMatchObject({ code: "forbidden" });
    await command(d, owner, { op: "cancelApproval", request, ...ref, retire: true });
    await versionAction(d, owner, ref.id, ref.version, "release");
    expect((await status()).requests[0]?.state).toBe("retired");
  });
  it("requires verified membership and live read access at request, decision and queue time", async () => {
    const { d, owner, bob, carol, ask, request, ref, vote, status } = await fixture(true);
    await expect(ask([BOB])).rejects.toMatchObject({ code: "forbidden" });
    const grant = await share(d, owner, ref.id, { grantee: { kind: "person", userId: BOB }, role: "viewer" });
    await expect(command(d, owner, { ...request, reviewers: [BOB] })).rejects.toMatchObject({ code: "forbidden" });
    await expect(ask([ADA])).rejects.toMatchObject({ code: "invalid" });
    await expect(ask([BOB, BOB])).rejects.toMatchObject({ code: "invalid" });
    const id = await ask([BOB]);
    const queue = { op: "approvalQueue" as const, view: "mine" as const };
    expect(await command(d, bob, queue)).toMatchObject({ items: [{ file: ref.id, review: { mayVote: true } }] });
    expect(await command(d, person(BOB, "member", OTHER_ORG), queue)).toEqual({ items: [] });
    await share(d, owner, ref.id, { grantee: { kind: "person", userId: CAROL }, role: "editor" });
    expect((await status(carol)).requests).toEqual([]);
    await unshare(d, owner, grant.shareId);
    expect(await command(d, bob, queue)).toEqual({ items: [] });
    await expect(command(d, bob, vote(id))).rejects.toMatchObject({ code: "not_found" });
  });
  it("supersedes a pending vote on replace and does not silently approve newer bytes", async () => {
    const { d, bob, carol, ask, vote, upload, status } = await fixture();
    const request = await ask();
    await command(d, bob, vote(request));
    const finish = await upload();
    await finish();
    expect((await status()).requests[0]?.state).toBe("superseded");
    await expect(command(d, carol, vote(request))).rejects.toMatchObject(conflict);
  });
  it("respects due dates, requests for changes, cancellation and membership removal", async () => {
    const { d, owner, bob, carol, ask, vote, status, clock, ref, request, context, raw } = await fixture();
    const first = await ask();
    await command(d, bob, { ...vote(first), decision: "changes", comment: "Totals need checking" });
    expect((await status()).requests[0]?.state).toBe("changes");
    await expect(command(d, carol, vote(first))).rejects.toMatchObject(conflict);
    const second = await ask();
    await command(d, owner, { op: "cancelApproval", request: second, ...ref });
    const third = await ask();
    clock.t += 86400000;
    expect((await status()).requests.find((r) => r.id === third)?.state).toBe("expired");
    await expect(command(d, bob, vote(third))).rejects.toMatchObject(conflict);
    await command(d, owner, { ...request, due: new Date(clock.t + 50000).toISOString() }, context);
    raw.prepare("INSERT INTO departed VALUES(?,?,?)").run(ORG, BOB, clock.t);
    expect((await status()).requests[0]?.state).toBe("canceled");
  });
});
describe("content locks", () => {
  it("stops in-flight writes, links, plain replacements, agents, restores and folder trash without charging", async () => {
    const { d, owner, bob, ref, folder, freeze, replace, upload, usageRow, audit, status, clock } = await fixture();
    const finish = await upload();
    await expect(command(d, bob, freeze)).rejects.toMatchObject({ code: "forbidden" });
    await command(d, owner, freeze);
    await expect(finish()).rejects.toMatchObject(conflict);
    expect(usageRow()).toMatchObject({ used_bytes: 3, reserved_bytes: 0 });
    await expect(startUpload(d, agent(), replace)).rejects.toMatchObject(conflict);
    await expect(startUpload(d, owner, replace)).rejects.toMatchObject(conflict);
    await expect(restoreVersion(d, owner, ref.id, ref.version)).rejects.toMatchObject(conflict);
    await expect(trash(d, owner, ref.id)).rejects.toMatchObject(conflict);
    await expect(trash(d, owner, folder.id)).rejects.toMatchObject(conflict);
    const plan = await planBulk(d, owner, { op: "trash", files: [ref.id] });
    const applied = await applyBulkPlan(d, owner, { plan: plan.plan, digest: plan.digest, count: plan.count });
    expect(applied.skipped).toEqual([{ file: ref.id, reason: "locked" }]);
    await setEditLinks(d, owner, true);
    const link = await share(d, owner, ref.id, {
      grantee: { kind: "link" },
      role: "editor",
      expiresAt: new Date(clock.t + 60000).toISOString(),
    });
    await expect(startEditUpload(d, link.linkUrl!.split("/l/")[1]!, { bytes: 4 })).rejects.toMatchObject(conflict);
    const token = (await status()).lock!.token;
    await expect(command(d, bob, { op: "unlockContent", ...ref, token })).rejects.toMatchObject(conflict);
    await command(d, owner, { op: "unlockContent", ...ref, token });
    expect(audit().some((a) => a.action === "file.unlocked")).toBe(true);
    expect((await (await upload())()).version).toBe(2);
  });
  it("requires a check-in by the holder at the exact base and releases the checkout atomically", async () => {
    const { d, owner, bob, ref, checkout, replace, status, upload } = await fixture();
    await command(d, bob, checkout);
    await expect(command(d, owner, checkout)).rejects.toMatchObject(conflict);
    await expect(startUpload(d, owner, replace)).rejects.toMatchObject(conflict);
    await expect(writeFile(d, bob, { name: "Offer.txt", bytes: text("oops"), replaceFileId: ref.id })).rejects.toMatchObject(conflict);
    await expect(restoreVersion(d, bob, ref.id, ref.version)).rejects.toMatchObject(conflict);
    expect((await status(bob)).lock).toMatchObject({ mine: true, canRelease: true });
    expect((await (await upload())()).version).toBe(2);
    expect((await status()).lock).toBeUndefined();
    await expect(startUpload(d, bob, replace)).rejects.toMatchObject(conflict);
  });
  it("does not commit an older check-in after release, expiry or a second check-out", async () => {
    for (const change of ["release", "expire", "relock"]) {
      const { d, bob, ref, checkout, clock, status, upload, replace, usageRow } = await fixture();
      await command(d, bob, checkout);
      const token = (await status()).lock!.token;
      const finish = await upload();
      if (change === "expire") clock.t += 2 * 3600000;
      else await command(d, bob, { op: "unlockContent", ...ref, token });
      if (change === "relock") await command(d, bob, checkout);
      await expect(finish()).rejects.toMatchObject(conflict);
      expect((await status()).version).toBe(ref.version);
      expect(usageRow()?.reserved_bytes).toBe(0);
      await expect(startUpload(d, bob, { ...replace, checkoutToken: token })).rejects.toMatchObject(conflict);
      if (change === "relock") {
        const current = (await status()).lock!.token;
        expect(current).not.toBe(token);
        const t = await startUpload(d, bob, { ...replace, checkoutToken: current });
        await putPart(d, t.uploadId, t.token, 1, text("new"));
        expect((await completeUpload(d, t.uploadId, t.token)).version).toBe(2);
        expect((await status()).lock).toBeUndefined();
      }
    }
  });
  it("keeps a replacement started before check-out from consuming that new lock", async () => {
    const { d, bob, status, upload, checkout } = await fixture();
    const finish = await upload();
    await command(d, bob, checkout);
    await expect(finish()).rejects.toMatchObject(conflict);
    expect((await status(bob)).lock?.mine).toBe(true);
  });
  it("expires and never releases a later lock from a stale tab", async () => {
    const { d, bob, owner, ref, checkout, freeze, clock, status } = await fixture();
    await command(d, bob, checkout);
    const token = (await status()).lock!.token;
    clock.t += 2 * 3600000;
    expect((await status()).lock).toBeUndefined();
    await command(d, owner, freeze);
    await expect(command(d, owner, { op: "unlockContent", ...ref, token })).rejects.toMatchObject(conflict);
    expect((await status()).lock?.mode).toBe("freeze");
  });
});
