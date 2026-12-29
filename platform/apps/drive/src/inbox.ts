import { recipientKey } from "./visitor-mail.js";
import { z } from "zod";
import type {
  DriveRole,
  FilesContext,
  FilesInvite,
  FilesInbox,
  FilesPolicy,
  InboxCommand,
  InboxReplies,
  SharedTarget,
} from "@admetos/contracts";
import { accessReport, actorOf, auditStmt, canRead, DriveError, isLimited, spaceKey, visibleItem, visiblePage, type Drive } from "./drive.js";
import {enforce,restricted} from "./delivery.js";
import { guestFor, policy, type Person } from "./guest.js";

type Invitation = {
  visitor_until: number|null;
  visitor_at: number|null;
  id: string;
  org_id: string;
  target_id: string;
  sender_id: string;
  sender_email: string;
  recipient_email: string;
  role: DriveRole;
  note: string;
  state: "pending" | "accepted" | "revoked" | "declined";
  created_at: number;
  expires_at: number;
  accepted_by: string | null;
  accepted_org: string | null;
  accepted_at: number | null;
  spam_at: number | null;
  spam_by: string | null;
};
type Ask = {
  id: string;
  org_id: string;
  target_id: string;
  requester_id: string;
  requester_org: string;
  requester_email: string;
  role: DriveRole;
  note: string;
  created_at: number;
};
const day = 86400000;
const iso = (ms: number) => new Date(ms).toISOString();
const make = (prefix: string) => prefix + "_" + crypto.randomUUID().replaceAll("-", "");
const email = (context: FilesContext) => z.email().max(254).safeParse(context.verifiedEmail?.toLowerCase().trim()).data;
const denied = () => new DriveError("not_found", "Unavailable");
function address(context: FilesContext) {
  const value = email(context);
  if (!value) throw new DriveError("forbidden", "Sign in with a verified Admetos email");
  return value;
}
function expires(d: Drive, value: string) {
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at <= d.now() || at > d.now() + day * 90) throw new DriveError("invalid", "Choose an expiration within 90 days");
  return at;
}
export async function throttle(d: Drive, p: Person, op: string, max: number) {
  const r = await d.db
    .prepare(
      `INSERT INTO files_throttle(user_id,operation,window,uses) VALUES(?,?,?,1)
  ON CONFLICT(user_id,operation) DO UPDATE SET window=excluded.window,uses=CASE WHEN files_throttle.window<>excluded.window THEN 1 ELSE files_throttle.uses+1 END
  RETURNING uses`,
    )
    .bind(p.userId, op, Math.floor(d.now() / 3600000))
    .first<{ uses: number }>();
  if (!r || r.uses > max) throw new DriveError("rate_limited", "Try again in an hour");
}
async function requireManager(d: Drive, p: Person, id: string) {
  const node = await visibleItem(d, p, id);
  if (!node) throw denied();
  if (await isLimited(d,id)) throw new DriveError("forbidden","Limited folders accept workspace members and teams only");
  const item = node.folder ?? node.file;
  if (!item || item.space.kind === "app" || (item.space.kind==="team"&&p.role==="member") || !node.writable || !(await accessReport(d, p, id)).manager)
    throw new DriveError("forbidden", "Only a manager of this item can invite other accounts");
  return item;
}
async function checkExternal(d: Drive, org: string, role: DriveRole) {
  const settings = await policy(d, org);
  if (!settings.external || (role === "editor" && !settings.externalEdits))
    throw new DriveError("forbidden", "External sharing is restricted by this workspace");
}
async function configure(d: Drive, p: Person, value: FilesPolicy) {
  if (p.role === "member") throw new DriveError("forbidden", "Only workspace managers can set sharing policy");
  if (value.visitorCodes && value.external && !d.visitor) throw new DriveError("unavailable", "Email verification is unavailable.");
  const statements = [
    d.db
      .prepare(
        `INSERT INTO files_policy(org_id,allow_external,allow_links,external_edits,private_start,allow_visitor) VALUES(?,?,?,?,?,?)
  ON CONFLICT(org_id) DO UPDATE SET allow_external=excluded.allow_external,allow_links=excluded.allow_links,external_edits=excluded.external_edits,private_start=excluded.private_start,allow_visitor=excluded.allow_visitor`,
      )
      .bind(
        p.orgId,
        +value.external,
        +value.links,
        +(value.external && value.externalEdits),
        +value.privateStart,
        +(value.external && !!value.visitorCodes),
      ),
  ];
  if (!value.external || !value.externalEdits)
    statements.push(
      d.db
        .prepare(
          `UPDATE file_invitation SET state='revoked',updated_at=?
   WHERE org_id=? AND state IN ('accepted','pending') AND (?=0 OR role='editor')`,
        )
        .bind(d.now(), p.orgId, +value.external),
    );
  if (!value.links) statements.push(d.db.prepare("DELETE FROM share WHERE org_id=? AND grantee_kind='link'").bind(p.orgId));
  statements.push(
    auditStmt(d, p.orgId, actorOf(p), "files.policy", p.orgId, {
      links: +value.links,
      external: +value.external,
      edit: +value.externalEdits,
      privateStart: +value.privateStart,
      visitorCodes: +(value.external && !!value.visitorCodes),
    }),
  );
  await d.db.batch(statements);
  return policy(d, p.orgId);
}
const toTarget = (item: { id: string; name: string }): SharedTarget => ({
  id: item.id,
  name: item.name,
  folder: item.id.startsWith("fld_"),
});
function describe(d: Drive, a: Invitation, incoming: boolean, target?: SharedTarget): FilesInvite {
  return {
    ...(!incoming && d.visitor && a.visitor_until && a.visitor_until > d.now() && a.state === "pending" && !a.spam_at
      ? {
          visitor: {
            url: d.visitor.origin + "/visit/" + a.id,
            expiresAt: iso(a.visitor_until),
            ...(a.visitor_at ? { verifiedAt: iso(a.visitor_at) } : {}),
          },
        }
      : {}),
    id: a.id,
    email: incoming ? a.sender_email : a.recipient_email,
    note: a.note,
    role: a.role,
    state: a.expires_at <= d.now() && a.state !== "revoked" ? "expired" : a.state,
    createdAt: iso(a.created_at),
    expiresAt: iso(a.expires_at),
    ...(a.accepted_at ? { acceptedAt: iso(a.accepted_at) } : {}),
    ...(target ? { target } : {}),
  };
}
async function find(d: Drive, id: string) {
  const invite = await d.db.prepare("SELECT * FROM file_invitation WHERE id=?").bind(id).first<Invitation>();
  if (!invite) throw denied();
  return invite;
}
async function invite(d: Drive, p: Person, context: FilesContext, a: Extract<InboxCommand, { op: "invite" }>) {
  const sender = address(context),
    recipient = a.email.toLowerCase();
  if (sender === recipient) throw new DriveError("invalid", "You already have access");
  await throttle(d, p, "invite", 60);
  const item = await requireManager(d, p, a.id);
  const location = spaceKey(item.space);
  await enforce(d, p, p.orgId, a.id, ["external", "share"]);
  await checkExternal(d, p.orgId, a.role);
  const id = make("inv"),
    now = d.now(),
    end = expires(d, a.expiresAt);
  let visitor: { url: string; expiresAt: string } | undefined;
  if (a.visitor) {
    if (
      !d.visitor ||
      !d.filePrincipal ||
      !(await policy(d, p.orgId)).visitorCodes ||
      a.role !== "viewer" ||
      !("versionId" in item) ||
      item.scan !== "clean"
    )
      throw new DriveError("forbidden", "Email codes require an eligible file and a viewer invitation.");
    if (
      d.requireScanner &&
      !(await d.db
        .prepare("SELECT 1 FROM file_version WHERE org_id=? AND file_id=? AND id=? AND scan='clean' AND inspection='managed'")
        .bind(p.orgId, a.id, item.versionId)
        .first())
    )
      throw new DriveError("forbidden", "This file needs a full inspection before you can enable guest access.");
    await enforce(d, null, p.orgId, a.id, ["share", "external", "download", "copy", "print"], true);
    visitor = { url: d.visitor.origin + "/visit/" + id, expiresAt: iso(Math.min(end, now + 7 * day)) };
  }
  const [, added] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE file_invitation SET state='revoked',updated_at=? WHERE org_id=? AND target_id=? AND recipient_email=? AND expires_at<=? AND state IN ('accepted','pending')`,
      )
      .bind(now, p.orgId, a.id, recipient, now),
    d.db
      .prepare(
        `INSERT OR IGNORE INTO file_invitation(id,org_id,sender_id,sender_email,target_id,recipient_email,role,note,created_at,expires_at,updated_at,state,visitor_until)
     SELECT ?,?,?,?,?,?,?,?,?,?,?,'pending',? FROM ${a.id.startsWith("fld_") ? "folder" : "file"}
     WHERE id=? AND org_id=? AND space_kind=? AND space_ref=? AND trashed_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM files_policy WHERE org_id=? AND allow_external=0)
     ${visitor ? `AND scan='clean' AND EXISTS (SELECT 1 FROM files_policy WHERE org_id=? AND allow_external=1 AND allow_visitor=1)` : ""}`,
      )
      .bind(
        id,
        p.orgId,
        p.userId,
        sender,
        a.id,
        recipient,
        a.role,
        a.note,
        now,
        end,
        now,
        visitor ? Date.parse(visitor.expiresAt) : null,
        a.id,
        p.orgId,
        location.kind,
        location.ref,
        p.orgId,
        ...(visitor ? [p.orgId] : []),
      ),
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      "file.invited",
      a.id,
      { invite: id, role: a.role, ...(visitor ? { visitorUntil: visitor.expiresAt } : {}) },
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (!added?.meta.changes)
    throw new DriveError("conflict", "An invitation is active or the item moved. Check access before trying again.");
  return { id, ...(visitor ? { visitor } : {}) };
}
type SpamPage = InboxReplies["spamInvitations"];
// This page deliberately omits target IDs, names, message text and previews.
// It doesn't participate in inbox counts, notifications or approval prompts.
async function spamInvitations(d: Drive, p: Person, context: FilesContext, before?: SpamPage["next"]): Promise<SpamPage> {
  const verified = email(context);
  if (!verified) return { items: [] };
  const rows = await d.db
    .prepare(
      `SELECT a.id,a.sender_email,a.role,a.spam_at,
      min(a.expires_at,a.spam_at+2592000000) AS until
    FROM file_invitation a LEFT JOIN files_policy cfg ON a.org_id=cfg.org_id
    WHERE a.state='pending' AND a.spam_at IS NOT NULL AND a.spam_by=?1 AND a.recipient_email=?2
      AND (a.accepted_by IS NULL OR (a.accepted_by=?1 AND a.accepted_org=?3))
      AND min(a.expires_at,a.spam_at+2592000000)>?4 AND coalesce(cfg.allow_external,1)=1
      AND (a.role<>'editor' OR cfg.external_edits=1)
      AND NOT EXISTS(SELECT 1 FROM file_block WHERE user_id=?1 AND sender_id=a.sender_id)
      AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=a.org_id AND user_id=a.sender_id)
      AND (a.spam_at,a.id)<(?5,?6) ORDER BY a.spam_at DESC,a.id DESC LIMIT 41`,
    )
    .bind(p.userId, verified, p.orgId, d.now(), before?.at ?? Number.MAX_SAFE_INTEGER, before?.id ?? "")
    .all<{ id: string; sender_email: string; role: DriveRole; spam_at: number; until: number }>();
  const last = rows.results[39];
  return {
    items: rows.results
      .slice(0, 40)
      .map((a) => ({ id: a.id, sender: a.sender_email, role: a.role, moved: iso(a.spam_at), until: iso(a.until) })),
    ...(rows.results.length > 40 && last ? { next: { at: last.spam_at, id: last.id } } : {}),
  };
}

async function quarantine(d: Drive, p: Person, ctx: FilesContext, a: Invitation, action: "spam" | "restore") {
  const verified = address(ctx),
    now = d.now(),
    restore = action === "restore";
  if (a.recipient_email !== verified || (a.accepted_by && (a.accepted_by !== p.userId || a.accepted_org !== p.orgId))) throw denied();
  if (restore) {
    if (a.spam_by !== p.userId || a.spam_at === null || a.spam_at + 30 * day <= now || a.state !== "pending") throw denied();
    await checkExternal(d, a.org_id, a.role);
    await enforce(d, null, a.org_id, a.target_id, ["external"]);
  } else if (a.spam_by) throw denied();
  // Switching back to pending drops guest access to every descendant,
  // including reviews and unfinished guest writes. Retain any previous
  // account binding so a recycled email cannot inherit the discussion.
  const update = restore
    ? `UPDATE file_invitation SET spam_by=NULL,spam_at=NULL,updated_at=?1
       WHERE state='pending' AND spam_by=?2 AND spam_at IS NOT NULL AND spam_at+2592000000>?1
       AND NOT EXISTS (SELECT 1 FROM departed WHERE org_id=file_invitation.org_id AND user_id=file_invitation.sender_id)
       AND NOT EXISTS (SELECT 1 FROM files_policy c WHERE c.org_id=file_invitation.org_id AND
         (c.allow_external=0 OR (file_invitation.role='editor' AND c.external_edits=0)))
       AND EXISTS(SELECT 1 FROM ${a.target_id.startsWith("fld_") ? "folder" : "file"} t
         WHERE t.id=file_invitation.target_id AND t.org_id=file_invitation.org_id AND t.trashed_at IS NULL
         ${a.target_id.startsWith("fld_") ? "" : "AND t.scan='clean'"})`
    : `UPDATE file_invitation SET state='pending',accepted_at=NULL,spam_by=?2,spam_at=?1,updated_at=?1
       WHERE state IN ('pending','accepted') AND spam_by IS NULL`;
  const [changed] = await d.db.batch([
    d.db
      .prepare(
        update +
          ` AND id=?3 AND expires_at>?1 AND recipient_email=?4
      AND (accepted_by IS NULL OR (accepted_by=?2 AND accepted_org=?5))
      AND NOT EXISTS(SELECT 1 FROM file_block WHERE user_id=?2 AND sender_id=file_invitation.sender_id)`,
      )
      .bind(now, p.userId, a.id, verified, p.orgId),
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      restore ? "invitation.restored" : "invitation.quarantined",
      a.id,
      {},
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (!changed?.meta.changes) throw denied();
  return null;
}

async function decide(
  d: Drive,
  p: Person,
  context: FilesContext,
  id: string,
  action: Extract<InboxCommand, { op: "inviteDecision" }>["action"],
) {
  const a = await find(d, id);
  const now = d.now();
  const actor = actorOf(p);
  if (action === "revoke" || action === "endVisit") {
    if (a.org_id !== p.orgId) throw denied();
    if (a.sender_id !== p.userId) await requireManager(d, p, a.target_id);
    if (action === "endVisit") {
      await d.db.batch([
        d.db.prepare("UPDATE file_invitation SET visitor_until=NULL,updated_at=? WHERE id=? AND visitor_until IS NOT NULL").bind(now, id),
        auditStmt(d, p.orgId, actor, "visitor.ended", a.target_id, { invite: id }, { when: "changes()=1", args: [] }),
      ]);
      return null;
    }
    await d.db.batch([
      d.db.prepare("UPDATE file_invitation SET state='revoked',updated_at=? WHERE id=? AND state IN ('accepted','pending')").bind(now, id),
      auditStmt(d, p.orgId, actor, "invitation.revoked", a.target_id, { invite: id }, { when: "changes()=1", args: [] }),
    ]);
    return null;
  }
  if (a.accepted_by ? a.accepted_by !== p.userId : a.recipient_email !== address(context)) throw denied();
  if ((a.state !== "accepted" && a.state !== "pending") || a.expires_at <= now || p.userId === a.sender_id) throw denied();
  if (a.spam_by && (a.spam_by !== p.userId || (a.accepted_org !== null && a.accepted_org !== p.orgId))) throw denied();
  if (action === "spam" || action === "restore") return quarantine(d, p, context, a, action);
  if (action === "block" || action === "report") {
    await d.db.batch([
      d.db
        .prepare(
          `INSERT INTO file_block(user_id,sender_id,sender_email,added_at,reported,recipient_key) VALUES(?,?,?,?,?,?)
       ON CONFLICT(user_id,sender_id) DO UPDATE SET reported=max(file_block.reported,excluded.reported),recipient_key=excluded.recipient_key`,
        )
        .bind(
          p.userId,
          a.sender_id,
          a.sender_email,
          now,
          +(action === "report"),
          await recipientKey(d.urlSecret, email(context) ?? a.recipient_email),
        ),
      d.db
        .prepare(
          `UPDATE file_invitation SET state='declined',updated_at=? WHERE sender_id=? AND
       ((accepted_by=? AND state='accepted') OR (recipient_email=? AND state='pending'))`,
        )
        .bind(now, a.sender_id, p.userId, email(context) ?? ""),
      auditStmt(d, p.orgId, actor, action === "report" ? "invitation.reported" : "invitation.blocked", id),
      ...(action === "report" ? [auditStmt(d, a.org_id, actor, "invitation.abuse", a.target_id, { invite: id })] : []),
    ]);
    return null;
  }
  if (action === "leave" || action === "decline") {
    await d.db
      .prepare("UPDATE file_invitation SET state='declined',updated_at=? WHERE id=? AND state IN ('accepted','pending')")
      .bind(now, id)
      .run();
    return null;
  }
  if (a.state !== "pending" || a.spam_by || a.recipient_email !== address(context)) throw denied();
  await checkExternal(d, a.org_id, a.role);
  await enforce(d, null, a.org_id, a.target_id, ["external"]);
  const [accepted] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE file_invitation SET accepted_by=?1,accepted_org=?2,accepted_at=?3,updated_at=?3,state='accepted'
    WHERE id=?4 AND state='pending' AND spam_by IS NULL AND expires_at>?3 AND recipient_email=?5
    AND (accepted_by IS NULL OR (accepted_by=?1 AND accepted_org=?2))
    AND NOT EXISTS(SELECT 1 FROM file_block WHERE user_id=?1 AND sender_id=file_invitation.sender_id)
    AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=file_invitation.org_id AND user_id=file_invitation.sender_id)`,
      )
      .bind(p.userId, p.orgId, now, id, address(context)),
    auditStmt(d, a.org_id, actor, "invitation.accepted", a.target_id, { invite: id }, { when: "changes()=1", args: [] }),
  ]);
  if (!accepted?.meta.changes) throw denied();
  return null;
}

