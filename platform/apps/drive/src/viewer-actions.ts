import { FileViewerTool, opensMediaType, viewerMediaType, type ViewerToolCommand, type ViewerToolReplies } from "@admetos/contracts";
import { enforce, forRecipient } from "./access/delivery.js";
import { sharingControls } from "./access/review.js";
import { existingTool, toolStamp } from "./access/selections.js";
import { connect } from "./connections.js";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, canWrite, type Person } from "./core/identity.js";
import { getFile } from "./items/metadata.js";
import { copyState } from "./access-state.js";
import { sendAppCopy } from "./app-receipts.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex } from "./util.js";
const unavailable = () => new DriveError("not_found", "Tool unavailable for this file");
const changed = () => new DriveError("conflict", "Review the app and the file again");

/** Render the verb, purpose and permission in the Files viewer. The action
 * runs at the product's registered page. No HTML or script is injected. */
export async function handleViewerTool(d: Drive, p: Person, a: ViewerToolCommand): Promise<ViewerToolReplies[keyof ViewerToolReplies]> {
  if (!d.fileInstallation || !canRead(p) || !canWrite(p) || p.guest || p.orgId !== a.actor.workspace || p.userId !== a.actor.person)
    throw unavailable();
  const [recipient, detail, controls] = await Promise.all([
    d.fileInstallation(p.orgId, a.app, a.origin).catch(() => null),
    getFile(d, p, a.file),
    sharingControls(d, p, a.file),
  ]);
  const parsed = FileViewerTool.safeParse(recipient?.actions?.run?.find((t) => t.id === a.action));
  if (!parsed.success || !recipient?.name || !recipient.epoch) throw unavailable();
  const action = parsed.data,
    file = detail.file;
  if (
    (action.managersOnly && p.role === "member") ||
    file.orgId !== p.orgId ||
    file.space.kind === "app" ||
    file.trashedAt ||
    file.scan !== "clean" ||
    controls.limited ||
    new URL(action.url).origin !== a.origin ||
    !opensMediaType(action.types, viewerMediaType(file.name, file.mediaType))
  )
    throw unavailable();
  const copy = action.access === "copy";
  if ((a.op === "sendFileCopy" && !copy) || (a.op === "approveFileAction" && copy)) throw unavailable();
  const snapshot = copy ? await copyState(d, p, file) : undefined;
  await enforce(d, forRecipient(p), p.orgId, file.id, copy ? ["copy", "apps", "download", "share"] : ["apps", "download", "share"]);
  if (
    !controls.canShare ||
    (file.space.kind === "team" && p.role === "member") ||
    (!controls.manager && !(file.space.kind === "workspace" && file.createdBy.type === "user" && file.createdBy.id === p.userId))
  )
    throw new DriveError("forbidden", "Ask the file owner or manager to connect this tool");
  if (a.version !== file.versionId) throw changed();
  const stamp = await toolStamp(action);
  const existing =
    action.access === "copy"
      ? undefined
      : await existingTool(d, p, {
          file: file.id,
          app: a.app,
          origin: a.origin,
          installation: recipient.epoch,
          viewerAction: action.id,
          action: action.access,
          stamp,
          version: action.access === "read" ? a.version : null,
        });
  const expires = a.op === "reviewFileAction" ? d.now() + 10 * 60000 : a.expires;
  const proof = await hmacSha256Hex(
    d.urlSecret,
    "files.viewer.v1\n" +
      canonicalJson({
        file: a.file,
        version: a.version,
        name: file.name,
        app: a.app,
        actor: a.actor,
        expires,
        origin: a.origin,
        action,
        provider: recipient.name,
        epoch: recipient.epoch,
        session: p.filesSession ?? null,
        ...(snapshot ? { state: snapshot.state, path: snapshot.seal?.value ?? null } : { existing: existing ?? null }),
      }),
  );
  if (a.op === "reviewFileAction")
    return {
      app: a.app,
      provider: recipient.name,
      name: file.name,
      version: file.version,
      bytes: file.bytes,
      action,
      proof,
      expires,
      ...(existing ? { existing } : {}),
    };
  if (expires <= d.now() || !constantTimeEqual(a.proof, proof)) throw changed();
  if (a.op === "sendFileCopy" && snapshot) return sendAppCopy(d, p, a, action, recipient.epoch, snapshot);
  if (a.op !== "approveFileAction" || action.access === "copy") throw unavailable();
  if (existing) {
    const url = new URL(action.url);
    url.hash = new URLSearchParams({ admetosFile: existing.id }).toString();
    return { url: url.href, grant: existing.id, expiresAt: existing.expiresAt, reused: true };
  }
  const granted = await connect(
    d,
    p,
    { app: { id: a.app, origin: a.origin } },
    {
      op: "connect",
      id: file.id,
      version: a.version,
      action: action.access,
      tracking: action.access === "edit" ? "latest" : "keep",
      days: a.days,
    },
    { epoch: recipient.epoch, id: action.id, stamp, name: file.name },
  );
  // This opaque identifier alone cannot read anything. The installed app
  // must still present its own drive:app token with the matching workspace.
  const url = new URL(action.url);
  url.hash = new URLSearchParams({ admetosFile: granted.grant.id }).toString();
  return { url: url.href, grant: granted.grant.id, expiresAt: granted.grant.expiresAt };
}
