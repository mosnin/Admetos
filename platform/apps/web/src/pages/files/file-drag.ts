import { useCallback, useEffect, useRef, type DragEvent } from "react";
import type { DriveItem, DrivePlace } from "../../client/types";
import type { Commands } from "./actions/use-commands";
import { allowed } from "./team-rights";
import "./file-drag.css";

const dragType = "application/x-admetos-files";
type Destination = DrivePlace & { name: string; parents?: string[]; limited?: boolean };
type Payload = { items: DriveItem[]; allowCopy: boolean };
type Gesture = Payload & {
  token: string;
  source: HTMLElement;
  clear: () => void;
  over?: HTMLElement | undefined;
  timer?: number | undefined;
  events: AbortController;
};
export function movable(item: DriveItem) {
  return !!item.space && item.app === "drive" && !item.sharedSpace && !item.trashedAt && allowed(item, "arrange");
}
export function dropEffect({ items, allowCopy }: Payload, to: Destination, copying: boolean) {
  if (!items.length || items.some((item) => !movable(item) || item.id === to.folder || to.parents?.includes(item.id))) return "none";
  if (
    copying ||
    items.some((item) => item.space !== to.space || item.limited === "root" || (to.limited !== undefined && !!item.limited !== to.limited))
  )
    return allowCopy ? "copy" : "none";
  if (items.every((item) => (item.folder ?? null) === to.folder)) return "none";
  return "move";
}

function leave(state: Gesture) {
  clearTimeout(state.timer);
  if (state.over) delete state.over.dataset.filesDrop;
  state.over = undefined;
}

/** One gesture lives inside the signed-in Files scope. Other tabs, windows
 * and OS drops do not carry an item list or an instruction to mutate it. */
export function useFileDrag(commands: Commands, tick: number) {
  const current = useRef<Gesture | undefined>(undefined);
  const end = useCallback(() => {
    if (!current.current) return;
    const state = current.current;
    current.current = undefined;
    state.events.abort();
    leave(state);
  }, []);
  useEffect(() => end, [end, tick, commands.busy]);

  function begin(e: DragEvent<HTMLElement>, items: DriveItem[], allowCopy: boolean, clear: () => void) {
    end();
    if (commands.busy || !items.length || !items.every(movable)) {
      e.preventDefault();
      return;
    }
    const token = crypto.randomUUID();
    const events = new AbortController();
    const options = { signal: events.signal };
    const state: Gesture = { token, source: e.currentTarget, items, allowCopy, clear, events };
    e.dataTransfer.clearData();
    e.dataTransfer.effectAllowed = allowCopy ? "copyMove" : "move";
    e.dataTransfer.setData(dragType, token);
    current.current = state;
    document.addEventListener("dragend", end, options);
    document.addEventListener("drop", end, options);
    document.addEventListener(
      "dragover",
      (event) => {
        if (state.over && !state.over.contains(event.target as Node | null)) leave(state);
      },
      { ...options, capture: true },
    );
    window.addEventListener("pagehide", end, options);
  }

  function target(to: Destination, expand?: () => void) {
    const effect = (e: DragEvent<HTMLElement>) => {
      const state = current.current;
      if (!state?.source.isConnected || commands.busy || !e.dataTransfer.types.includes(dragType)) return "none";
      return dropEffect(state, to, e.ctrlKey || e.altKey);
    };
    return {
      onDragOver(e: DragEvent<HTMLElement>) {
        const state = current.current;
        if (!state || !e.dataTransfer.types.includes(dragType)) return;
        const kind = effect(e);
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = kind;
        if (state.over !== e.currentTarget) {
          leave(state);
          state.over = e.currentTarget;
          if (expand && !state.items.some((d) => d.id === to.folder || to.parents?.includes(d.id)))
            state.timer = window.setTimeout(expand, 700);
        }
        state.over.dataset.filesDrop = kind;
      },
      onDragLeave(e: DragEvent<HTMLElement>) {
        const state = current.current;
        if (state?.over === e.currentTarget && !state.over.contains(e.relatedTarget as Node | null)) leave(state);
      },
      onDrop(e: DragEvent<HTMLElement>) {
        const state = current.current;
        if (!state || !e.dataTransfer.types.includes(dragType)) return;
        e.preventDefault();
        e.stopPropagation();
        const kind = effect(e);
        end();
        if (kind === "none" || e.dataTransfer.getData(dragType) !== state.token) return;
        // Reuse the same permission, audience, exclusions and undo flow as Paste.
        commands.setDelivery({ kind, items: state.items, to: { space: to.space, folder: to.folder }, name: to.name });
        state.clear();
      },
    };
  }
  return { begin, target, end };
}