// Derive the current ancestry for every conversation. A note cannot act as
// a lasting capability or disclose a name after a move, expiry or revocation.
async function conversations(d: Drive, p: Person): Promise<FilesInbox["conversations"]> {
  const { results } = await d.db
    .prepare(
      `WITH RECURSIVE
   accepted AS (
    SELECT a.*,a.sender_id=?1 AND a.org_id=?2 AS owner FROM file_invitation a
     LEFT JOIN files_policy cfg ON cfg.org_id=a.org_id
    WHERE a.state='accepted' AND a.expires_at>?3 AND coalesce(cfg.allow_external,1)=1
      AND (a.role<>'editor' OR cfg.external_edits=1)
      AND ((a.sender_id=?1 AND a.org_id=?2) OR (a.accepted_by=?1 AND a.accepted_org=?2))
      AND NOT EXISTS(SELECT 1 FROM file_block WHERE user_id=a.accepted_by AND sender_id=a.sender_id)
      AND NOT EXISTS(SELECT 1 FROM departed WHERE (org_id=a.org_id AND user_id=a.sender_id) OR (org_id=a.accepted_org AND user_id=a.accepted_by))
   ),
   threads AS (
    SELECT n.invitation,n.file_id,MAX(n.created_at) AS modified,SUM(n.author_id<>?1 AND n.seen_at IS NULL) AS unread
    FROM file_guest_note n JOIN accepted a ON a.id=n.invitation GROUP BY n.invitation,n.file_id
   ),
   path(file_id,id,parent,org) AS (
    SELECT id,id,folder_id,org_id FROM file WHERE id IN (SELECT file_id FROM threads) AND scan='clean' AND trashed_at IS NULL
    UNION SELECT x.file_id,f.id,f.parent_id,f.org_id FROM folder f JOIN path x ON f.id=x.parent AND x.org=f.org_id WHERE f.trashed_at IS NULL
   )
   SELECT t.*,f.name,f.version_id,a.owner,a.sender_email,a.recipient_email,a.role
   FROM threads t JOIN accepted a ON a.id=t.invitation JOIN file f ON f.id=t.file_id AND f.org_id=a.org_id
   JOIN path x ON x.file_id=t.file_id AND x.id=a.target_id
   WHERE f.space_kind<>'app'
    AND (f.space_kind<>'team' OR EXISTS (SELECT 1 FROM team WHERE org_id=f.org_id AND team_id=f.space_ref AND deleted_at IS NULL))
    AND (a.owner=0 OR (f.space_kind='private' AND f.space_ref=?1) OR (f.space_kind<>'private' AND ?4))
    AND NOT EXISTS(SELECT 1 FROM file_deletion d JOIN path y ON y.id=d.target_id WHERE y.file_id=f.id)
   ORDER BY t.unread>0 DESC,t.modified DESC LIMIT 100`,
    )
    .bind(p.userId, p.orgId, d.now(), p.role === "member" ? 0 : 1)
    .all<{
      invitation: string;
      file_id: string;
      name: string;
      version_id: string;
      modified: number;
      unread: number;
      owner: number;
      recipient_email: string;
      sender_email: string;
      role: DriveRole;
    }>();
  return results.map((row) => ({
    invitation: row.invitation,
    file: row.file_id,
    name: row.name,
    version: row.version_id,
    at: iso(row.modified),
    unread: row.unread,
    email: row.owner ? row.recipient_email : row.sender_email,
    writable: !!row.owner || row.role !== "viewer",
  }));
}

