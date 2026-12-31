import type { ConsentPacket, DocumentRecord, FilesContext, RecordCommand, RecordReplies, DriveFile } from "@admetos/contracts";
import { enforce } from "./access/authority.js";
import { accessReport } from "./access/review.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { readContent } from "./items/content.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId, randomText, sha256Hex } from "./util.js";

type RecordRow = {
  id: string;
  file_id: string;
  org_id: string;
  requester: string;
  version_id: string;
  revision: number;
  kind: DocumentRecord["kind"];
  state: DocumentRecord["state"];
  name: string;
  note: string;
  sha256: string | null;
  bytes: number;
  created_at: number;
  updated_at: number;
  due_at: number;
};
type Participant = {
  record_id: string;
  user_id: string;
  decision: DocumentRecord["kind"] | "decline" | null;
  decided_at: number | null;
  signer: string | null;
  verified_email: string | null;
  statement: string | null;
  proof: string | null;
};
const day = 86400000;
const lifetime = 180 * day;
const page = 16;
const maxPDF = 24 * 1024 * 1024;
const iso = (n: number) => new Date(n).toISOString();
const denied = () => new DriveError("forbidden", "This request requires your signed-in Admetos account and current file access");
const stale = () => new DriveError("conflict", "The record or version changed. Open the latest request.");
const unavailable = () => new DriveError("not_found", "No such document or request");
const changed = { when: "changes()=1", args: [] };
const statement = {
  read: "I have read this version of the document.",
  signature:
    "I have reviewed this PDF. I agree to use electronic records and intend my typed name to be my electronic signature on this exact version.",
  decline: "I decline this request.",
};
const pendingState = (r: RecordRow, now: number) => (r.state === "pending" && r.due_at <= now ? ("expired" as const) : r.state);
const recipientIds = (rows: Participant[]) => rows.map((t) => t.user_id);
const emailOf = (ctx: FilesContext) => {
  if (!ctx.verifiedEmail || ctx.verifiedEmail.length > 254 || !/^\S+@\S+$/.test(ctx.verifiedEmail)) throw denied();
  return ctx.verifiedEmail.trim();
};
async function parties(d: Drive, records: RecordRow[]) {
  const result = new Map<string, Participant[]>();
  if (records.length) {
    const { results } = await d.db
      .prepare(
        "SELECT record_id,user_id,decision,decided_at,signer,verified_email,statement,proof FROM files_recipient WHERE record_id IN (SELECT value FROM json_each(?)) ORDER BY user_id",
      )
      .bind(JSON.stringify(records.map((r) => r.id)))
      .all<Participant>();
    for (const t of results) {
      const row = result.get(t.record_id) ?? [];
      row.push(t);
      result.set(t.record_id, row);
    }
  }
  return result;
}
function summary(r: RecordRow, people: Participant[], viewer: string, manager: boolean, now: number): DocumentRecord {
  const state = pendingState(r, now);
  const mine = people.find((t) => t.user_id === viewer);
  const leader = r.requester === viewer || manager;
  return {
    id: r.id,
    kind: r.kind,
    file: r.file_id,
    version: r.version_id,
    number: r.revision,
    requester: r.requester,
    name: r.name,
    note: r.note,
    bytes: r.bytes,
    created: iso(r.created_at),
    due: iso(r.due_at),
    state,
    ...(r.sha256 ? { sha256: r.sha256 } : {}),
    ...(r.kind === "signature" && state === "completed" ? {} : { expires: iso(r.due_at + lifetime) }),
    mine: !!mine && !mine.decision && state === "pending",
    mayCancel: leader && state === "pending",
    mayExport: state === "completed" && r.kind === "signature" && (!!mine || leader),
    recipients: people
      .filter((t) => leader || t.user_id === viewer || (r.kind === "signature" && state === "completed"))
      .map((t) => ({
        user: t.user_id,
        ...(t.decision && t.decided_at !== null ? { decision: t.decision, at: iso(t.decided_at) } : {}),
      })),
  };
}

