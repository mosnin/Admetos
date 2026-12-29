import type { FilesSelection } from "@admetos/contracts";
import { ClientError, type AdmetosClient } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { allowed } from "./team-rights";

export const materializeLimit = 2000;
export type LongAction = "star" | "unstar" | "trash" | "restore";
export type Revert = () => Promise<void>;

export function selectionError(e: unknown) {
  if (e instanceof ClientError) {
    if (e.code === "too_large") return "More than 100,000 items match. Narrow the results or select only the items already loaded.";
    if (e.code === "invalid") return "An excluded item may be inside a selected folder. Exclude its parent as well, or narrow the results.";
    if (e.code === "conflict") return "An item changed or is no longer available. Review the results again.";
    if (e.code === "not_found") return "This selection expired or access changed. Start a new selection.";
  }
  return "Couldn’t verify the selection. Check your connection and try again.";
}
export const countOf = (set: FilesSelection) => set.total - set.excluded;
export async function readSelection(client: AdmetosClient, set: FilesSelection, page: number) {
  const result = await client.drive({ selection: { op: "page", id: set.id, page } });
  if (
    result.selection?.id !== set.id ||
    result.selection.total !== set.total ||
    result.selection.confirmed !== set.confirmed ||
    result.selection.excluded !== set.excluded ||
    result.selection.trash !== set.trash
  )
    throw new ClientError("conflict");
  return result.items;
}

/** Confirmed references are held in memory for ordinary multi-item dialogs.
 * The main browser continues to render only the pages the person loaded. */
export async function collectSelection(client: AdmetosClient, set: FilesSelection, running: () => boolean, step: (n: number) => void) {
  if (!set.confirmed || countOf(set) > materializeLimit) throw new ClientError("invalid");
  const items: DriveItem[] = [];
  for (let n = 0; n < set.pages && running(); n++) {
    const read = await readSelection(client, set, n);
    items.push(...read);
    step(n + 1);
  }
  if (!running()) return;
  if (new Set(items.map((d) => d.id)).size !== countOf(set) || items.length !== countOf(set)) throw new ClientError("conflict");
  return items;
}

export type SelectionOutcome = { applied: number; skipped: number; stopped: boolean; error?: string; undo?: Revert };
/** Bound the active window to one server page. Pausing never rolls forward
 * another page, and committed inverse plans survive a later refusal. */
export async function runSelection(
  client: AdmetosClient,
  set: FilesSelection,
  op: LongAction,
  running: () => boolean,
  step: (n: number) => void,
): Promise<SelectionOutcome> {
  if (!set.confirmed || (set.trash ? op !== "restore" : op === "restore")) throw new ClientError("invalid");
  const rollback: Revert[] = [];
  const result: SelectionOutcome = { applied: 0, skipped: 0, stopped: false };
  let visited = 0;
  try {
    for (let page = 0; page < set.pages && running(); page++) {
      if (op === "star" || op === "unstar") {
        const res = await client.drive({ selection: { id: set.id, page, op } });
        if (res.selection?.id !== set.id || res.total == null) throw new ClientError("conflict");
        result.applied += res.total;
      } else {
        const items = await readSelection(client, set, page);
        if (!running()) break;
        const eligible = items.filter((d) => allowed(d, "remove"));
        result.skipped += items.length - eligible.length;
        const files = eligible.filter((row) => row.kind !== "folder").map((row) => row.id);
        if (files.length) {
          const { plan, digest, count, refused, unchanged } = await client.drivePlanBulk({ op, files });
          if (!running()) break;
          result.skipped += refused + unchanged;
          if (count) {
            const done = await client.driveApplyPlan({ plan, digest, count });
            result.applied += done.applied;
            result.skipped += done.skipped;
            if (done.applied)
              rollback.push(async () => {
                const inverse = await client.driveApplyPlan(done.undo);
                if (inverse.skipped) throw new ClientError("conflict");
              });
          }
        }
        for (const row of eligible) {
          if (row.kind !== "folder") continue;
          if (!running()) break;
          try {
            if (op === "trash") await client.driveTrash(row.id);
            else await client.driveRestore(row.id);
            rollback.push(() => (op === "trash" ? client.driveRestore(row.id) : client.driveTrash(row.id)));
            result.applied++;
          } catch (e) {
            if (e instanceof ClientError && ["forbidden", "not_found", "conflict"].includes(e.code)) result.skipped++;
            else throw e;
          }
        }
      }
      step(++visited);
    }
  } catch (e) {
    result.error = selectionError(e);
  }
  result.stopped = visited < set.pages || result.applied + result.skipped !== countOf(set);
  if (rollback.length)
    result.undo = async () => {
      let missed = 0;
      for (const revert of [...rollback].reverse()) {
        try {
          await revert();
        } catch {
          missed++;
        }
      }
      if (missed) throw new ClientError("conflict");
    };
  return result;
}