export async function inbox(d: Drive, p: Person, ctx: FilesContext): Promise<FilesInbox> {
  const now = d.now(),
    verified = email(ctx);
  const [incoming, outgoing, blocked, requests, replies, notices, discussions] = await Promise.all([
    d.db
      .prepare(
        `SELECT a.* FROM file_invitation a LEFT JOIN files_policy cfg ON a.org_id=cfg.org_id
     WHERE ((a.state='pending' AND a.spam_by IS NULL AND a.recipient_email=?1 AND a.sender_id<>?2
          AND (a.accepted_by IS NULL OR (a.accepted_by=?2 AND a.accepted_org=?3)))
       OR (a.state='accepted' AND a.accepted_by=?2 AND a.accepted_org=?3))
     AND a.expires_at>?4 AND coalesce(cfg.allow_external,1)=1
     AND NOT EXISTS(SELECT 1 FROM file_block WHERE user_id=?2 AND sender_id=a.sender_id)
     AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=a.org_id AND user_id=a.sender_id)
     ORDER BY a.state DESC,a.updated_at DESC LIMIT 100`,
      )
      .bind(verified ?? "", p.userId, p.orgId, now)
      .all<Invitation>(),
    d.db
      .prepare("SELECT * FROM file_invitation WHERE sender_id=? AND org_id=? ORDER BY updated_at DESC LIMIT 100")
      .bind(p.userId, p.orgId)
      .all<Invitation>(),
    d.db
      .prepare("SELECT sender_id,sender_email,reported FROM file_block WHERE user_id=? ORDER BY added_at DESC LIMIT 100")
      .bind(p.userId)
      .all<{ sender_id: string; sender_email: string; reported: number }>(),
    d.db
      .prepare(
        `SELECT * FROM file_access_request r WHERE org_id=? AND decision IS NULL AND created_at>? AND NOT EXISTS
       (SELECT 1 FROM file_block WHERE user_id=? AND sender_id=r.requester_id) ORDER BY created_at DESC LIMIT 100`,
      )
      .bind(p.orgId, now - 30 * day, p.userId)
      .all<Ask>(),
    d.db
      .prepare(
        `SELECT id,decision,decided_at FROM file_access_request WHERE requester_id=? AND requester_org=? AND decided_at>? ORDER BY decided_at DESC LIMIT 25`,
      )
      .bind(p.userId, p.orgId, now - 30 * day)
      .all<{ id: string; decision: string; decided_at: number }>(),
    d.db
      .prepare(
        `SELECT n.id,n.target_id,n.created_at,n.note FROM files_notice n JOIN share s ON n.share_id=s.id
      WHERE n.org_id=? AND n.user_id=? AND n.seen_at IS NULL AND (s.expires_at IS NULL OR s.expires_at>?) ORDER BY n.created_at DESC LIMIT 100`,
      )
      .bind(p.orgId, p.userId, now)
      .all<{ id: string; target_id: string; created_at: number; note: string }>(),
    conversations(d, p),
  ]);
  const targets = new Set([...outgoing.results, ...requests.results, ...notices.results].map((r) => r.target_id));
  const allowed = await visiblePage(d, p, [...targets]);
  const target = (id: string) => {
    const entry = allowed.get(id);
    const node = entry?.file ?? entry?.folder;
    return node && toTarget(node);
  };
  const incomingIds = incoming.results.filter((a) => a.state === "accepted").map((a) => a.target_id);
  const incomingTargets = new Map<string, SharedTarget>();
  if (incomingIds.length) {
    const names = await d.db
      .prepare(
        `WITH invited AS (SELECT target_id FROM file_invitation WHERE accepted_by=? AND accepted_org=? AND state='accepted' AND expires_at>? AND target_id IN (SELECT value FROM json_each(?)))
   SELECT id,name FROM file WHERE id IN invited AND trashed_at IS NULL AND scan='clean' AND (space_kind<>'team' OR EXISTS(SELECT 1 FROM team t WHERE t.org_id=file.org_id AND t.team_id=file.space_ref AND t.deleted_at IS NULL))
   UNION ALL SELECT id,name FROM folder WHERE id IN invited AND trashed_at IS NULL AND (space_kind<>'team' OR EXISTS(SELECT 1 FROM team t WHERE t.org_id=folder.org_id AND t.team_id=folder.space_ref AND t.deleted_at IS NULL))`,
      )
      .bind(p.userId, p.orgId, now, JSON.stringify(incomingIds))
      .all<{ id: string; name: string }>();
    const hidden=new Set<string>();
    for(const org of new Set(incoming.results.map(r=>r.org_id))){
       const ids=incoming.results.filter(r=>r.org_id===org).map(r=>r.target_id);
       for(const id of await restricted(d,null,org,ids,["external"]))hidden.add(id);
    }
    for (const node of names.results) if(!hidden.has(node.id))incomingTargets.set(node.id, toTarget(node));
  }
  const waiting: FilesInbox["requests"] = [];
  for (const a of requests.results) {
    const node = target(a.target_id);
    if (!node) continue;
    const row = allowed.get(a.target_id);
    const where = (row?.file ?? row?.folder)?.space;
    if (!where || where.kind === "app" || (where.kind === "private" ? where.userId !== p.userId : p.role === "member")) continue;
    waiting.push({ id: a.id, email: a.requester_email, target: node, role: a.role, note: a.note, at: iso(a.created_at) });
  }
  return {
    verified: !!verified,
    conversations: discussions,
    incoming: incoming.results.map((a) => describe(d, a, true, incomingTargets.get(a.target_id))),
    outgoing: outgoing.results.map((a) => describe(d, a, false, target(a.target_id))),
    blocked: blocked.results.map((b) => ({ id: b.sender_id, email: b.sender_email, reported: !!b.reported })),
    requests: waiting,
    decisions: replies.results.map((r) => ({ id: r.id, approved: r.decision === "approved", at: iso(r.decided_at) })),
    notices: notices.results.flatMap((r) => {
      const node = target(r.target_id);
      return node ? [{ id: r.id, target: node, note: r.note, at: iso(r.created_at) }] : [];
    }),
  };
}

