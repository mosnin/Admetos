import { ClientError, type AdmetosClient, type FilesActor } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { uploadFile, type SequentialUpload } from "../../lib/upload";
import { savedPart } from "../../lib/transfer-folder";
import { checkArchive } from "./archive-access";
import { transferableMember, type BrowsableArchive } from "./archive";
import { displayBytes, isValidName } from "./formats";
import { importType } from "./import-reader";
import { type ReadMember, walkMember } from "./import-stream";
import { incrementalCost } from "./pricing";
import { partBytes } from "./storage-digest";

export type MemberTarget = {
  actor: FilesActor;
  space: "workspace" | "private";
  workspace: string;
  saved: (entry?: DriveItem) => void;
};

export type MemberSource = {
  archive: Pick<BrowsableArchive, "stream" | "entries" | "duplicates">;
  item: DriveItem;
  path: string;
};
export class MemberProblem extends Error {}

export function validMemberName(name: string) {
  return isValidName(name) && name === name.trim() && !savedPart(name) && !/[:\u202a-\u202e\u2066-\u2069\u200b\ufeff]/u.test(name);
}

function selected({ archive, path }: MemberSource) {
  const entry = archive.entries.get(path);
  if (!archive.stream || !entry || !transferableMember(path, entry, archive.duplicates))
    throw new MemberProblem("This entry cannot be saved separately.");
  return { size: entry.uncompressedSize, read: archive.stream(path) };
}

async function authorize(client: AdmetosClient, target: MemberTarget, item: DriveItem, signal: AbortSignal) {
  signal.throwIfAborted();
  const current = await client.viewer();
  if (
    current.workspace.id !== target.actor.workspace ||
    current.person.id !== target.actor.person ||
    (target.space === "workspace") !== !!current.workspace.personal
  )
    throw new ClientError("forbidden");
  await checkArchive(client, item, true, undefined, signal);
}

export async function reviewCopy(client: AdmetosClient, target: MemberTarget, source: MemberSource, name: string, signal: AbortSignal) {
  if (!validMemberName(name)) throw new MemberProblem("Choose a valid file name without spaces at either end.");
  const { size } = selected(source);
  await authorize(client, target, source.item, signal);
  const [usage, collisions, budget] = await Promise.all([
    client.driveUsage(),
    client.files({ op: "preflight", space: target.space, folder: null, names: [name] }),
    target.space === "workspace" ? client.files({ op: "allowance", area: "workspace" }) : null,
  ]);
  signal.throwIfAborted();
  const cost = incrementalCost(usage, size);
  const blocked = collisions.length
    ? "This name is taken. Choose another name to keep both files."
    : usage.maxFileBytes !== undefined && size > usage.maxFileBytes
      ? "The current upload limit is " + displayBytes(usage.maxFileBytes) + ". Download the ZIP to extract this file."
      : cost.amount > usage.quota
        ? "There isn’t enough space for a separate copy. Check storage."
        : budget && size > budget.available
          ? "This file exceeds the remaining library budget."
          : usage.writesHeld && cost.amount > (usage.freeBytes ?? 0)
            ? "Uploads above the included storage are paused. Check billing."
            : undefined;
  return {
    name,
    size,
    cost,
    blocked,
    quota: usage.quota,
    budget: budget?.available,
    file: source.item.id,
    version: source.item.versionId,
    path: source.path,
    actor: { ...target.actor },
    space: target.space,
  };
}

export type MemberReview = Awaited<ReturnType<typeof reviewCopy>>;

/** Keep the last part local until the ZIP reader has checked the final CRC
 * and the viewer still has permission to make a copy. A failed transfer
 * cannot leave a complete set of unchecked parts behind. */
export function streamingMember(
  name: string,
  size: number,
  read: ReadMember,
  signal: AbortSignal,
  recheck: () => Promise<void>,
): SequentialUpload {
  return {
    name,
    type: importType(name),
    size,
    async streamParts(length, write) {
      if (length !== partBytes) throw new Error("Unexpected part size");
      let final: Blob | undefined;
      await walkMember(read, size, signal, async (bytes, _index, total) => {
        const part = new Blob([bytes]);
        if (total === size) final = part;
        else await write(part);
      });
      if (!final) throw new Error("Missing final part");
      await recheck();
      signal.throwIfAborted();
      await write(final);
      signal.throwIfAborted();
      await recheck();
    },
  };
}

export async function saveCopy(
  client: AdmetosClient,
  target: MemberTarget,
  source: MemberSource,
  review: MemberReview,
  signal: AbortSignal,
  progress: (bytes: number, finishing: boolean) => void,
) {
  const { size, read } = selected(source);
  if (
    review.blocked ||
    review.size !== size ||
    review.path !== source.path ||
    review.file !== source.item.id ||
    review.version !== source.item.versionId ||
    !review.version ||
    review.actor.person !== target.actor.person ||
    review.actor.workspace !== target.actor.workspace ||
    review.space !== target.space
  )
    throw new MemberProblem("Review this file again before saving.");
  const fresh = await reviewCopy(client, target, source, review.name, signal);
  if (fresh.blocked) throw new MemberProblem(fresh.blocked);
  if (fresh.cost.today > review.cost.today || fresh.cost.monthly > review.cost.monthly || fresh.cost.increase > review.cost.increase)
    throw new MemberProblem("The estimated cost has increased. Check the new estimate before saving.");
  const recheck = () => authorize(client, target, source.item, signal);
  const input = streamingMember(review.name, size, read, signal, recheck);
  let handle: string | undefined;
  let finishing = false;
  try {
    const result = await uploadFile(
      client,
      {
        ...input,
        async streamParts(bytes, write) {
          await input.streamParts(bytes, write);
          signal.throwIfAborted();
          finishing = true;
          progress(size, true);
        },
      },
      { space: target.space, folder: null, actor: target.actor },
      {
        signal,
        onHandle: (h) => {
          handle = h;
        },
        onProgress: (bytes) => progress(bytes, false),
      },
    );
    return result;
  } catch (error) {
    if (error instanceof ClientError && error.code === "inspection_held") {
      throw new MemberProblem("Inspection is delayed. Open Storage to review the pending file before trying again.");
    }
    if (handle) await client.driveAbortUpload(handle).catch(() => undefined);
    if (finishing && error instanceof ClientError && (error.code === "offline" || error.code === "unavailable"))
      throw new MemberProblem("Couldn’t confirm the final save. Check the destination before saving again.");
    throw error;
  }
}
