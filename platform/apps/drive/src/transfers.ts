import { z } from "zod";
import { DRIVE_WRITE_SCOPE, type AccountCopyCommand, type AccountCopyReplies, type FilesContext, type CopyStatus } from "@admetos/contracts";
import {
  abortCopy,
  actorOf,
  advanceCopy,
  auditStmt,
  canRead,
  canWrite,
  DriveError,
  ensureOrg,
  fileFor,
  isLimited,
  usage,
  type Drive,
} from "./drive.js";
import { deviceAccess } from "./devices.js";
import { enforce } from "./delivery.js";
import { policy, type Person } from "./guest.js";
import { constantTimeEqual, hmacSha256Hex, newId, randomText, sha256Hex } from "./util.js";

type Input<T> = Extract<AccountCopyCommand, { op: T }>;
type Offer = {
  id: string;
  org_id: string;
  user_id: string;
  sender: string;
  role: Person["role"];
  personal: number;
  session_key: string;
  policy_revision: number;
  file_id: string;
  version_id: string;
  revision: number;
  target_org: string | null;
  recipient: string;
  expires: number;
};
type Proof = { id: string; session: string; revision: number; personal: boolean; recipient: string };
type Source = { name: string; bytes: number; sha256: string; media_type: string; object_key: string };
const iso = (stamp: number) => new Date(stamp).toISOString();
const unavailable = () => new DriveError("not_found", "Check the code, receiving account and expiration");
const restricted = () =>
  new DriveError("forbidden", "Verify your email and check Devices and transfers and external sharing with your workspace manager");
const changed = () => new DriveError("conflict", "Review this copy again");
const tag = (d: Drive, id: string, email: string) =>
  hmacSha256Hex(d.urlSecret, JSON.stringify(["files.copy.recipient.v1", id, email.trim().toLowerCase()]));
const sender = (o: Offer): Person => ({
  kind: "person",
  userId: o.user_id,
  orgId: o.org_id,
  role: o.role,
  personal: !!o.personal,
  filesSession: o.session_key,
  scopes: [DRIVE_WRITE_SCOPE],
});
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
    const source = await fileFor(d, p, row.file_id, 4).catch(() => null);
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
  const { file } = await fileFor(d, p, a.file, 4);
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

// This query runs for the named recipient before exposing even the name.
// It runs again in the publication batch. A code alone confers no access.
// Only a file manager can offer a copy. Any role change invalidates offers.
// Delivery controls targeting readers or non-managers cannot broaden this.
const authorized = `WITH RECURSIVE
 invite AS (SELECT * FROM files_account_copy WHERE id=?1 AND org_id<>?2 AND recipient=?5 AND expires>?8
  AND ((target_org IS NULL AND ?4=1) OR (target_org=?2 AND user_id=?3 AND ?4=0))),
 parties(org,person,personal,session,revision) AS (
  SELECT org_id,user_id,personal,session_key,policy_revision FROM invite
  UNION ALL SELECT ?2,?3,?4,?6,?7),
 source AS (SELECT f.* FROM invite o JOIN file f ON f.id=o.file_id AND f.org_id=o.org_id AND f.version_id=o.version_id
   AND f.revision=o.revision AND f.trashed_at IS NULL AND f.scan='clean'
   AND ((f.space_kind='private' AND f.space_ref=o.user_id)
      OR (o.role IN ('owner','admin') AND (f.space_kind='workspace' OR (f.space_kind='team'
        AND EXISTS(SELECT 1 FROM team t WHERE t.org_id=f.org_id AND t.team_id=f.space_ref AND t.deleted_at IS NULL)))))),
 tree(id,parent) AS (
  SELECT id,folder_id FROM source
  UNION SELECT f.id,f.parent_id FROM tree x JOIN folder f ON x.parent=f.id
  JOIN invite o ON f.org_id=o.org_id WHERE f.trashed_at IS NULL AND f.limited_id IS NULL)
SELECT f.name,f.bytes,f.media_type,f.sha256,v.object_key
FROM source f JOIN file_version v ON v.file_id=f.id AND v.id=f.version_id AND v.org_id=f.org_id AND v.scan='clean'
WHERE EXISTS(SELECT 1 FROM tree WHERE parent IS NULL)
 AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id IN (SELECT id FROM tree))
 AND NOT EXISTS(SELECT 1 FROM file_block b JOIN invite o ON b.sender_id=o.user_id AND b.user_id=?3)
 AND NOT EXISTS(SELECT 1 FROM parties p
   LEFT JOIN org_usage u ON u.org_id=p.org
   LEFT JOIN files_device_policy q ON q.org_id=p.org
   LEFT JOIN files_policy s ON s.org_id=p.org
   WHERE u.org_id IS NULL OR u.deleting=1 OR coalesce(s.allow_external,1)=0
     OR EXISTS(SELECT 1 FROM departed WHERE org_id=p.org AND user_id=p.person)
     OR coalesce(q.transfers,p.personal)=0 OR coalesce(q.revision,0)<>p.revision
     OR q.exports='none' OR (q.exports='approved' AND NOT EXISTS(SELECT 1 FROM files_session_grant g
      WHERE g.org_id=p.org AND g.user_id=p.person AND g.session_key=p.session AND g.granted=1 AND g.expires>?8)))
 AND NOT EXISTS(SELECT 1 FROM files_data_rule r JOIN parties p ON p.org=r.org_id
   WHERE r.mode='block' AND EXISTS(SELECT 1 FROM json_each(r.actions) WHERE value IN ('external','download','copy'))
   AND (r.label IS NULL OR (r.org_id=f.org_id AND EXISTS(SELECT 1 FROM file_assignment l JOIN tree t ON t.id=l.target_id
     WHERE l.org_id=r.org_id AND l.label_id=r.label AND (r.value IS NULL OR l.value=r.value))))
   AND NOT EXISTS(SELECT 1 FROM files_exception e WHERE e.org_id=f.org_id AND e.rule=r.id AND e.target=f.id AND e.expires_at>?8))`;
