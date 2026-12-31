import type { AdminCommand, AdminReplies, ExposureChannel, ExternalRecord, AuditEvent } from "@admetos/contracts";
import { sharingControls } from "./access/review.js";
import { visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, canWrite, type Person } from "./core/identity.js";
import { listActivity } from "./items/activity.js";
import { unshare } from "./sharing/grants.js";
import { disconnect } from "./connections.js";
import { handleInbox } from "./inbox.js";
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
const denied = () => new DriveError("forbidden", "Ask a workspace owner or administrator for help with this review");
type RecordRow = {
  id: string;
  actor: string;
  channel: ExposureChannel;
  target: string;
  created: number;
  expires: number | null;
  role: string;
  pending: number;
  app: string | null;
  used_files: number | null;
  max_files: number | null;
  used_bytes: number | null;
  max_bytes: number | null;
};
const PAGE = 20;
// Restrict each branch to the requested targets before walking inheritance.
// In particular, neither link hashes nor messages/recipient emails are selected.
function grants(targets?: string) {
  const within = (field: string) => (targets ? " AND " + field + " IN (" + targets + ")" : "");
  return `grants(id,actor,channel,target,created,expires,role,pending,app,used_files,max_files,used_bytes,max_bytes) AS (
 SELECT id,created_by,CASE WHEN grantee_kind='workspace' THEN 'workspace' WHEN role='upload' THEN 'request' ELSE 'link' END,
  target_id,created_at,expires_at,role,0,NULL,used_files,max_files,used_bytes,max_bytes
  FROM share WHERE org_id=?1 AND grantee_kind IN ('link','workspace') AND (grantee_kind='link' OR grantee_id<>?1)
  AND (expires_at IS NULL OR expires_at>?2)${within("target_id")}
 UNION ALL
 SELECT id,sender_id,'invitation',target_id,created_at,expires_at,role,state='pending',NULL,NULL,NULL,NULL,NULL
  FROM file_invitation WHERE org_id=?1 AND state IN ('pending','accepted') AND expires_at>?2${within("target_id")}
 UNION ALL
 SELECT id,owner,'app',file_id,created_at,expires_at,action,0,app_id,NULL,NULL,NULL,NULL
  FROM files_app_grant WHERE org_id=?1 AND revoked_at IS NULL AND expires_at>?2${within("file_id")}
 )`;
}
const ownerOrAdmin = (p: Person) => p.role === "owner" || p.role === "admin";
async function review(d: Drive, p: Person, a: Extract<AdminCommand, { op: "register" }>): Promise<AdminReplies["register"]> {
  if (a.scope === "workspace" && !ownerOrAdmin(p)) throw denied();
  const [timestamp, id] = a.cursor?.split(".") ?? [];
  // The same workspace limits as the Activity panel. Being a workspace
  // administrator does not entitle a person to another member's private list.
  const { results } = await d.db
    .prepare(
      `WITH ${grants()}
 SELECT g.* FROM grants g LEFT JOIN file f ON f.org_id=?1 AND f.id=g.target LEFT JOIN folder h ON h.org_id=?1 AND h.id=g.target
 WHERE (?3 IS NULL OR g.channel=?3) AND (?4 IS NULL OR (g.created,g.id)<(?4,?5))
 AND CASE WHEN ?6='mine' THEN g.actor=?7
 ELSE coalesce(f.space_kind,h.space_kind) IN ('team','workspace')
 OR (coalesce(f.space_kind,h.space_kind)='private' AND (coalesce(f.space_ref,h.space_ref)=?7
 OR EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=coalesce(f.space_ref,h.space_ref)))) END
 ORDER BY g.created DESC,g.id DESC LIMIT ${PAGE + 1}`,
    )
    .bind(p.orgId, d.now(), a.channel ?? null, timestamp ? Number(timestamp) : null, id ?? null, a.scope, p.userId)
    .all<RecordRow>();
  const page = results.slice(0, PAGE);
  const rights = await visiblePage(d, p, [...new Set(page.map((row) => row.target))]);
  const controls = new Map<string, Awaited<ReturnType<typeof sharingControls>>>();
  const items: ExternalRecord[] = [];
  for (const r of page) {
    const live = rights.get(r.target),
      node = live?.file ?? live?.folder;
    if (!node || node.space.kind === "app") continue;
    let rule = controls.get(r.target);
    if (!rule) {
      try {
        rule = await sharingControls(d, p, r.target);
      } catch (e) {
        if (e instanceof DriveError) continue;
        throw e;
      }
      controls.set(r.target, rule);
    }
    const canRevoke = canWrite(p) && (r.channel === "app" || r.channel === "invitation" ? rule.manager || r.actor === p.userId : rule.canShare);
    items.push({
      id: r.id,
      target: r.target,
      name: node.name,
      folder: !!live?.folder,
      actor: r.actor,
      channel: r.channel,
      role: r.role,
      canRevoke,
      created: iso(r.created)!,
      expires: iso(r.expires),
      ...(r.app ? { product: r.app } : {}),
      ...(r.pending ? { pending: true } : {}),
      ...(r.max_files !== null
        ? { capacity: { used: r.used_files ?? 0, limit: r.max_files, bytes: r.used_bytes ?? 0, limitBytes: r.max_bytes } }
        : {}),
    });
  }
  const last = page.at(-1);
  return { items, cursor: last && results.length > PAGE ? last.created + "." + last.id : null };
}

