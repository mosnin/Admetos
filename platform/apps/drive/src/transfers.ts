import type { AccountCopyCommand, AccountCopyReplies, CopyStatus, FilesContext } from "@admetos/contracts";
import { z } from "zod";
import { fileFor } from "./access/authority.js";
import { enforce } from "./access/delivery.js";
import { isLimited } from "./access/policy.js";
import { MANAGER } from "./access/roles.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { deviceAccess } from "./devices.js";
import { policy } from "./guest.js";
import { ensureOrg } from "./storage/capacity.js";
import { usage } from "./storage/usage.js";
import { abortCopy, advanceCopy } from "./uploads/account-copy.js";
import { authorized, changed, check, type Offer, type Proof } from "./uploads/copy-proof.js";
import { constantTimeEqual, hmacSha256Hex, newId, randomText, sha256Hex } from "./util.js";

export { publishCopy } from "./uploads/copy-proof.js";

type Input<T> = Extract<AccountCopyCommand, { op: T }>;

type Source = { name: string; bytes: number; sha256: string; media_type: string; object_key: string };

const iso = (stamp: number) => new Date(stamp).toISOString();

const unavailable = () => new DriveError("not_found", "Check the code, receiving account and expiration");

const restricted = () =>
  new DriveError("forbidden", "Verify your email and check Devices and transfers and external sharing with your workspace manager");

const tag = (d: Drive, id: string, email: string) =>
  hmacSha256Hex(d.urlSecret, JSON.stringify(["files.copy.recipient.v1", id, email.trim().toLowerCase()]));

async function access(d: Drive, p: Person) {
  const { policy: config, exports: enabled, expires } = await deviceAccess(d, p);
  const allowed = enabled && config.transfers && (await policy(d, p.orgId)).external;
  return { allowed, revision: config.revision, expires: config.exports === "approved" ? expires : undefined };
}

const receivingSql = `SELECT json_extract(account_copy,'$.id') id,name,expires_at expires FROM upload
 WHERE account_copy IS NOT NULL AND status IN ('open','completing') AND org_id=? AND by_type='user' AND by_id=?
 ORDER BY expires_at DESC LIMIT 25`;

async function status(d: Drive, p: Person, verified: boolean): Promise<CopyStatus> {
  const { allowed } = await access(d, p);
  const rows = await d.db
    .prepare(
      "SELECT id,file_id,target_org,expires FROM files_account_copy WHERE org_id=? AND user_id=? AND expires>? ORDER BY created DESC LIMIT 20",
    )
    .bind(p.orgId, p.userId, d.now())
    .all<{ id: string; file_id: string; target_org: string | null; expires: number }>();
  const receiving = await d.db.prepare(receivingSql).bind(p.orgId, p.userId).all<{ id: string; name: string; expires: number }>();
  const sent: CopyStatus["sent"] = [];
  for (const row of rows.results) {
    const source = await fileFor(d, p, row.file_id, MANAGER).catch(() => null);
    sent.push({
      id: row.id,
      expires: iso(row.expires),
      ...(source ? { name: source.file.name } : {}),
      ...(row.target_org ? { workspace: row.target_org } : {}),
    });
  }
  return { allowed, verified, sent, receiving: receiving.results.map((r) => ({ ...r, expires: iso(r.expires) })) };
}

async function offer(d: Drive, p: Person, email: string, a: Input<"offerCopy">) {
  const rights = await access(d, p);
  if (!rights.allowed) throw restricted();
  const { file } = await fileFor(d, p, a.file, MANAGER);
  if (
    file.org_id !== p.orgId ||
    file.scan !== "clean" ||
    file.trashed_at !== null ||
    file.version_id !== a.version ||
    file.space_kind === "app" ||
    (await isLimited(d, file.id)) ||
    (file.space_kind === "private" ? file.space_ref !== p.userId : p.role === "member")
  )
    throw unavailable();
  await enforce(d, p, p.orgId, file.id, ["external", "download", "copy"]);
  const now = d.now(),
    id = newId("cpx"),
    code = "acf_" + randomText(32);
  const target = a.destination.kind === "workspace" ? a.destination.workspace : null;
  const emailTo = a.destination.kind === "personal" ? a.destination.email.trim().toLowerCase() : email;
  if (target === p.orgId || (!target && emailTo === email && p.personal)) throw changed();
  const expires = Math.min(now + 30 * 60 * 1000, rights.expires ?? Number.MAX_SAFE_INTEGER);
  const [row] = await d.db.batch([
    d.db
      .prepare(
        `INSERT INTO files_account_copy(id,code_hash,org_id,user_id,sender,role,personal,session_key,policy_revision,
 file_id,version_id,revision,target_org,recipient,created,expires)
 SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16
 WHERE EXISTS(SELECT 1 FROM file WHERE id=?10 AND org_id=?3 AND version_id=?11 AND revision=?12 AND trashed_at IS NULL AND scan='clean')
 AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?3 AND user_id=?4)
 AND (SELECT count(*) FROM files_account_copy WHERE org_id=?3 AND user_id=?4 AND expires>?15)<20
 AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=?3 AND deleting=1)`,
      )
      .bind(
        id,
        await sha256Hex(code),
        p.orgId,
        p.userId,
        email,
        p.role,
        +p.personal,
        p.filesSession!,
        rights.revision,
        file.id,
        file.version_id,
        file.revision,
        target,
        await tag(d, id, emailTo),
        now,
        expires,
      ),
    auditStmt(d, p.orgId, actorOf(p), "copy.offered", file.id, { version: file.version_id, expires }, { when: "changes()=1", args: [] }),
  ]);
  if (!row?.meta.changes) throw changed();
  return { id, code, expires: iso(expires), sender: email };
}

