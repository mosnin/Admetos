import type { ChangeCommand, ChangeReplies, FileSuggestion } from "@admetos/contracts";
import { accessReport } from "./access/review.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { readContent } from "./items/content.js";
import { startUpload } from "./uploads/begin.js";
import { completeUpload } from "./uploads/complete.js";
import { abortUpload, putPart } from "./uploads/parts.js";

const iso = (n: number) => new Date(n).toISOString();
const max = 512 * 1024;
type Proposal = {
  id: string;
  author: string;
  start_pos: number;
  end_pos: number;
  replacement: string;
  comment: string;
  created_at: number;
  state: FileSuggestion["state"];
  decided_at: number | null;
  decided_by: string | null;
  result_id: string | null;
};
const stale = () => new DriveError("conflict", "This revision or suggestion changed");
const denied = () => new DriveError("forbidden", "Insufficient access to review this revision");
const absent = () => new DriveError("not_found", "No such revision");
const invalid = () => new DriveError("invalid", "Choose a change in a plain text or Markdown document");
const boundary = (s: string, pos: number) =>
  pos <= s.length && !/[\uDC00-\uDFFF]/.test(s.charAt(pos)) && !(s[pos - 1] === "\r" && s[pos] === "\n");
const encoder = new TextEncoder();

async function applyPatch(
  d: Drive,
  p: Person,
  ref: { id: string; version: string },
  change: { start: number; end: number; replacement: string },
) {
  const result = await readContent(d, p, ref.id, { versionId: ref.version });
  if (result.bytes > max) {
    await result.object.body.cancel();
    throw invalid();
  }
  const data = await new Response(result.object.body).arrayBuffer();
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw invalid();
  }
  const { start, end, replacement } = change;
  if (
    source.includes("\0") ||
    end < start ||
    !boundary(source, start) ||
    !boundary(source, end) ||
    source.slice(start, end) === replacement ||
    new TextDecoder("utf-8", { ignoreBOM: true }).decode(encoder.encode(replacement)) !== replacement
  )
    throw invalid();
  const next = encoder.encode(source.slice(0, start) + replacement + source.slice(end));
  if (next.byteLength > max) throw new DriveError("too_large", "Edit exceeds the suggestion limit");
  return next;
}

