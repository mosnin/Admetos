import type { DriveFileDetail } from "../../../client/types";
import type { Subject } from "../../../client/collab";
import { fileAnchor } from "@admetos/collab/files";

/** A file's discussion: new threads attach to the version on screen, so they stay with it when a new one comes. */
export function fileSubject(f: DriveFileDetail): Subject {
  const current = f.versions.find((v) => v.current);
  let anchor: string | undefined;
  try {
    anchor = current ? fileAnchor(current.id) : undefined;
  } catch {
    // Not a Drive version id (a preview's sample file): the thread is on the file as a whole.
  }
  return { kind: "file", id: f.item.id, title: f.item.name, ...(anchor ? { anchor } : {}) };
}
