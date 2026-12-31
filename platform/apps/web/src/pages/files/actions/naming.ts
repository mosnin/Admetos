import { isValidName } from "../formats";

/** A name a new folder can take here: "Untitled folder", or the first numbered one no item here has. */
export function freshFolderName(items: { name: string }[]): string {
  const taken = new Set(items.map((d) => d.name.toLowerCase()));
  for (let n = 1; ; n++) {
    const name = n === 1 ? "Untitled folder" : `Untitled folder ${n}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

export const validName = isValidName;

/** The row of a folder being named before it is made. */
export const NEW_FOLDER = "new-folder";

/** Put focus back on a row's name, once it is drawn (a new folder's row arrives with the next listing). */
export function focusRow(id: string, frames = 60, from?: "resume" | "inspect"): void {
  requestAnimationFrame(() => {
    const escaped = CSS.escape(id);
    const origin = from && document.querySelector<HTMLElement>(`[data-${from}="${escaped}"]`);
    const el =
      origin ?? document.querySelector<HTMLElement>(`[data-item="${escaped}"],[data-current-folder="${escaped}"] .files-folder-actions`);
    if (el) el.focus();
    else if (frames > 0) focusRow(id, frames - 1, from);
  });
}

/**
 * Finishes one in-place edit: saves it, then closes it and focuses the row it named. `session` counts edits begun,
 * read when this one finishes; if another edit began while the save was out (a rename blurred by New folder), that
 * edit is left open and keeps focus. Resolves false when Drive refused it, so the edit can stay open.
 */
export async function finishEdit(
  session: { current: number },
  save: () => Promise<string | false>,
  done: { close: () => void; focus: (id: string) => void },
): Promise<boolean> {
  const mine = session.current;
  const focus = await save();
  if (focus === false) return false;
  if (session.current !== mine) return true;
  done.close();
  done.focus(focus);
  return true;
}