async function ask(d: Drive, p: Person, ctx: FilesContext, a: Extract<InboxCommand, { op: "askAccess" }>) {
  const sender = address(ctx);
  await throttle(d, p, "request", 12);
  // A nonexistent id, disabled share, repeat request and a successfully
  // delivered message all have the same response. Never return owner details.
  await d.db.batch([
    d.db
      .prepare("DELETE FROM file_access_request WHERE requester_id=? AND target_id=? AND created_at<? AND decision IS NULL")
      .bind(p.userId, a.id, d.now() - 30 * day),
    d.db
      .prepare(
        `INSERT OR IGNORE INTO file_access_request(id,org_id,target_id,requester_id,requester_org,requester_email,role,note,created_at)
    SELECT ?,n.org_id,n.id,?,?,?,?,?,? FROM (
      SELECT id,org_id,space_kind FROM file WHERE id=? AND trashed_at IS NULL AND scan='clean'
      UNION SELECT id,org_id,space_kind FROM folder WHERE id=? AND trashed_at IS NULL
    ) n LEFT JOIN files_policy cfg ON cfg.org_id=n.org_id WHERE n.space_kind<>'app' AND coalesce(cfg.allow_external,1)=1 AND NOT EXISTS(SELECT 1 FROM files_limited WHERE id=n.id)
     AND NOT EXISTS (SELECT 1 FROM file_access_request WHERE target_id=n.id AND requester_id=? AND created_at>?)`,
      )
      .bind(make("ask"), p.userId, p.orgId, sender, a.role, a.note, d.now(), a.id, a.id, p.userId, d.now() - day),
  ]);
  return null;
}
async function respond(d: Drive, p: Person, ctx: FilesContext, a: Extract<InboxCommand, { op: "decideAccess" }>) {
  const request = await d.db
    .prepare("SELECT * FROM file_access_request WHERE id=? AND org_id=? AND decision IS NULL AND created_at>?")
    .bind(a.id, p.orgId, d.now() - 30 * day)
    .first<Ask>();
  if (!request) throw denied();
  await requireManager(d, p, request.target_id);
  const now = d.now();
  const statements = [
    d.db
      .prepare("UPDATE file_access_request SET decision=?,decided_at=?,decided_by=? WHERE id=? AND decision IS NULL")
      .bind(a.role ? "approved" : "declined", now, p.userId, a.id),
  ];
  if (a.role) {
    const sender = address(ctx);
    const rank = { viewer: 1, commenter: 2, editor: 3 };
    if (sender === request.requester_email || rank[a.role] > rank[request.role])
      throw new DriveError("invalid", "Choose the requested role or a more limited one");
    await enforce(d,p,p.orgId,request.target_id,["external","share"]);
    await checkExternal(d, p.orgId, a.role);
    const end = a.expiresAt ? expires(d, a.expiresAt) : now + 30 * day;
    // Both sides have explicitly consented. A racing decision must not add
    // a second grant, and an existing recipient must not be overwritten.
    statements.push(
      d.db
        .prepare(
          `INSERT INTO file_invitation
    (id,org_id,sender_id,sender_email,target_id,recipient_email,role,created_at,expires_at,updated_at,state,accepted_by,accepted_org,accepted_at)
    SELECT ?,?,?,?,?,?,?,?,?,?,'accepted',?,?,? WHERE changes()=1`,
        )
        .bind(
          make("inv"),
          p.orgId,
          p.userId,
          sender,
          request.target_id,
          request.requester_email,
          a.role,
          now,
          end,
          now,
          request.requester_id,
          request.requester_org,
          now,
        ),
    );
  }
  statements.push(
    auditStmt(
      d,
      p.orgId,
      actorOf(p),
      a.role ? "access.approved" : "access.declined",
      request.target_id,
      { request: a.id },
      { when: "changes()=1", args: [] },
    ),
  );
  try {
    const [r] = await d.db.batch(statements);
    if (!r?.meta.changes) throw denied();
  } catch (err) {
    if (String(err).includes("UNIQUE")) throw new DriveError("conflict", "Review the existing invitation first");
    throw err;
  }
  return null;
}

