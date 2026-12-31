import { positionQuery, sourceKeys, sourcePosition, type SourcePosition } from "./citation";
import type { FilesReplies } from "@admetos/contracts";
import type { AdmetosClient } from "../../client/port";
import type { DriveItem } from "../../client/types";

export interface FileLink {
  at?: SourcePosition;
  id: string;
  workspace: string;
  version?: string;
}
export const maxAttachments = 10;
export function linkPath({ id, workspace, version, at }: FileLink) {
  return (
    "/files?" +
    new URLSearchParams({ workspace, item: "urn:admetos:drive:file:" + id, ...(version ? { version } : {}) }) +
    positionQuery(version ? at : undefined)
  );
}
/** Parse an Admetos reference, never arbitrary text, external URLs, public
 * capabilities or an app's return URL. Display only after a fresh lookup. */
export function parseLink(input: string, origin: string, current: string): FileLink | null {
  if (!input || !origin || input.length > 768 || /[\s\\]/.test(input)) return null;
  let url: URL;
  try {
    url = new URL(input, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin || !["/files", "/dashboard/files", "/drive", "/dashboard/drive"].includes(url.pathname) || url.username || url.password || url.hash) return null;
  const params = url.searchParams;
  for (const k of params.keys())
    if (!["item", "version", "workspace", "space", "folder", "view", ...sourceKeys].includes(k) || params.getAll(k).length !== 1)
      return null;
  const id = /^urn:admetos:drive:file:(fil_[a-zA-Z0-9]{16,40})$/.exec(params.get("item") ?? "")?.[1];
  const workspace = params.get("workspace") ?? current,
    version = params.get("version");
  if (!id || !/^org_[a-zA-Z0-9_]{1,64}$/.test(workspace) || (version !== null && !/^ver_[A-Za-z0-9]{16,40}$/.test(version))) return null;
  const at = sourcePosition(params, version ?? undefined);
  if (sourceKeys.some((k) => params.has(k)) && !at) return null;
  return { id, workspace, ...(version ? { version } : {}), ...(at ? { at } : {}) };
}
export type Attachment = { item: DriveItem; pin: boolean };
export type DraftRef = FileLink & { raw: string; pin?: string };
export function draftRefs(text: string, picked: Attachment[], origin: string, workspace: string) {
  const files = new Map<string, DraftRef>();
  for (const [raw] of text.matchAll(/(?:https?:\/\/[^\s<>()]+|(?<!\S)\/(?:dashboard\/)?(?:files|drive)\?[^\s<>()]+)/gi)) {
    const cleaned = raw.replace(/[.,;!?]+$/, "");
    const f = parseLink(cleaned, origin, workspace);
    if (f) files.set(cleaned, { ...f, raw: cleaned });
  }
  for (const { item, pin } of picked) {
    const ref = { id: item.id, workspace, ...(pin ? { version: item.versionId } : {}) };
    const raw = new URL(linkPath(ref), origin).href;
    files.set(raw, { ...ref, raw, ...(pin ? { pin: item.versionId } : {}) });
  }
  return [...files.values()];
}
export type Review = DraftRef & { item: DriveItem; check: FilesReplies["agentAccess"] };
export type Resolution = "share" | "copy" | "existing";
export class AttachmentError extends Error {}
type Context = { client: AdmetosClient; workspace: string; person: string; agent: string; origin: string };
async function audience({ client, workspace, person, agent }: Context) {
  const [viewer, recipient] = await Promise.all([client.viewer(), client.agent(agent)]);
  if (recipient.agent.id !== agent || viewer.workspace.id !== workspace || viewer.person.id !== person)
    throw new AttachmentError("Your account or conversation changed. Reload before sending.");
}
export async function reviewAttachments(ctx: Context, refs: DraftRef[]): Promise<Review[]> {
  if (refs.length > maxAttachments) throw new AttachmentError("Choose up to ten files for one message.");
  if (refs.some((f) => f.workspace !== ctx.workspace))
    throw new AttachmentError("A link belongs to another workspace. Switch to that workspace or remove the link.");
  await audience(ctx);
  const rows: Review[] = [];
  for (const f of refs) {
    const [{ item }, check] = await Promise.all([
      ctx.client.driveFile(f.id),
      ctx.client.files({ op: "agentAccess", id: f.id, agent: ctx.agent, version: f.version }),
    ]);
    if (item.trashedAt || item.versionId !== check.versionId || (f.pin && f.pin !== check.versionId))
      throw new AttachmentError("A selection changed. Remove it and choose the version you want.");
    rows.push({ ...f, item, check });
  }
  return rows;
}

/** A reference carries no authority. Resolve against the authenticated agent
 * immediately before dispatch. Revoke only grants made by this attempt if
 * the host fails. User files, retained revisions and any copies stay intact. */
export async function sendWithFiles<T>(
  ctx: Context,
  text: string,
  rows: Review[],
  decisions: Record<string, Resolution>,
  dispatch: (text: string) => Promise<T>,
) {
  const { client, workspace, agent, origin } = ctx;
  const grants: string[] = [];
  let madeCopy = false;
  try {
    await audience(ctx);
    const updates = new Map<string, string>();
    const sent: FileLink[] = [];
    for (const row of rows) {
      let { id, version } = row;
      const requested = decisions[row.raw] ?? "existing";
      const current = await client.files({ op: "agentAccess", agent, id, version });
      if (current.versionId !== row.check.versionId)
        throw new AttachmentError("A file changed during review. Try sending again to review the latest version.");
      if (requested === "copy") {
        if (!current.canCopy || (version && version !== current.versionId))
          throw new AttachmentError("A copy is unavailable for this version.");
        id = (await client.driveCopy(id, { space: "private", folder: null }, current.versionId)).id;
        madeCopy = true;
        version = (await client.driveFile(id)).item.versionId;
        if (!version) throw new AttachmentError("The copy could not be verified.");
      }
      if (requested === "copy" || current.role === "none") {
        if (requested === "existing" || (requested === "share" && !current.canShare))
          throw new AttachmentError("Access changed. Review the sharing options before trying again.");
        const grant = await client.driveShare(id, { kind: "agent", id: agent }, "viewer", {
          expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
        });
        grants.push(grant.share.id);
      }
      if (version && (row.pin || requested === "copy")) await client.driveVersionAction(id, version, "keep");
      sent.push({ id, version, workspace });
      updates.set(
        row.raw,
        new URL(linkPath({ id, workspace, version, ...(requested !== "copy" && row.at ? { at: row.at } : {}) }), origin).href,
      );
    }
    // Keep inline punctuation and avoid replacing the prefix of a second link.
    const used = new Set<string>();
    let body = text.replace(/(?:https?:\/\/[^\s<>()]+|(?<!\S)\/(?:dashboard\/)?(?:files|drive)\?[^\s<>()]+)/gi, (s) => {
      const raw = s.replace(/[.,;!?]+$/, "");
      used.add(raw);
      return (updates.get(raw) ?? raw) + s.slice(raw.length);
    });
    for (const [from, to] of updates) if (!used.has(from)) body += (body ? "\n" : "") + to;
    await audience(ctx);
    const verified = await Promise.all(sent.map(({ id, version }) => client.files({ op: "agentAccess", agent, id, version })));
    if (verified.some((check) => check.role === "none")) throw new AttachmentError("The recipient no longer has access.");
    return await dispatch(body);
  } catch (error) {
    const removed = await Promise.allSettled(grants.map((id) => client.driveUnshare(id)));
    let why = error instanceof AttachmentError ? error.message : "The message did not send. Review your files and try again.";
    if (removed.some((r) => r.status === "rejected")) why += " Check sharing in Files. Some new grants could not be revoked.";
    if (madeCopy) why += " Any copies you made are in Only me.";
    throw new AttachmentError(why);
  }
}