async function close(d: Drive, p: Person, a: Extract<AdminCommand, { op: "closeExposure" }>): Promise<{ ok: true }> {
  if (!canWrite(p)) throw denied();
  const row = await d.db
    .prepare(`WITH ${grants("SELECT ?3")} SELECT * FROM grants WHERE id=?4`)
    .bind(p.orgId, d.now(), a.target, a.id)
    .first<RecordRow>();
  if (!row || row.channel !== a.channel || row.target !== a.target || row.role !== a.role || iso(row.expires) !== a.expires)
    throw new DriveError("conflict", "The grant changed. Refresh before confirming.");
  // Use the original paths. This rechecks item permissions and preserves
  // revocation events, application change feeds and request quota release.
  if (row.channel === "app") await disconnect(d, p, row.id);
  else if (row.channel === "invitation") await handleInbox(d, p, {}, { op: "inviteDecision", action: "revoke", id: row.id });
  else await unshare(d, p, row.id);
  return { ok: true };
}

async function badges(d: Drive, p: Person, ids: string[]): Promise<AdminReplies["exposure"]> {
  const live = await visiblePage(d, p, ids);
  if (!live.size) return {};
  const { results } = await d.db
    .prepare(
      `WITH RECURSIVE roots(id) AS (SELECT value FROM json_each(?3)),
 path(item,id) AS (
  SELECT id,id FROM roots UNION SELECT f.id,f.folder_id FROM roots r CROSS JOIN file f ON f.id=r.id WHERE f.org_id=?1 AND f.folder_id IS NOT NULL
  UNION SELECT x.item,h.parent_id FROM path x JOIN folder h ON h.id=x.id WHERE h.org_id=?1 AND h.parent_id IS NOT NULL
 ), ${grants("SELECT id FROM path")}
 SELECT x.item,g.channel,min(x.id<>x.item) inherited,CASE WHEN count(g.expires)=count(*) THEN max(g.expires) END expires
 FROM path x JOIN grants g ON x.id=g.target WHERE g.pending=0 AND (x.id=x.item OR g.channel<>'request')
 GROUP BY x.item,g.channel`,
    )
    .bind(p.orgId, d.now(), JSON.stringify([...live.keys()]))
    .all<{ item: string; channel: ExposureChannel; expires: number | null; inherited: number }>();
  const out: AdminReplies["exposure"] = {};
  for (const r of results) (out[r.item] ??= []).push({ channel: r.channel, inherited: !!r.inherited, expires: iso(r.expires) });
  return out;
}

function describe(event: AuditEvent, detail: Record<string, unknown>) {
  const context: string[] = [];
  if (event.action.startsWith("policy.") || event.action.startsWith("exception.")) {
    if (typeof detail.rule === "string" && /^dpr_[a-zA-Z0-9]+$/.test(detail.rule)) context.push("Rule · " + detail.rule);
    if (["download", "print", "external", "offline", "share", "apps", "copy"].includes(String(detail.action)))
      context.push("Action · " + String(detail.action));
    if (typeof detail.hours === "number") context.push(detail.hours + " hours");
  }
  // An allow list per field. Never return raw detail or caller-provided text.
  if (event.action === "files.policy")
    for (const [key, label] of Object.entries({
      links: "Public links",
      external: "Invitations",
      edit: "Guest editing",
      privateStart: "Private default",
    })) {
      if (detail[key] === 1 || detail[key] === 0) context.push(label + (detail[key] === 1 ? " on" : " off"));
    }
  if (event.action === "share.control") context.push(detail.editorsCanShare === 1 ? "Editors can share" : "Manager sharing only");
  if (["team", "person", "link", "workspace", "agent"].includes(String(detail.grantee))) context.push("Audience · " + String(detail.grantee));
  if (["editor", "viewer", "commenter", "upload", "read", "edit"].includes(String(detail.role))) context.push("Role · " + String(detail.role));
  for (const field of ["files", "parts", "bytes"]) {
    if (typeof detail[field] === "number") context.push(String(detail[field]) + " " + field);
  }
  if (typeof detail.reason === "string" && ["expired", "trashed", "departed", "blocked", "policy"].includes(detail.reason))
    context.push(detail.reason);
  const product =
    event.actor.type === "app"
      ? event.actor.id
      : typeof detail.app === "string" && /^[a-zA-Z0-9._-]{1,100}$/.test(detail.app)
        ? detail.app
        : undefined;
  return { ...event, ...(context.length ? { context } : {}), ...(product ? { product } : {}) };
}
async function audit(d: Drive, p: Person, a: Extract<AdminCommand, { op: "audit" }>): Promise<AdminReplies["audit"]> {
  if (!ownerOrAdmin(p)) throw denied();
  if (a.filter.from && a.filter.before && Date.parse(a.filter.from) >= Date.parse(a.filter.before))
    throw new DriveError("invalid", "The end must follow the start");
  const { items, cursor } = await listActivity(d, p, { filter: a.filter, cursor: a.cursor });
  if (!items.length) return { items, cursor };
  const rows = await d.db
    .prepare("SELECT id,detail FROM audit_log WHERE org_id=? AND id IN (SELECT value FROM json_each(?))")
    .bind(p.orgId, JSON.stringify(items.map((i) => i.id)))
    .all<{ id: string; detail: string }>();
  const detail = new Map(rows.results.map((r) => [r.id, JSON.parse(r.detail) as Record<string, unknown>]));
  return { items: items.map((i) => describe(i, detail.get(i.id) ?? {})), cursor };
}
export async function handleAdmin(d: Drive, p: Person, a: AdminCommand): Promise<AdminReplies[keyof AdminReplies]> {
  if (!canRead(p) || p.guest) throw denied();
  switch (a.op) {
    case "register":
      return review(d, p, a);
    case "audit":
      return audit(d, p, a);
    case "closeExposure":
      return close(d, p, a);
    case "exposure":
      return badges(d, p, a.ids);
  }
}