async function explore(d: Drive, p: Person, a: Extract<InboxCommand, { op: "inviteFolder" }>) {
  if (!a.folder.startsWith("fld_")) throw denied();
  const person = await guestFor(d, p, a.folder, a.id);
  if (!person) throw denied();
  const folder = await d.db.prepare("SELECT name FROM folder WHERE id=? AND trashed_at IS NULL").bind(a.folder).first<{ name: string }>();
  if (!folder) throw denied();
  const found = await d.db
    .prepare(
      `SELECT id,name FROM (
   SELECT id,name FROM file WHERE org_id=?1 AND folder_id=?2 AND trashed_at IS NULL AND scan='clean'
   UNION ALL SELECT id,name FROM folder WHERE org_id=?1 AND parent_id=?2 AND trashed_at IS NULL
   ) WHERE id>?3 ORDER BY id LIMIT 101`,
    )
    .bind(person.orgId, a.folder, a.cursor ?? "")
    .all<{ id: string; name: string }>();
  const hidden=await restricted(d,null,person.orgId,found.results.map(r=>r.id),["external"]);
  return {
    folder: folder.name,
    items: found.results.slice(0, 100).filter(r=>!hidden.has(r.id)).map(toTarget),
    ...(found.results.length > 100 ? { cursor: found.results[99]!.id } : {}),
  };
}

