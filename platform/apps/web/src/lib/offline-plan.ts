import type { DeliveryFlags } from "@admetos/contracts";
import { ClientError, type AdmetosClient, type FilesActor } from "../client/port";
import type { DriveItem } from "../client/types";
import { offlineLimits, offlineBytes, type OfflineState } from "./offline-files";
import { displayBytes } from "./file-format";

// Folder review reads names, versions and delivery restrictions. A review
// never downloads content, follows shortcuts or turns into a sync job.
export const offlineReviewLimit = { entries: 1000, pages: 50 };
export type OfflineCandidate = { item: DriveItem; path: string; reason?: string };
export type OfflinePlan = { entries: OfflineCandidate[]; folders: number; skipped: number; partial: boolean };
type Folder = { item: DriveItem; path: string };
export type OfflineProgress = { files: number; folders: number };

function blocked(flags?: DeliveryFlags) {
  return flags?.denied.some((d) => d === "offline" || d === "download" || d === "copy");
}
function reason(item: DriveItem, flags?: DeliveryFlags) {
  if (item.limited || blocked(flags)) return "Offline access restricted";
  if (item.trashedAt || item.app !== "drive" || item.kind === "folder" || !item.versionId || item.sizeBytes == null || item.sizeBytes < 0)
    return "Unavailable offline";
  if (item.sizeBytes > offlineLimits.single) return "Above " + displayBytes(offlineLimits.single);
}

async function checkActor(client: AdmetosClient, actor: FilesActor) {
  const viewer = await client.viewer();
  if (viewer.person.id !== actor.person || viewer.workspace.id !== actor.workspace) throw new ClientError("unauthenticated");
}

export async function reviewOffline(
  client: AdmetosClient,
  actor: FilesActor,
  selection: DriveItem[],
  signal: AbortSignal,
  update: (progress: OfflineProgress) => void,
): Promise<OfflinePlan> {
  const plan: OfflinePlan = { entries: [], folders: 0, skipped: 0, partial: false };
  const folders: Folder[] = [];
  const seen = new Set<string>();
  const emit = () => update({ files: plan.entries.length, folders: plan.folders });

  async function collect(items: DriveItem[], path: string) {
    // A visible folder can also be selected by itself. Deduplicate by
    // object ID, never by name. Prefer the user's explicit selections.
    const next: DriveItem[] = [];
    for (const item of items) {
      if (seen.has(item.id)) continue;
      if (seen.size >= offlineReviewLimit.entries) {
        plan.partial = true;
        break;
      }
      seen.add(item.id);
      next.push(item);
    }
    for (let i = 0; i < next.length; i += 100) {
      signal.throwIfAborted();
      const group = next.slice(i, i + 100);
      const flags = await client.files({ op: "deliveryFlags", ids: group.map((f) => f.id) }, signal);
      signal.throwIfAborted();
      for (const item of group) {
        if (item.kind === "folder") {
          if (item.app !== "drive" || item.limited || item.trashedAt || blocked(flags[item.id])) plan.skipped++;
          else folders.push({ item, path: path ? path + " / " + item.name : item.name });
        } else {
          plan.entries.push({ item, path, reason: reason(item, flags[item.id]) });
        }
      }
      emit();
    }
  }
  signal.throwIfAborted();
  await checkActor(client, actor);
  await collect(selection, "");
  let pages = 0;
  for (const { item, path } of folders) {
    if (plan.partial) break;
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      signal.throwIfAborted();
      if (pages++ >= offlineReviewLimit.pages || seen.size >= offlineReviewLimit.entries) {
        plan.partial = true;
        break;
      }
      try {
        const page = await client.drive({ space: item.space, folder: item.id, cursor, browse: { sort: "name", ascending: true } });
        signal.throwIfAborted();
        if (
          page.folder?.id !== item.id ||
          page.folder.name !== item.name ||
          page.folder.limited ||
          (page.folder.app && page.folder.app !== "drive") ||
          (page.folder.current && item.folder !== undefined && page.folder.current.folder !== item.folder)
        ) {
          plan.skipped++;
          break;
        }
        if (!cursor) plan.folders++;
        await collect(page.items, path);
        cursor = page.cursor;
        if (cursor && cursors.has(cursor)) {
          plan.partial = true;
          break;
        }
        if (cursor) cursors.add(cursor);
      } catch (err) {
        if (err instanceof ClientError && ["forbidden", "not_found", "blocked"].includes(err.code)) {
          plan.skipped++;
          break;
        }
        throw err;
      }
    } while (cursor);
  }
  signal.throwIfAborted();
  await checkActor(client, actor);
  signal.throwIfAborted();
  return plan;
}

export function offlineChoices(plan: OfflinePlan, state: OfflineState) {
  const known = new Map(state.entries.map((r) => [r.item.id, r]));
  return plan.entries.map((entry) => {
    const row = known.get(entry.item.id);
    return {
      ...entry,
      reason:
        entry.reason ??
        (row?.hasDraft
          ? "Changes queued in this tab"
          : row
            ? row.item.versionId === entry.item.versionId
              ? "Already saved"
              : "Review update in Offline files"
            : undefined),
    };
  });
}

export function offlineSpace(state: OfflineState, items: DriveItem[]) {
  const bytes = items.reduce((n, item) => n + offlineBytes(item.sizeBytes ?? 0), 0);
  const total = state.bytes + bytes,
    count = state.entries.length + items.length;
  return { bytes, total, count, fits: count <= offlineLimits.items && total <= offlineLimits.total };
}

export function fittingChoices(state: OfflineState, choices: OfflineCandidate[], preserve: DriveItem[] = []) {
  // Filtering changes which rows can be added, never which hidden
  // selections the user has already made.
  const files = new Map(preserve.map((item) => [item.id, item]));
  for (const { reason, item } of choices) {
    if (state.entries.length + files.size >= offlineLimits.items) break;
    if (!reason && !files.has(item.id) && offlineSpace(state, [...files.values(), item]).fits) files.set(item.id, item);
  }
  return new Set(files.keys());
}