export async function handleChanges(d: Drive, p: Person, a: ChangeCommand): Promise<ChangeReplies[keyof ChangeReplies]> {
  if (p.guest) throw denied();
  const item = await visibleItem(d, p, a.id);
  if (!item?.file) throw absent();
  const { file, writable } = item;
  const { role, manager } = await accessReport(d, p, a.id);
  const now = d.now();
  const audit = (name: string, proposal?: string) =>
    auditStmt(d, p.orgId, actorOf(p), name, a.id, { version: a.version, ...(proposal ? { proposal } : {}) }, { when: "changes()=1", args: [] });
  if (a.op === "versionNote") {
    if (!writable) throw denied();
    const [result] = await d.db.batch([
      d.db
        .prepare(
          `UPDATE file_version SET note_revision=note_revision+1,note_by=?,change_note=? WHERE id=? AND file_id=? AND org_id=? AND scan='clean'
    AND note_revision=? AND (?=1 OR (created_by_type='user' AND created_by=?)) AND EXISTS(SELECT 1 FROM file WHERE id=? AND trashed_at IS NULL)`,
        )
        .bind(p.userId, a.note, a.version, a.id, p.orgId, a.revision, manager ? 1 : 0, p.userId, a.id),
      audit("version.noted"),
    ]);
    if (!result?.meta.changes) throw stale();
    return null;
  }
  const current = file.versionId === a.version;
  const allowed = !!(current && file.bytes <= max && /\.(txt|md|markdown|mdown|mdx|rst|log)$/i.test(file.name));
  const participant = role === "commenter" || writable;
  if (a.op === "suggestions") {
    if (!current && !(await d.db.prepare("SELECT 1 FROM file_version WHERE id=? AND file_id=? AND scan='clean'").bind(a.version, a.id).first()))
      throw absent();
    const rows = participant
      ? (
          await d.db
            .prepare(
              `SELECT * FROM files_suggestion WHERE file_id=? AND version_id=? AND org_id=?
    ORDER BY (state='pending') DESC,created_at DESC,id DESC LIMIT 40`,
            )
            .bind(a.id, a.version, p.orgId)
            .all<Proposal>()
        ).results
      : [];
    return {
      version: a.version,
      canSuggest: allowed && participant,
      canDecide: allowed && writable,
      items: rows.map((row) => ({
        id: row.id,
        start: row.start_pos,
        end: row.end_pos,
        author: row.author,
        mine: row.author === p.userId,
        created: iso(row.created_at),
        state: row.state,
        comment: row.comment,
        replacement: row.replacement,
        ...(row.decided_at ? { decided: iso(row.decided_at) } : {}),
        ...(row.decided_by ? { decidedBy: row.decided_by } : {}),
        ...(row.result_id ? { result: row.result_id } : {}),
      })),
    };
  }
  if (!participant) throw denied();
  if (!current) throw stale();
  if (a.op === "suggest") {
    if (!allowed) throw invalid();
    await applyPatch(d, p, a, a);
    const id = "sug_" + crypto.randomUUID().replaceAll("-", "");
    // Cap the queue per revision so that a grant to comment cannot be used to
    // attach an unbounded number of blocks to a small source file.
    const [result] = await d.db.batch([
      d.db
        .prepare(
          `INSERT INTO files_suggestion(id,org_id,file_id,version_id,author,start_pos,end_pos,replacement,comment,created_at,state)
    SELECT ?,org_id,id,version_id,?,?,?,?,?,?,'pending' FROM file WHERE id=? AND version_id=? AND org_id=? AND trashed_at IS NULL AND scan='clean'
    AND (SELECT count(*) FROM files_suggestion s WHERE s.file_id=file.id AND s.version_id=file.version_id AND state='pending')<30
    AND (SELECT count(*) FROM files_suggestion s WHERE s.file_id=file.id AND s.version_id=file.version_id AND author=? AND state='pending')<10`,
        )
        .bind(id, p.userId, a.start, a.end, a.replacement, a.comment, now, a.id, a.version, p.orgId, p.userId),
      audit("suggestion.proposed", id),
      d.db
        .prepare(
          `DELETE FROM files_suggestion WHERE id IN (SELECT id FROM files_suggestion WHERE file_id=? AND version_id=?
     AND state IN ('withdrawn','rejected') ORDER BY decided_at DESC,id DESC LIMIT -1 OFFSET 10)`,
        )
        .bind(a.id, a.version),
    ]);
    if (!result?.meta.changes) throw stale();
    return { id };
  }
  if (a.decision !== "withdraw" && !writable) throw denied();
  const ref = [a.proposal, p.orgId, a.id, a.version] as const;
  const match = "id=? AND org_id=? AND file_id=? AND version_id=? AND state='pending'";
  if (a.decision !== "accept") {
    const state = a.decision === "withdraw" ? "withdrawn" : "rejected";
    const [result] = await d.db.batch([
      d.db
        .prepare(`UPDATE files_suggestion SET state=?,decided_by=?,decided_at=? WHERE ${match} AND (?='rejected' OR author=?)`)
        .bind(state, p.userId, now, ...ref, state, p.userId),
      audit("suggestion." + state, a.proposal),
    ]);
    if (!result?.meta.changes) throw stale();
    return {};
  }
  if (!allowed) throw invalid();
  const proposal = await d.db
    .prepare("SELECT * FROM files_suggestion WHERE " + match)
    .bind(...ref)
    .first<Proposal>();
  if (!proposal) throw stale();
  const bytes = await applyPatch(d, p, a, { start: proposal.start_pos, end: proposal.end_pos, replacement: proposal.replacement });
  const ticket = await startUpload(d, p, {
    name: file.name,
    bytes: bytes.length,
    replaceFileId: file.id,
    baseVersionId: a.version,
    mediaType: file.mediaType,
  });
  try {
    const claim = await d.db
      .prepare("UPDATE upload SET proposal_id=? WHERE id=? AND status='open' AND EXISTS(SELECT 1 FROM files_suggestion WHERE " + match + ")")
      .bind(a.proposal, ticket.uploadId, ...ref)
      .run();
    if (!claim.meta.changes) throw stale();
    await putPart(d, ticket.uploadId, ticket.token, 1, bytes);
    const saved = await completeUpload(d, ticket.uploadId, ticket.token);
    return { version: saved.versionId };
  } catch (error) {
    await abortUpload(d, ticket.uploadId, ticket.token).catch(() => undefined);
    throw error;
  }
}
