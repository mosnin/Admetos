import type { FileChanges, GrantedFile } from "@admetos/contracts";
import { grantId, grantPath, validReference } from "./references.js";
import { FilesError, type FilesTransport } from "./transport.js";

/** Store one checkpoint per installation in the product's own transaction.
 * The generation advances even if a permissions-only poll has no new events. */
export interface FileCheckpoint {
  workspace: string;
  app: string;
  cursor: string;
  generation: number;
}
export type SelectionUpdate = { grant: string; kind: "removed" } | { grant: string; kind: "current"; versionId: string; expiresAt: string };
export interface SelectionPage {
  from: FileCheckpoint;
  next: FileCheckpoint;
  more: boolean;
  updates: SelectionUpdate[];
}
export const validCursor = (value: string) =>
  typeof value === "string" && /^(0|[1-9][0-9]{0,15})$/.test(value) && Number.isSafeInteger(Number(value));
function validCheckpoint(point: FileCheckpoint) {
  return (
    /^[a-z][a-z0-9-]{1,39}$/.test(point.app) &&
    /^org_[a-zA-Z0-9_-]{1,128}$/.test(point.workspace) &&
    validCursor(point.cursor) &&
    Number.isSafeInteger(point.generation) &&
    point.generation >= 0
  );
}
export function startFileChanges(scope: Pick<FileCheckpoint, "workspace" | "app">): FileCheckpoint {
  const point = { workspace: scope.workspace, app: scope.app, cursor: "0", generation: 0 };
  if (!validCheckpoint(point)) throw new TypeError("Invalid Files change scope");
  return point;
}
/** Evaluate against the current stored checkpoint inside the same write
 * transaction as the updates. Discard an older or out-of-order delivery. */
export function canApplyFileChanges(stored: FileCheckpoint, page: SelectionPage) {
  const { from, next } = page;
  return (
    validCheckpoint(stored) &&
    validCheckpoint(next) &&
    stored.workspace === from.workspace &&
    stored.app === from.app &&
    stored.workspace === next.workspace &&
    stored.app === next.app &&
    stored.cursor === from.cursor &&
    stored.generation === from.generation &&
    next.generation === stored.generation + 1 &&
    Number(next.cursor) >= Number(stored.cursor)
  );
}

export async function refreshSelections(
  json: FilesTransport["json"],
  after: FileCheckpoint,
  recheck: readonly string[],
): Promise<SelectionPage> {
  if (!validCheckpoint(after) || !Number.isSafeInteger(after.generation + 1)) throw new TypeError("Invalid Files checkpoint");
  if (!Array.isArray(recheck) || recheck.length > 16 || recheck.some((g) => typeof g !== "string" || !grantId.test(g)))
    throw new TypeError("Recheck up to 16 app selections");
  const from: FileCheckpoint = { workspace: after.workspace, app: after.app, cursor: after.cursor, generation: after.generation };
  const grants = new Set<string>(recheck);
  const feed = await json<FileChanges>("selections?cursor=" + from.cursor);
  if (feed.workspace !== from.workspace || feed.app !== from.app) throw new FilesError(409, "scope_changed");
  if (
    !validCursor(feed.cursor) ||
    Number(feed.cursor) < Number(from.cursor) ||
    typeof feed.more !== "boolean" ||
    (feed.more && feed.cursor === from.cursor) ||
    !Array.isArray(feed.changes) ||
    feed.changes.length > 100
  )
    throw new FilesError(502, "invalid_change_page");
  let last = Number(from.cursor);
  for (const event of feed.changes) {
    if (
      !validCursor(event.id) ||
      Number(event.id) <= last ||
      Number(event.id) > Number(feed.cursor) ||
      !grantId.test(event.grant) ||
      !["selected", "changed", "removed"].includes(event.kind)
    )
      throw new FilesError(502, "invalid_change_event");
    last = Number(event.id);
    grants.add(event.grant);
  }
  const updates: SelectionUpdate[] = [];
  // Resolve again even for a removal. A trashed file might already
  // have been restored by the time this page reaches the product.
  for (const grant of grants) {
    try {
      const record = await json<GrantedFile>(grantPath(grant));
      if (
        record.app !== from.app ||
        !validReference(record.file) ||
        record.file.workspace !== from.workspace ||
        record.grant?.id !== grant ||
        record.file.grant?.id !== grant ||
        !Number.isFinite(Date.parse(record.grant.expiresAt))
      )
        throw new FilesError(502, "invalid_selection");
      updates.push({ grant, kind: "current", versionId: record.file.versionId, expiresAt: record.grant.expiresAt });
    } catch (e) {
      if (!(e instanceof FilesError && e.status === 404 && e.code === "not_found")) throw e;
      updates.push({ grant, kind: "removed" });
    }
  }
  return { from, next: { ...from, cursor: feed.cursor, generation: from.generation + 1 }, more: feed.more, updates };
}
