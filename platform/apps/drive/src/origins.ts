/** Installed templates and editor handoffs return through the normal reviewed
 * creation flow. No file content, workspace, path, person or grant accompanies
 * the ticket. A form's provider must authorize the response page separately. */
import {
  FileProductActions,
  FileTemplateOption,
  type FileProductInput,
  type FileCreator,
  type FileProductSource,
  type FileOrigin,
  type ProductCommand,
  type ProductReplies,
} from "@admetos/contracts";
import { enforce, forRecipient } from "./access/delivery.js";
import { placeFor } from "./access/destinations.js";
import { resolveSelection } from "./access/selections.js";
import { visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { reviewMove, reviewedWhen } from "./move-review.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId, sha256Hex } from "./util.js";
import { fileState } from "./access-state.js";

const missing = () => new DriveError("not_found", "This template, connection or original is no longer available");
const invalid = () => new DriveError("conflict", "The template or app connection changed. Start again in Files.");
const guard = (d: Drive, condition: string, ...args: unknown[]) =>
  d.db.prepare("INSERT INTO files_product_guard(valid) SELECT (" + condition + ")").bind(...args);
const stampOf = (epoch: string, creator: FileCreator, app: string, origin: string) => sha256Hex(canonicalJson({ epoch, creator, app, origin }));
const proof = (d: Drive, p: Person, t: FileTemplateOption) =>
  hmacSha256Hex(d.urlSecret, "files.template.v1\n" + canonicalJson({ org: p.orgId, person: p.userId, t }));
type Cmd<T extends ProductCommand["op"]> = Extract<ProductCommand, { op: T }>;
export async function templates(
  d: Drive,
  p: Person,
  a: Cmd<"templateCatalog"> | Cmd<"startTemplate">,
): Promise<ProductReplies["templateCatalog"] | ProductReplies["startTemplate"]> {
  if (p.guest || !canRead(p) || !canWrite(p)) throw missing();
  if (a.op === "templateCatalog") {
    if (!d.fileTemplates) return [];
    const entries = await d.fileTemplates(p.orgId).catch(() => {
      throw new DriveError("unavailable", "The template directory is unavailable");
    });
    const out: ProductReplies["templateCatalog"] = [];
    for (const raw of entries.slice(0, 80)) {
      const t = FileTemplateOption.safeParse(raw);
      if (t.success) out.push({ template: t.data, proof: await proof(d, p, t.data) });
    }
    return out;
  }
  const { actor, template: t } = a;
  if (actor.workspace !== p.orgId || actor.person !== p.userId || !constantTimeEqual(a.proof, await proof(d, p, t))) throw missing();
  const origin = new URL(t.start.url).origin;
  const bound = await d.fileInstallation?.(p.orgId, t.app, origin);
  const creator = bound?.actions?.create?.find((c) => c.id === t.action);
  if (
    !creator?.start ||
    !bound?.epoch ||
    bound.name !== t.name ||
    creator.label !== t.label ||
    canonicalJson(creator.start) !== canonicalJson(t.start)
  )
    throw invalid();
  const target = await placeFor(
    d,
    p,
    a.space === "private"
      ? { kind: "private", userId: p.userId }
      : a.space === "workspace"
        ? { kind: "workspace" }
        : { kind: "team", teamId: a.space.slice(5) },
    a.folder,
  );
  if (target.kind === "app" || (target.kind === "private" && target.ref !== p.userId)) throw missing();
  await enforce(d, forRecipient(p), p.orgId, a.folder ?? "root:" + target.kind + ":" + target.ref, ["apps"]);
  const space = target.kind === "team" ? "team:" + target.ref : target.kind;
  const ticket = newId("tpl"),
    expires = d.now() + 7200000;
  const stamp = await stampOf(bound.epoch, creator, t.app, origin);
  const inserted = await d.db
    .prepare(
      `INSERT INTO files_template_start(id,org_id,author,stamp,space,folder_id,expires_at)
 SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM files_template_start WHERE org_id=? AND author=? AND used_by IS NULL AND expires_at>?)<32
 AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=? AND user_id=?) AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=? AND deleting=1)`,
    )
    .bind(ticket, p.orgId, p.userId, stamp, space, a.folder, expires, p.orgId, p.userId, d.now(), p.orgId, p.userId, p.orgId)
    .run();
  if (!inserted.meta.changes) throw new DriveError("conflict", "Too many unfinished templates. Save an open template or try again later.");
  return { url: t.start.url, ticket, expires };
}

type Approval = { creator: FileCreator; epoch: string; actions: FileProductActions; provider: string };
type OriginPlan = { stamp: string; origin: FileOrigin; guards: D1PreparedStatement[]; suggested?: { space: string; folder: string | null } };
function responseUrl(creator: FileCreator, id: string) {
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(id) || creator.start?.kind !== "form") throw missing();
  return creator.start.responses.replace(/\/+$/, "") + "/" + id;
}
export async function materialPlan(
  d: Drive,
  p: Person,
  source: FileProductSource,
  approval: Approval,
  material?: FileProductInput,
): Promise<OriginPlan> {
  const { creator, epoch, provider, actions } = approval;
  const stamp = await stampOf(epoch, creator, source.app, source.origin);
  const base = { app: source.app, provider, label: creator.label };
  if (!material) {
    if (creator.start) throw missing();
    return { origin: { ...base, kind: "created" }, stamp, guards: [] };
  }
  if (material.kind === "template") {
    if (!creator.start || new URL(creator.start.url).origin !== source.origin) throw missing();
    const t = await d.db
      .prepare(
        `SELECT space,folder_id FROM files_template_start
 WHERE id=? AND org_id=? AND author=? AND stamp=? AND expires_at>? AND (used_by IS NULL OR used_by=?)`,
      )
      .bind(material.ticket, p.orgId, p.userId, stamp, d.now(), source.request)
      .first<{ space: string; folder_id: string | null }>();
    if (!t || (creator.start.kind === "form") !== !!material.responseId) throw missing();
    const responses = material.responseId ? responseUrl(creator, material.responseId) : undefined;
    return {
      stamp,
      suggested: { space: t.space, folder: t.folder_id },
      origin: { ...base, kind: creator.start.kind, ...(responses ? { responses } : {}) },
      guards: [
        d.db
          .prepare("UPDATE files_template_start SET used_by=? WHERE id=? AND stamp=? AND used_by IS NULL AND expires_at>?")
          .bind(source.request, material.ticket, stamp, d.now()),
        guard(d, "changes()=1"),
      ],
    };
  }
  if (creator.start) throw missing();
  const row = await resolveSelection(d, { kind: "app", appId: source.app, orgId: p.orgId, personal: p.personal }, material.grant);
  const tool = actions.run?.find((t) => t.id === row.viewer_action);
  if (
    !tool ||
    tool.creates !== creator.id ||
    row.action !== "read" ||
    row.owner !== p.userId ||
    row.origin !== source.origin ||
    row.installation !== epoch ||
    row.version_id !== material.version
  )
    throw missing();
  const args = [JSON.stringify([p.userId]), row.file_id, p.orgId];
  const state = (
    await d.db
      .prepare(fileState)
      .bind(d.now(), ...args)
      .first<{ state: string }>()
  )?.state;
  if (!state || state.length > 48000) throw missing();
  const original = await visibleOriginal(d, p, row.file_id, material.version);
  if (!original) throw missing();
  await enforce(d, forRecipient(p), p.orgId, original.id, ["copy", "apps", "share", "download"]);
  const file = (await visiblePage(d, p, [original.id])).get(original.id)?.file;
  if (!file || file.space.kind === "app") throw missing();
  const path = file.folderId ? await reviewMove(d, null, file.folderId, d.now()) : undefined;
  if (file.folderId && !path) throw missing();
  const folder = path ? reviewedWhen(path.seal, d.now()) : undefined;
  const guards = [
    guard(
      d,
      `EXISTS (SELECT 1 FROM files_app_grant g JOIN file_version v ON v.id=g.version_id AND v.file_id=g.file_id
  WHERE g.id=? AND g.owner=? AND g.revoked_at IS NULL AND g.version_id=? AND g.expires_at>? AND v.scan='clean')
  AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=?) AND (${fileState})=?`,
      material.grant,
      p.userId,
      material.version,
      d.now(),
      original.id,
      d.now(),
      ...args,
      state,
    ),
    ...(folder ? [guard(d, folder.when, ...folder.args)] : []),
  ];
  // Preselect an existing project only when its entire path is visible and writable.
  let suggested: OriginPlan["suggested"];
  if (file.folderId && path) {
    const locations = await visiblePage(d, p, path.ancestors);
    if (
      locations.get(file.folderId)?.writable &&
      path.ancestors.every((id) => locations.get(id)?.folder) &&
      (file.space.kind !== "private" || file.space.userId === p.userId)
    ) {
      suggested = { folder: file.folderId, space: file.space.kind === "team" ? "team:" + file.space.teamId : file.space.kind };
    }
  }
  return { stamp, origin: { ...base, kind: "derivative", original }, guards, ...(suggested ? { suggested } : {}) };
}