export async function recordQueue(d: Drive, p: Person, a: Extract<RecordCommand, { op: "recordQueue" }>) {
  const condition =
    a.view === "mine"
      ? "m.user_id IS NOT NULL AND m.decision IS NULL AND r.state='pending' AND r.due_at>?3"
      : a.view === "sent"
        ? "r.requester=?2 AND r.state='pending' AND r.due_at>?3"
        : "(r.requester=?2 OR m.user_id IS NOT NULL) AND (r.state<>'pending' OR m.decision IS NOT NULL OR r.due_at<=?3)";
  const now = d.now(),
    offset = a.offset ?? 0;
  const { results } = await d.db
    .prepare(
      `SELECT r.* FROM files_record r LEFT JOIN files_recipient m ON m.record_id=r.id AND m.user_id=?2
   WHERE r.org_id=?1 AND ${condition} AND (r.due_at>?4 OR (r.kind='signature' AND r.state='completed'))
   ORDER BY ${a.view === "closed" ? "r.updated_at DESC" : "r.due_at ASC"},r.id LIMIT ?5 OFFSET ?6`,
    )
    .bind(p.orgId, p.userId, now, now - lifetime, page + 1, offset)
    .all<RecordRow>();
  const more = results.length > page;
  if (more) results.pop();
  const visible = await visiblePage(d, p, [...new Set(results.map((r) => r.file_id))]);
  const rows = results.filter((r) => visible.get(r.file_id)?.file);
  const who = await parties(d, rows);
  return { items: rows.map((r) => summary(r, who.get(r.id) ?? [], p.userId, false, now)), ...(more ? { next: offset + page } : {}) };
}

/** This is the SHA-256 of every original byte, including for multipart R2
 * objects. The storage deduplication fingerprint may be a composite. */
async function identify(d: Drive, p: Person, file: DriveFile) {
  if (file.mediaType !== "application/pdf" || file.bytes > maxPDF) throw new DriveError("invalid", "Sign an original PDF up to 24 MiB");
  const { object } = await readContent(d, p, file.id, { versionId: file.versionId });
  if (object.size !== file.bytes) {
    await object.body.cancel();
    throw stale();
  }
  const bytes = await new Response(object.body).arrayBuffer();
  if (bytes.byteLength !== file.bytes || !new TextDecoder().decode(bytes.slice(0, 1024)).includes("%PDF-"))
    throw new DriveError("invalid", "Choose a PDF document");
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((c) => c.toString(16).padStart(2, "0")).join("");
}

const describe = (r: RecordRow, people: Participant[]) => ({
  request: r.id,
  workspace: r.org_id,
  requestedBy: r.requester,
  requestedAt: iso(r.created_at),
  due: iso(r.due_at),
  note: r.note,
  document: { file: r.file_id, name: r.name, version: r.version_id, number: r.revision, bytes: r.bytes, sha256: r.sha256 },
  participants: recipientIds(people),
});
const evidence = (t: Participant) => ({
  user: t.user_id,
  at: iso(t.decided_at!),
  action: t.decision,
  statement: t.statement,
  ...(t.signer && t.verified_email ? { typedName: t.signer, verifiedEmail: t.verified_email } : {}),
});
function packageFor(r: RecordRow, people: Participant[]) {
  if (
    !r.sha256 ||
    r.kind !== "signature" ||
    r.state !== "completed" ||
    !people.length ||
    people.some((t) => t.decision !== "signature" || !t.proof)
  )
    throw stale();
  // This representation is versioned. Preserve the exact consent language
  // and original file name even if the UI changes or someone renames it.
  const canonical = canonicalJson({
    schema: "admetos.files.signature/1",
    method: "Electronic consent by authenticated Admetos account holders. Verify against the record in Files.",
    ...describe(r, people),
    completed: iso(r.updated_at),
    signatures: people.map((t) => ({ ...evidence(t), receipt: t.proof })),
  });
  return JSON.stringify(JSON.parse(canonical), null, 2) + "\n";
}