async function review(d: Drive, p: Person, a: Extract<InboxCommand, { op: "review" }>) {
  const i = await find(d, a.id);
  if (!i.accepted_by || !i.accepted_org) throw denied();
  const guest = p.userId === i.accepted_by && p.orgId === i.accepted_org;
  if (!guest) {
    if (p.orgId !== i.org_id || p.userId !== i.sender_id) throw denied();
    await requireManager(d, p, i.target_id);
    if (!(await visibleItem(d, p, a.file))?.file) throw denied();
  }
  const scope = await guestFor(d, { ...p, userId: i.accepted_by, orgId: i.accepted_org }, a.file, a.id);
  if (!scope?.guest) throw denied();
  const file = await d.db
    .prepare("SELECT version_id FROM file WHERE id=? AND scan='clean' AND trashed_at IS NULL")
    .bind(a.file)
    .first<{ version_id: string }>();
  if (!file) throw denied();
  if (a.post) {
    if (guest && scope.guest.role === "viewer") throw new DriveError("forbidden", "Only reviewers and editors can comment");
    if (a.post.version !== file.version_id) throw new DriveError("conflict", "Open the current revision to comment");
    await throttle(d, p, "reviews", 180);
    const r = await d.db
      .prepare(
        `INSERT INTO file_guest_note(id,invitation,file_id,version_id,author_id,body,created_at)
      SELECT ?,?,?,?,?,?,? FROM file_invitation WHERE id=? AND state='accepted' AND expires_at>?`,
      )
      .bind(make("msg"), a.id, a.file, a.post.version, p.userId, a.post.body, d.now(), a.id, d.now())
      .run();
    if (!r.meta.changes) throw denied();
  }
  const entries = await d.db
    .prepare(
      `SELECT id,author_id,created_at,version_id,body FROM file_guest_note WHERE invitation=?1 AND file_id=?2
       AND (?3 IS NULL OR (created_at,id)<(SELECT created_at,id FROM file_guest_note WHERE id=?3 AND invitation=?1 AND file_id=?2))
       ORDER BY created_at DESC, id DESC LIMIT 101`,
    )
    .bind(a.id, a.file, a.before ?? null)
    .all<{ id: string; author_id: string; created_at: number; version_id: string; body: string }>();
  const more = entries.results.length > 100;
  if (more) entries.results.pop();
  if (entries.results.some((m) => m.author_id !== p.userId)) {
    await d.db
      .prepare(
        `UPDATE file_guest_note SET seen_at=? WHERE invitation=? AND file_id=? AND author_id<>?
      AND seen_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
      )
      .bind(d.now(), a.id, a.file, p.userId, JSON.stringify(entries.results.map((m) => m.id)))
      .run();
  }
  return {
    more,
    items: entries.results
      .reverse()
      .map((m) => ({ id: m.id, at: iso(m.created_at), version: m.version_id, body: m.body, mine: m.author_id === p.userId })),
  };
}

export async function handleInbox(d: Drive, p: Person, ctx: FilesContext, a: InboxCommand): Promise<InboxReplies[keyof InboxReplies]> {
  if (!canRead(p) || p.guest) throw denied();
  switch (a.op) {
    case "policy":
      return a.value ? configure(d, p, a.value) : policy(d, p.orgId);
    case "inbox":
      return inbox(d, p, ctx);
    case "invitations": {
      // Owners may review active invitations. Only the inviter can read an
      // optional private message sent to a recipient.
      await requireManager(d, p, a.id);
      const r = await d.db
        .prepare(
          "SELECT * FROM file_invitation WHERE org_id=? AND target_id=? AND expires_at>? AND state IN ('accepted','pending') ORDER BY updated_at DESC LIMIT 100",
        )
        .bind(p.orgId, a.id, d.now())
        .all<Invitation>();
      return r.results.map((i) => describe(d, { ...i, note: i.sender_id === p.userId ? i.note : "" }, false));
    }
    case "invite":
      return invite(d, p, ctx, a);
    case "inviteUpdate": {
      const i = await find(d, a.id);
      if (i.org_id !== p.orgId || i.expires_at <= d.now() || !["accepted", "pending"].includes(i.state)) throw denied();
      await requireManager(d, p, i.target_id);
      await enforce(d,p,p.orgId,i.target_id,["external","share"]);
      await checkExternal(d, p.orgId, a.role);
      const end = expires(d, a.expiresAt);
      const [updated] = await d.db.batch([
        d.db
          .prepare("UPDATE file_invitation SET role=?,expires_at=?,updated_at=? WHERE id=? AND state IN ('accepted','pending') AND expires_at>? AND role=? AND expires_at=?")
          .bind(a.role, end, d.now(), i.id, d.now(), a.expected?.role??i.role, a.expected? Date.parse(a.expected.expiresAt):i.expires_at),
        auditStmt(d, p.orgId, actorOf(p), "invitation.changed", i.target_id, { invite: a.id, role: a.role }, { when: "changes()=1", args: [] }),
      ]);
      if (!updated?.meta.changes) throw new DriveError("conflict","Review the current invitation before changing it.");
      return null;
    }
    case "spamInvitations":
      return spamInvitations(d,p,ctx,a.before);
    case "inviteDecision":
      return decide(d, p, ctx, a.id, a.action);
    case "unblock":
      await d.db.prepare("DELETE FROM file_block WHERE user_id=? AND sender_id=?").bind(p.userId, a.user).run();
      return null;
    case "acknowledge":
      await d.db.prepare("UPDATE files_notice SET seen_at=? WHERE org_id=? AND user_id=? AND id=?").bind(d.now(), p.orgId, p.userId, a.id).run();
      return null;
    case "askAccess":
      return ask(d, p, ctx, a);
    case "decideAccess":
      return respond(d, p, ctx, a);
    case "inviteFolder":
      return explore(d, p, a);
    case "review":
      return review(d, p, a);
  }
}