async function visibleOriginal(d: Drive, p: Person, id: string, versionId: string) {
  const original = (await visiblePage(d, p, [id])).get(id)?.file;
  if (!original || original.space.kind === "app") return;
  const match = await d.db
    .prepare("SELECT version FROM file_version WHERE id=? AND file_id=? AND org_id=? AND scan='clean'")
    .bind(versionId, id, p.orgId)
    .first<{ version: number }>();
  return match ? { id, versionId, name: original.name, version: match.version } : undefined;
}
export function publishOrigin(
  d: Drive,
  p: Person,
  plan: OriginPlan,
  source: FileProductSource,
  material: FileProductInput | undefined,
  id: string,
  version: string,
) {
  if (source.intent.kind !== "create") throw missing();
  const { origin: r, stamp } = plan;
  return [
    ...plan.guards,
    d.db
      .prepare(
        `INSERT INTO files_product_result(file_id,version_id,org_id,author,app,provider,origin,creator,label,kind,stamp,source_file,source_version,response_id)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .bind(
        id,
        version,
        p.orgId,
        p.userId,
        source.app,
        r.provider,
        source.origin,
        source.intent.action,
        r.label,
        r.kind,
        stamp,
        r.original?.id ?? null,
        r.original?.versionId ?? null,
        material?.kind === "template" ? (material.responseId ?? null) : null,
      ),
    auditStmt(d, p.orgId, actorOf(p), "product.created", id, { version, app: r.app, action: source.intent.action, kind: r.kind }),
  ];
}

export async function productOrigin(d: Drive, p: Person, a: Cmd<"productOrigin">): Promise<FileOrigin | null> {
  if (p.guest || !canRead(p)) throw missing();
  const file = (await visiblePage(d, p, [a.id])).get(a.id)?.file;
  if (!file || file.space.kind === "app") throw missing();
  const r = await d.db
    .prepare("SELECT * FROM files_product_result WHERE file_id=? AND version_id=? AND org_id=?")
    .bind(a.id, a.version, p.orgId)
    .first<{
      app: string;
      provider: string;
      label: string;
      kind: FileOrigin["kind"];
      author: string;
      creator: string;
      origin: string;
      stamp: string;
      source_file: string | null;
      source_version: string | null;
      response_id: string | null;
    }>();
  if (!r) return null;
  const result: FileOrigin = { kind: r.kind, provider: r.provider, label: r.label, app: r.app };
  if (r.source_file && r.source_version) {
    const original = await visibleOriginal(d, p, r.source_file, r.source_version);
    if (original) result.original = original;
  }
  if (r.response_id && r.author === p.userId && r.kind === "form") {
    const bound = await d.fileInstallation?.(p.orgId, r.app, r.origin).catch(() => null);
    const valid = FileProductActions.safeParse(bound?.actions);
    const creator = valid.success ? valid.data.create?.find((c) => c.id === r.creator) : undefined;
    if (bound?.epoch && creator?.start?.kind === "form" && (await stampOf(bound.epoch, creator, r.app, r.origin)) === r.stamp) {
      await enforce(d, forRecipient(p), p.orgId, a.id, ["apps"]);
      result.responses = responseUrl(creator, r.response_id);
    }
  }
  return result;
}