async function review(d: Drive, p: Person, email: string, a: Input<"reviewCopy" | "receiveCopy">) {
  const offer = await d.db
    .prepare("SELECT * FROM files_account_copy WHERE code_hash=?")
    .bind(await sha256Hex(a.code))
    .first<Offer>();
  if (!offer || offer.expires <= d.now() || !constantTimeEqual(offer.recipient, await tag(d, offer.id, email))) throw unavailable();
  const rights = await access(d, p);
  if (!rights.allowed) throw restricted();
  await ensureOrg(d, p.orgId, p.personal);
  const proof: Proof = { id: offer.id, session: p.filesSession!, revision: rights.revision, personal: p.personal, recipient: offer.recipient };
  const signed = await hmacSha256Hex(
    d.urlSecret,
    JSON.stringify(["files.copy.review.v1", p.orgId, p.userId, proof, offer.version_id, offer.expires]),
  );
  if (a.op === "receiveCopy" && !constantTimeEqual(signed, a.review)) throw changed();
  const source = await d.db
    .prepare(authorized)
    .bind(...check(p, proof, d.now()))
    .first<Source>();
  if (!source) throw unavailable();
  if (a.op === "receiveCopy") {
    return advanceCopy(d, p, {
      id: offer.id,
      review: JSON.stringify(proof),
      name: source.name,
      bytes: source.bytes,
      expires: Math.min(offer.expires, rights.expires ?? offer.expires),
      mediaType: source.media_type,
      sourceKey: source.object_key,
    });
  }
  const room = await usage(d, p);
  const progress = await d.db
    .prepare(
      `SELECT u.bytes,u.account_copy,coalesce((SELECT sum(bytes) FROM upload_part
 WHERE upload_id=u.id AND writing IS NULL),0) held FROM upload u
 WHERE u.account_copy IS NOT NULL AND u.status IN ('open','completing','completed') AND json_extract(u.account_copy,'$.id')=?
 AND u.org_id=? AND u.by_id=?`,
    )
    .bind(offer.id, p.orgId, p.userId)
    .first<{ account_copy: string; bytes: number; held: number }>();
  if (progress && progress.account_copy !== JSON.stringify(proof)) throw changed();
  const used = room.bytes + room.reservedBytes - (progress?.bytes ?? 0);
  return {
    id: offer.id,
    review: signed,
    name: source.name,
    sender: offer.sender,
    email,
    bytes: source.bytes,
    mediaType: source.media_type,
    expires: iso(Math.min(offer.expires, rights.expires ?? offer.expires)),
    destination: p.personal ? ("workspace" as const) : ("private" as const),
    available: Math.max(0, (room.writesHeld ? Math.min(room.freeBytes, room.quota) : room.quota) - used),
    included: Math.max(0, room.freeBytes - used),
    microsPerGiBMonth: room.microsPerGiBMonth,
    maxBytes: room.maxFileBytes,
    transferred: progress?.held ?? 0,
  };
}

async function cancel(d: Drive, p: Person, id: string) {
  const [res] = await d.db.batch([
    d.db
      .prepare(
        `DELETE FROM files_account_copy WHERE id=?1 AND ((org_id=?2 AND user_id=?3)
  OR EXISTS(SELECT 1 FROM upload u WHERE u.account_copy IS NOT NULL AND u.status IN ('open','completing')
     AND json_extract(u.account_copy,'$.id')=?1 AND u.org_id=?2 AND u.by_type='user' AND u.by_id=?3))`,
      )
      .bind(id, p.orgId, p.userId),
    auditStmt(d, p.orgId, actorOf(p), "copy.cancelled", id, {}, { when: "changes()=1", args: [] }),
  ]);
  if (!res?.meta.changes) {
    const orphan = await d.db
      .prepare(
        `SELECT 1 FROM upload u WHERE u.account_copy IS NOT NULL AND u.status='open'
   AND json_extract(u.account_copy,'$.id')=? AND u.org_id=? AND u.by_type='user' AND u.by_id=?`,
      )
      .bind(id, p.orgId, p.userId)
      .first();
    if (!orphan) throw unavailable();
  }
  await abortCopy(d, id);
  return { ok: true as const };
}

export async function handleTransfers(
  d: Drive,
  p: Person,
  a: AccountCopyCommand,
  context: FilesContext,
): Promise<AccountCopyReplies[keyof AccountCopyReplies]> {
  if (
    p.guest ||
    !canRead(p) ||
    !canWrite(p) ||
    !p.filesSession ||
    !/^[A-Za-z0-9_-]{43}$/.test(p.filesSession) ||
    a.actor.workspace !== p.orgId ||
    a.actor.person !== p.userId
  )
    throw restricted();
  const email = z.email().max(254).safeParse(context.verifiedEmail?.toLowerCase().trim()).data;
  if (a.op === "cancelCopy") return cancel(d, p, a.id);
  if (a.op === "accountCopies") return status(d, p, !!email);
  if (!email) throw restricted();
  if (a.op === "offerCopy") return offer(d, p, email, a);
  return review(d, p, email, a);
}
