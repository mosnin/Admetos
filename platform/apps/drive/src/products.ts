/** An installed product may *ask*. Only the authenticated Files window
 * sees destinations, membership and current grants. Requests are signed
 * over that review and bound to the installation that opened the window. */
import {
  DRIVE_EVENT_TYPES,
  DRIVE_WRITE_SCOPE,
  FileCreationApproval,
  FileProductActions,
  type FileProductSource,
  type FilesContext,
  type ProductCommand,
  type ProductReplies,
  type DriveSpace,
} from "@admetos/contracts";
import { enforce, forRecipient } from "./access/delivery.js";
import { placeFor } from "./access/destinations.js";
import { requireShare } from "./access/policy.js";
import { accessReport } from "./access/review.js";
import { EDITOR } from "./access/roles.js";
import { visibleItem, visiblePage } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt, eventStmt } from "./core/journal.js";
import { materialPlan, productOrigin, publishOrigin, templates } from "./origins.js";
import { fileState } from "./access-state.js";
import { reviewedWhen, reviewMove, type MoveSeal } from "./move-review.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId } from "./util.js";

const unavailable = () => new DriveError("not_found", "This action is unavailable");
const stale = () => new DriveError("conflict", "Review the current destination and access");
const denied = () => new DriveError("forbidden", "Open Files in the original Admetos account");
const seal = (d: Drive, context: string, data: unknown) =>
  hmacSha256Hex(d.urlSecret, "files.product." + context + ".v1\n" + canonicalJson(data));
type Input<T extends ProductCommand["op"]> = Extract<ProductCommand, { op: T }>;
type Place = { kind: DriveSpace["kind"]; ref: string; folderId: string | null };
async function product(d: Drive, p: Person, source: FileProductSource, expected?: string) {
  const { app, origin, actor, intent } = source;
  if (p.guest || !canWrite(p) || !canRead(p) || actor.person !== p.userId || actor.workspace !== p.orgId) throw denied();
  if (!d.fileInstallation) throw new DriveError("unavailable", "Installation directory unavailable");
  const current = await d.fileInstallation(p.orgId, app, origin).catch(() => {
    throw new DriveError("unavailable", "Installation directory unavailable");
  });
  const parsed = FileProductActions.safeParse(current?.actions);
  if (!current?.name || !current.epoch || !parsed.success) throw unavailable();
  const creator = intent.kind === "create" ? parsed.data.create?.find((c) => c.id === intent.action) : undefined;
  if (intent.kind === "share" ? !parsed.data.share : !creator) throw unavailable();
  const installation = await seal(d, "installation", { source, epoch: current.epoch, name: current.name, actions: parsed.data });
  if (expected && !constantTimeEqual(installation, expected)) throw stale();
  return {
    info: { app, name: current.name, origin, installation, ...(creator ? { creator } : {}) },
    creator,
    epoch: current.epoch,
    actions: parsed.data,
    provider: current.name,
  };
}
function guarded(d: Drive, condition: string, args: unknown[]) {
  return d.db.prepare(`INSERT INTO files_product_guard(valid) SELECT (${condition})`).bind(...args);
}
function folderGuard(d: Drive, value: MoveSeal | undefined) {
  if (!value) return [];
  const guard = reviewedWhen(value, d.now());
  return [guarded(d, guard.when, guard.args)];
}
async function destination(d: Drive, p: Person, a: Omit<FileCreationApproval, "expires" | "proof">, prior?: FileCreationApproval) {
  const { source, installation, destination: input } = a;
  const verified = await product(d, p, source, installation);
  const { creator } = verified;
  if (
    !creator ||
    creator.type !== input.mediaType ||
    input.bytes > creator.maxBytes ||
    !creator.extensions.some((t) => input.name.toLowerCase().endsWith(t) && input.name.length > t.length)
  )
    throw new DriveError("invalid", "Check the file type and size for this action");
  const plan = await materialPlan(d, p, source, { ...verified, creator }, a.material);
  const space: DriveSpace =
    input.space === "private"
      ? { kind: "private", userId: p.userId }
      : input.space === "workspace"
        ? { kind: "workspace" }
        : { kind: "team", teamId: input.space.slice(5) };
  const target = await placeFor(d, p, space, input.folder);
  if (target.kind === "app" || (target.kind === "private" && target.ref !== p.userId)) throw denied();
  const folder = input.folder ? (await visibleItem(d, p, input.folder))?.folder : undefined;
  const path = input.folder ? await reviewMove(d, null, input.folder, d.now()) : undefined;
  if (input.folder) {
    if (!path || !folder) throw unavailable();
    const visible = await visiblePage(d, p, path.ancestors);
    if (path.ancestors.some((id) => !visible.get(id)?.folder)) throw unavailable();
  }
  // An unlabelled global policy can also apply at a space root.
  await enforce(d, forRecipient(p), p.orgId, input.folder ?? "root:" + target.kind + ":" + target.ref, ["apps"]);
  const audience =
    target.kind === "private"
      ? "Only you"
      : p.personal
        ? "You and agents in this account"
        : target.kind === "team"
          ? "Team members and workspace managers"
          : "All workspace members and agents";
  const place =
    path?.to ?? (target.kind === "private" ? "Only me" : p.personal ? "My files" : target.kind === "workspace" ? "Workspace" : "Team files");
  const expires = prior?.expires ?? d.now() + 30 * 60000;
  const proof = await seal(d, "create", {
    source,
    installation,
    destination: input,
    ...(a.material ? { material: a.material, origin: plan.origin } : {}),
    expires,
    target,
    path: path?.seal.value ?? null,
    audience,
  });
  if (prior && (expires <= d.now() || !constantTimeEqual(proof, prior.proof))) throw stale();
  const result: ProductReplies["productDestination"] = {
    place,
    audience,
    access: path?.add ?? [],
    ...(a.material ? { origin: plan.origin } : {}),
    approval: { source, installation, destination: input, ...(a.material ? { material: a.material } : {}), expires, proof },
  };
  return { result, target, plan, path: path?.seal };
}