export async function handleRecords(d: Drive, p: Person, a: RecordCommand, ctx: FilesContext): Promise<RecordReplies[keyof RecordReplies]> {
  if (p.guest || !canRead(p)) throw denied();
  if (a.op === "recordQueue") return recordQueue(d, p, a);
  const item = await visibleItem(d, p, a.id);
  if (!item?.file || item.file.space.kind === "app" || item.file.orgId !== p.orgId) throw unavailable();
  const { file } = item,
    now = d.now();
  const manager = item.writable && (await accessReport(d, p, file.id)).manager;
  const audit = (event: string, request: string, version: string, when = true) =>
    auditStmt(d, p.orgId, actorOf(p), "record." + event, file.id, { request, version }, when ? changed : undefined);
  if (a.op === "documentRecords") {
    const { results } = await d.db
      .prepare(
        `SELECT r.* FROM files_record r WHERE r.org_id=?1 AND r.file_id=?2
   AND (?3=1 OR r.requester=?4 OR EXISTS(SELECT 1 FROM files_recipient m WHERE m.record_id=r.id AND m.user_id=?4))
   AND (?5 IS NULL OR (r.created_at,r.id)<(SELECT created_at,id FROM files_record WHERE id=?5 AND file_id=?2))
   AND (?8 IS NULL OR r.id=?8)
   AND (r.due_at>?6 OR (r.kind='signature' AND r.state='completed')) ORDER BY r.created_at DESC,r.id DESC LIMIT ?7`,
      )
      .bind(p.orgId, file.id, manager ? 1 : 0, p.userId, a.before ?? null, now - lifetime, page + 1, a.focus ?? null)
      .all<RecordRow>();
    const more = results.length > page;
    if (more) results.pop();
    const who = await parties(d, results);
    return {
      manager,
      eligible: file.mediaType === "application/pdf" && file.bytes <= maxPDF,
      version: file.versionId,
      items: results.map((r) => summary(r, who.get(r.id) ?? [], p.userId, manager, now)),
      ...(more ? { next: results.at(-1)!.id } : {}),
    };
  }
  if (a.op === "requestRecord") {
    const due = Date.parse(a.due);
    if (!manager) throw denied();
    if (file.versionId !== a.version) throw stale();
    if (
      !Number.isFinite(due) ||
      due <= now ||
      due > now + 90 * day ||
      new Set(a.recipients).size !== a.recipients.length ||
      (a.kind === "read" && a.recipients.includes(p.userId))
    )
      throw new DriveError("invalid", "Choose distinct recipients and a deadline within 90 days");
    if (a.kind === "signature") emailOf(ctx);
    for (const id of a.recipients) {
      if (id === p.userId) continue;
      const member = ctx.members?.find((m) => m.userId === id);
      if (p.personal || !member || (await accessReport(d, p, file.id, member)).role === "none")
        throw new DriveError("forbidden", "Share with each active recipient first");
    }
    const sha = a.kind === "signature" ? await identify(d, p, file) : null;
    const id = newId("rcd");
    const [, added] = await d.db.batch([
      d.db
        .prepare("UPDATE files_record SET state='expired',updated_at=due_at WHERE file_id=? AND state='pending' AND due_at<=?")
        .bind(file.id, now),
      d.db
        .prepare(
          `INSERT OR IGNORE INTO files_record(id,org_id,file_id,version_id,revision,requester,kind,name,bytes,sha256,note,created_at,updated_at,due_at,state)
       SELECT ?,org_id,id,version_id,version,?,?,name,bytes,?,?,?,?,?, 'pending' FROM file WHERE org_id=? AND id=? AND version_id=? AND trashed_at IS NULL AND scan='clean'`,
        )
        .bind(id, p.userId, a.kind, sha, a.note, now, now, due, p.orgId, file.id, a.version),
      audit(a.kind + ".requested", id, a.version),
      d.db
        .prepare(
          "INSERT INTO files_recipient(record_id,user_id) SELECT ?,value FROM json_each(?) WHERE EXISTS(SELECT 1 FROM files_record WHERE id=?)",
        )
        .bind(id, JSON.stringify(a.recipients), id),
    ]);
    if (!added?.meta.changes) throw stale();
    return { id };
  }
  const row = await d.db
    .prepare(
      `SELECT * FROM files_record WHERE id=? AND org_id=? AND file_id=? AND version_id=?
   AND (due_at>? OR (kind='signature' AND state='completed'))`,
    )
    .bind(a.record, p.orgId, file.id, a.version, now - lifetime)
    .first<RecordRow>();
  if (!row) throw unavailable();
  const people = (await parties(d, [row])).get(row.id) ?? [];
  const me = people.find((t) => t.user_id === p.userId);
  const lead = manager || row.requester === p.userId;
  if (!lead && !me) throw unavailable();
  if (a.op === "exportRecord" || a.op === "verifyRecord") {
    await enforce(d, p, p.orgId, file.id, ["download"]);
    const certificate = packageFor(row, people);
    const packet: ConsentPacket = { original: row.sha256!, certificate, digest: await sha256Hex(certificate) };
    await audit(a.op === "verifyRecord" ? "verified" : "exported", row.id, a.version, false).run();
    if (a.op === "verifyRecord")
      return { matches: constantTimeEqual(packet.original, a.original) && constantTimeEqual(packet.digest, a.certificate) };
    return packet;
  }
  if (pendingState(row, now) !== "pending" || file.versionId !== a.version) throw stale();
  if (a.op === "cancelRecord") {
    if (!lead) throw denied();
    const [result] = await d.db.batch([
      d.db.prepare("UPDATE files_record SET state='canceled',updated_at=? WHERE id=? AND state='pending' AND due_at>?").bind(now, row.id, now),
      audit("canceled", row.id, a.version),
    ]);
    if (!result?.meta.changes) throw stale();
    return null;
  }
  if (!me) throw denied();
  if (me.decision) throw stale();
  const active = `EXISTS(SELECT 1 FROM files_record r JOIN file f ON f.id=r.file_id AND f.org_id=r.org_id WHERE r.id=files_recipient.record_id
    AND r.state='pending' AND r.due_at>? AND f.version_id=r.version_id AND f.trashed_at IS NULL AND f.scan='clean'
    AND NOT EXISTS(SELECT 1 FROM departed WHERE user_id=files_recipient.user_id AND org_id=r.org_id))`;
  if (a.op === "prepareRecord") {
    const token = randomText(40),
      expiry = Math.min(row.due_at, now + 10 * 60000);
    const email = row.kind === "signature" && ctx.verifiedEmail ? emailOf(ctx) : undefined;
    const ready = await d.db
      .prepare(`UPDATE files_recipient SET challenge=?,expires=? WHERE record_id=? AND user_id=? AND decision IS NULL AND ${active}`)
      .bind(await sha256Hex(token + "|" + (row.kind === "signature" ? (ctx.verifiedEmail ?? "") : "")), expiry, row.id, p.userId, now)
      .run();
    if (!ready.meta.changes) throw stale();
    return { token, statement: statement[row.kind], expires: iso(expiry), ...(email ? { email } : {}) };
  }
  const answer = a.decision.type;
  if (answer !== "decline" && answer !== row.kind) throw stale();
  if (a.decision.type === "signature") {
    if (!row.sha256 || !constantTimeEqual(a.decision.digest, row.sha256)) throw stale();
    await enforce(d, p, p.orgId, file.id, ["download"]);
  }
  const response: Participant = {
    ...me,
    decision: answer,
    decided_at: now,
    signer: a.decision.type === "signature" ? a.decision.name : null,
    statement: statement[answer],
    verified_email: answer === "signature" ? emailOf(ctx) : null,
  };
  const proof = await hmacSha256Hex(
    d.urlSecret,
    "files:consent:v1:" + canonicalJson({ record: describe(row, people), response: evidence(response) }),
  );
  const [done] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE files_recipient SET decision=?,decided_at=?,signer=?,verified_email=?,statement=?,proof=?,challenge=NULL,expires=NULL
   WHERE record_id=? AND user_id=? AND challenge=? AND expires>? AND decision IS NULL AND ${active}`,
      )
      .bind(
        answer,
        now,
        response.signer,
        response.verified_email,
        response.statement,
        proof,
        row.id,
        p.userId,
        await sha256Hex(a.token + "|" + (row.kind === "signature" ? (ctx.verifiedEmail ?? "") : "")),
        now,
        now,
      ),
    audit(answer, row.id, a.version),
  ]);
  if (!done?.meta.changes) throw stale();
  return null;
}
