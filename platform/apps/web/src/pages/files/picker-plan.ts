import type { AdmetosClient, FilesActor } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { checkSources, sourceFiles } from "../../lib/file-drop";
import { displayBytes } from "../../lib/file-format";
import { bytes, estimate, inspect, resolveIntake } from "./intake-plan";
import { incrementalCost } from "./pricing";

export type PickerAccount = FilesActor & { personal: boolean };
export const personalRoot = (personal: boolean) => (personal ? ("workspace" as const) : ("private" as const));
export const rootName = (personal: boolean) => (personal ? "My files" : "Only me");
export type FileFilter = { extension: string; maximumBytes: number; name: string };
export const fitsFilter = (name: string, size: number | null, filter?: FileFilter) =>
  !filter ||
  (name
    .trim()
    .toLowerCase()
    .endsWith("." + filter.extension.toLowerCase()) &&
    size !== null &&
    size <= filter.maximumBytes);

export function selectionError(files: File[], slots: number, accept?: FileFilter) {
  if (!slots) return "Remove a selection to add another file.";
  if (files.length > slots) return `Choose up to ${slots} more ${slots === 1 ? "file" : "files"} or remove a selection.`;
  if (files.some((f) => f.webkitRelativePath?.includes("/"))) return "Choose individual files. Upload folders from Files.";
  if (accept && files.some((f) => !fitsFilter(f.name, f.size, accept)))
    return `Choose a .${accept.extension} file up to ${displayBytes(accept.maximumBytes)}.`;
  try {
    checkSources(sourceFiles(files));
  } catch (err) {
    return (err as Error).message;
  }
}

export function readPickerDrop(data: DataTransfer) {
  const items = [...data.items].filter((item) => item.kind === "file");
  if (items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)) return;
  const files = [...data.files];
  if (files.length && files.length >= items.length) return files;
}

async function sameAccount(client: AdmetosClient, actor: PickerAccount) {
  const viewer = await client.viewer();
  if (viewer.person.id !== actor.person || viewer.workspace.id !== actor.workspace || viewer.workspace.personal !== actor.personal)
    throw new Error("Account changed");
}

// Use the same limits, reservations and name handling as Files. A picker
// upload is always a new object, even for an exact name match. A picker
// must never overwrite an existing file or inherit its sharing grants.
export async function privatePlan(client: AdmetosClient, actor: PickerAccount, files: File[]) {
  const target = { space: personalRoot(actor.personal), folder: null };
  const input = { sources: sourceFiles(files), target };
  await sameAccount(client, actor);
  const [place, check] = await Promise.all([client.files({ op: "reviewDrop", ...target }), inspect(client, input)]);
  if (place.audience !== (actor.personal ? "account" : "self") || place.access.length || place.approval.root !== null)
    throw new Error("Private location unavailable");
  const [group] = resolveIntake(input, check, {});
  if (!group || group.sources.length !== files.length) throw new Error("Review all files");
  checkSources(group.sources);
  const total = bytes(group.sources),
    usage = check.usage;
  const estimateNow = estimate(usage, total);
  const maximum = usage.maxFileBytes;
  const blocked =
    maximum !== undefined && files.some((f) => f.size > maximum)
      ? "Remove files above the " + displayBytes(maximum) + " per-file limit."
      : check.allowance && total > check.allowance.available
        ? "This exceeds the library budget. Remove a file or free up space."
        : estimateNow.exceeds
          ? "This exceeds the storage limit. Remove a file or free up space."
          : usage.writesHeld && estimateNow.over
            ? "Uploads above included storage are paused. Check billing."
            : undefined;
  return {
    sources: group.sources,
    target: { ...target, drop: place.approval },
    total,
    usage,
    estimateNow,
    cost: incrementalCost(usage, total),
    blocked,
  };
}

export type PickerUpload = { name: string; size: number; saved: { id: string; version: string } };

// A second tab could replace, move, rename or trash a file before the
// user chooses it. Return only the reviewed originals, never a new head.
export async function currentUploads(
  client: AdmetosClient,
  actor: PickerAccount,
  done: PickerUpload[],
  accept?: FileFilter,
): Promise<DriveItem[]> {
  await sameAccount(client, actor);
  const candidates = await Promise.allSettled(done.map((row) => client.driveFile(row.saved.id)));
  const items: DriveItem[] = [];
  candidates.forEach((r, i) => {
    if (r.status !== "fulfilled") return;
    const { item } = r.value,
      row = done[i]!;
    if (
      item.id === row.saved.id &&
      item.versionId === row.saved.version &&
      item.name === row.name.trim() &&
      item.sizeBytes === row.size &&
      item.kind !== "folder" &&
      !item.trashedAt &&
      !item.limited &&
      item.app === "drive" &&
      item.space === personalRoot(actor.personal) &&
      !item.folder &&
      fitsFilter(item.name, item.sizeBytes, accept)
    )
      items.push(item);
  });
  await sameAccount(client, actor);
  return items;
}