export async function beginProduct(
  d: Drive,
  p: Person,
  approval: FileCreationApproval,
  place: Place,
  name: string,
  bytes: number,
  type?: string,
) {
  const valid = FileCreationApproval.safeParse(approval);
  if (!valid.success) throw stale();
  const { target } = await destination(d, p, valid.data, valid.data);
  const item = valid.data.destination;
  if (
    target.kind !== place.kind ||
    target.ref !== place.ref ||
    target.folderId !== place.folderId ||
    bytes !== item.bytes ||
    name !== item.name ||
    type !== item.mediaType
  )
    throw stale();
  return { review: JSON.stringify({ approval: valid.data, personal: p.personal }), request: valid.data.source.request };
}

export async function publishProduct(
  d: Drive,
  u: { product_review: string; by_id: string; by_role: Person["role"] | null; org_id: string; file_id: string; version_id: string },
  sha256: string,
  mediaType: string,
) {
  const saved = JSON.parse(u.product_review) as { approval: unknown; personal: boolean };
  const a = FileCreationApproval.parse(saved.approval);
  if (a.destination.sha256 !== sha256 || a.destination.mediaType !== mediaType) throw stale();
  const p: Person = {
    kind: "person",
    orgId: u.org_id,
    userId: u.by_id,
    personal: saved.personal,
    scopes: [DRIVE_WRITE_SCOPE],
    role: u.by_role ?? "member",
  };
  const { path, plan } = await destination(d, p, a, a);
  return [...folderGuard(d, path), ...publishOrigin(d, p, plan, a.source, a.material, u.file_id, u.version_id)];
}

async function receipt(d: Drive, p: Person, a: Input<"productCreated">): Promise<ProductReplies["productCreated"]> {
  const { target } = await destination(d, p, a.approval, a.approval);
  const current = (await visibleItem(d, p, a.id))?.file;
  const item = a.approval.destination;
  if (
    !current ||
    current.version !== 1 ||
    current.createdBy.type !== "user" ||
    current.createdBy.id !== p.userId ||
    current.folderId !== target.folderId ||
    current.bytes !== item.bytes ||
    current.sha256 !== item.sha256 ||
    current.name !== item.name ||
    current.mediaType !== item.mediaType
  )
    throw stale();
  const ok = await d.db
    .prepare(
      `SELECT 1 FROM upload u JOIN file f ON f.id=u.file_id AND f.version_id=u.version_id
 WHERE u.file_id=? AND u.version_id=? AND u.org_id=? AND u.by_id=? AND u.status='completed' AND u.product_request=?
 AND json_extract(u.product_review,'$.approval.proof')=? AND f.space_kind=? AND f.space_ref=? AND f.folder_id IS ? AND f.trashed_at IS NULL AND f.scan='clean'
 AND NOT EXISTS(SELECT 1 FROM share s WHERE s.target_id=f.id AND (s.expires_at IS NULL OR s.expires_at>?))
 AND NOT EXISTS(SELECT 1 FROM file_invitation i WHERE i.target_id=f.id AND i.state IN('pending','accepted') AND i.expires_at>?)`,
    )
    .bind(
      a.id,
      current.versionId,
      p.orgId,
      p.userId,
      a.approval.source.request,
      a.approval.proof,
      target.kind,
      target.ref,
      target.folderId,
      d.now(),
      d.now(),
    )
    .first();
  if (!ok) throw stale();
  await enforce(d, forRecipient(p), p.orgId, current.id, ["apps"]);
  const { id, versionId, name, urn, bytes, mediaType } = current;
  return { workspace: p.orgId, id, versionId, name, urn, bytes, mediaType, tracking: "latest" };
}