function check(p: Pick<Person, "orgId" | "userId">, proof: Proof, now: number) {
  return [proof.id, p.orgId, p.userId, +proof.personal, proof.recipient, proof.session, proof.revision, now];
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

type Incoming = {
  account_copy: string | null;
  org_id: string;
  by_type: string;
  by_id: string;
  by_role: Person["role"] | null;
  expires_at: number;
  folder_id: string | null;
  space_kind: string;
  space_ref: string;
  replace_file_id: string | null;
  file_id: string;
  name: string;
  bytes: number;
};
export async function publishCopy(d: Drive, u: Incoming, digest: string) {
  const proof = JSON.parse(u.account_copy!) as Proof;
  if (
    u.by_type !== "user" ||
    u.folder_id ||
    u.replace_file_id ||
    u.expires_at <= d.now() ||
    (proof.personal ? u.space_kind !== "workspace" || u.space_ref !== "" : u.space_kind !== "private" || u.space_ref !== u.by_id)
  )
    throw changed();
  const o = await d.db.prepare("SELECT * FROM files_account_copy WHERE id=?").bind(proof.id).first<Offer>();
  if (!o) throw changed();
  const source = sender(o);
  const target: Person = {
    kind: "person",
    userId: u.by_id,
    orgId: u.org_id,
    role: u.by_role ?? "member",
    personal: proof.personal,
    filesSession: proof.session,
    scopes: [DRIVE_WRITE_SCOPE],
  };
  const { file } = await fileFor(d, source, o.file_id, 4);
  if (file.sha256 !== digest || file.name !== u.name || file.bytes !== u.bytes || file.version_id !== o.version_id) throw changed();
  await enforce(d, source, o.org_id, o.file_id, ["download", "external", "copy"]);
  await enforce(d, target, u.org_id, u.file_id, ["download", "external", "copy"]);
  return [
    d.db
      .prepare(
        `INSERT INTO files_product_guard(valid) SELECT EXISTS(
    SELECT 1 FROM (${authorized}) x WHERE x.sha256=?9 AND x.name=?10 AND x.bytes=?11 AND ?8<?12)`,
      )
      .bind(...check(target, proof, d.now()), digest, u.name, u.bytes, u.expires_at),
    d.db.prepare("DELETE FROM files_account_copy WHERE id=?").bind(o.id),
    auditStmt(d, o.org_id, actorOf(source), "copy.sent", o.file_id, { version: o.version_id }),
    auditStmt(d, u.org_id, actorOf(target), "copy.received", u.file_id, { bytes: u.bytes }),
  ];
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