const rank = { none: 0, viewer: 1, commenter: 2, editor: 3 };
async function sharing(d: Drive, p: Person, a: Input<"productShare">, context: FilesContext): Promise<ProductReplies["productShare"]> {
  if (a.source.intent.kind !== "share") throw denied();
  await product(d, p, a.source, a.installation);
  const members = new Map(context.members?.map((m) => [m.userId, m]));
  if (a.recipients.some((r) => !members.has(r.userId) || r.userId === p.userId)) throw unavailable();
  const ids = JSON.stringify([p.userId, ...a.recipients.map((r) => r.userId)]);
  const stateArgs = [d.now(), ids, a.id, p.orgId];
  const state = (
    await d.db
      .prepare(fileState)
      .bind(...stateArgs)
      .first<{ state: string }>()
  )?.state;
  if (!state || state.length > 48000) throw unavailable();
  const grants = JSON.parse(state)[8];
  if ((typeof grants === "string" ? JSON.parse(grants) : grants).length > 512) throw unavailable();
  const levels = new Map<string, number>();
  const f = (await visiblePage(d, p, [a.id], false, levels)).get(a.id)?.file;
  const level = levels.get(a.id) ?? 0;
  if (!f || level < EDITOR || f.space.kind === "app") throw unavailable();
  await requireShare(d, p, a.id, level, "person");
  await enforce(d, p, p.orgId, a.id, ["share"]);
  await enforce(d, forRecipient(p), p.orgId, a.id, ["apps"]);
  const path = f.folderId ? await reviewMove(d, null, f.folderId, d.now()) : undefined;
  if (f.folderId && !path) throw unavailable();
  const recipients: ProductReplies["productShare"]["recipients"] = [];
  const statements: D1PreparedStatement[] = [];
  const details = [];
  for (const r of a.recipients) {
    const member = members.get(r.userId)!;
    const access = await accessReport(d, p, a.id, member);
    const direct = access.sources.filter((s) => s.via === "direct" && s.grant).sort((x, y) => rank[y.role] - rank[x.role]);
    const previous = direct[0],
      change = rank[access.role] < rank[r.role];
    // A team role can be a ceiling. Adding a hidden grant would unexpectedly
    // take effect after the role changes.
    if (change && access.libraryRole && access.sources.some((s) => s.via === "team")) throw denied();
    recipients.push({ ...r, current: access.role, change, ...(previous?.expiresAt ? { expiresAt: previous.expiresAt } : {}) });
    details.push({ member, access });
    if (!change) continue;
    const shareId = previous?.grant ?? newId("shr");
    if (previous) {
      statements.push(
        d.db
          .prepare("UPDATE share SET role=? WHERE id=? AND target_id=? AND grantee_kind='person' AND grantee_id=? AND role=?")
          .bind(r.role, shareId, f.id, r.userId, previous.role),
      );
    } else {
      statements.push(
        d.db
          .prepare(
            `INSERT INTO share(id,org_id,target_kind,target_id,grantee_kind,grantee_id,role,created_by_type,created_by,created_at)
    VALUES(?,?,'file',?,'person',?,?,'user',?,?)`,
          )
          .bind(shareId, p.orgId, f.id, r.userId, r.role, p.userId, d.now()),
      );
    }
    statements.push(
      guarded(d, "changes()=1", []),
      auditStmt(d, p.orgId, actorOf(p), previous ? "share.updated" : "file.shared", f.id, {
        app: a.source.app,
        share: shareId,
        grantee: "person",
        role: r.role,
      }),
      eventStmt(d, p.orgId, DRIVE_EVENT_TYPES.fileShared, f.urn, {
        org: p.orgId,
        fileId: f.id,
        space: f.space.kind,
        by: { type: "user", id: p.userId },
        shareId,
        grantee: "person",
        role: r.role,
      }),
    );
  }
  const expires = a.confirm?.expires ?? d.now() + 10 * 60000;
  const proof = await seal(d, "share", {
    source: a.source,
    installation: a.installation,
    id: a.id,
    expires,
    state,
    path: path?.seal.value ?? null,
    recipients,
    details,
  });
  const result = { name: f.name, version: f.version, recipients, confirm: { proof, expires } };
  if (!a.confirm) return { ...result, status: "review" };
  if (expires <= d.now() || !constantTimeEqual(a.confirm.proof, proof)) throw stale();
  if (!statements.length) return { ...result, status: "unchanged" };
  try {
    await d.db.batch([guarded(d, "(" + fileState + ")=?", [d.now(), ids, a.id, p.orgId, state]), ...folderGuard(d, path?.seal), ...statements]);
  } catch (e) {
    if (String(e).includes("files_product_changed")) throw stale();
    throw e;
  }
  return { ...result, status: "granted" };
}
export async function handleProducts(
  d: Drive,
  p: Person,
  a: ProductCommand,
  context: FilesContext,
): Promise<ProductReplies[keyof ProductReplies]> {
  switch (a.op) {
    case "templateCatalog":
    case "startTemplate":
      return templates(d, p, a);
    case "productOrigin":
      return productOrigin(d, p, a);
    case "productPreset": {
      const verified = await product(d, p, a.source, a.installation);
      const { creator } = verified;
      if (!creator) throw unavailable();
      const { origin, suggested } = await materialPlan(d, p, a.source, { ...verified, creator }, a.material);
      return { origin, ...(suggested ? { suggested } : {}) };
    }
    case "productInfo":
      return (await product(d, p, a.source)).info;
    case "productDestination":
      return (await destination(d, p, a)).result;
    case "productCreated":
      return receipt(d, p, a);
    case "productShare":
      return sharing(d, p, a, context);
  }
}
