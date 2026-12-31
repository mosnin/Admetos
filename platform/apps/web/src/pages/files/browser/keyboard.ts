import { useRef, type KeyboardEvent as KeyPress } from "react";
import type { DriveItem } from "../../../client/types";
import { allowed } from "../team-rights";
import type { Action } from "./model";
import { adjacentRow, nextMatch } from "./navigation";
import type { BrowserSelection } from "./use-selection";

export function canUseFileKeys(e: KeyboardEvent) {
  const target = e.target;
  return (
    !e.defaultPrevented &&
    !e.altKey &&
    (e.metaKey || e.ctrlKey) &&
    !e.isComposing &&
    !(
      target instanceof Element && target.closest("input:not([type=checkbox]),select,textarea,[contenteditable=true],[role=menu],dialog")
    ) &&
    !document.querySelector("dialog[open],[role=menu]") &&
    !window.getSelection()?.toString()
  );
}

type Options = {
  shown: DriveItem[];
  layout: "list" | "grid";
  trash: boolean;
  picking: boolean;
  singlePick: boolean;
  canRemove: boolean;
  selection: BrowserSelection;
  onAction: (action: Action, items: DriveItem[]) => void;
  batch: (action: Action) => void;
  setError: (error: string) => void;
};

export function useBrowserKeys({ shown, layout, trash, picking, singlePick, canRemove, selection, onAction, batch, setError }: Options) {
  const typed = useRef({ time: 0, text: "" });
  const { chosen, clear, anyone, selectAll, toggle, anchorAt } = selection;
  return (e: KeyPress<HTMLElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    const element = e.target as Element;
    if (element.closest("input:not([type=checkbox]),select,textarea,[contenteditable=true],[role=menu],dialog")) return;
    const target = element.closest(".files-entry");
    if (!trash && !picking && canUseFileKeys(e.nativeEvent) && ["c", "x"].includes(e.key.toLowerCase()) && !e.shiftKey) {
      const focused = shown.find((item) => item.id === target?.querySelector(".files-name-cell")?.getAttribute("data-item"));
      const items = chosen.length ? chosen : focused ? [focused] : [];
      if (!items.length) return;
      e.preventDefault();
      const cut = e.key.toLowerCase() === "x";
      if (cut && items.some((d) => !allowed(d, "arrange") || !d.space || d.sharedSpace)) {
        setError("Cut requires permission to move every item. You can copy this selection.");
        return;
      }
      onAction(cut ? "cut" : "clipboard", items);
      clear();
      return;
    }
    if (target && !e.altKey && !e.ctrlKey && !e.metaKey) {
      const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(".files-name-cell[data-item]"));
      const i = buttons.findIndex((el) => target.contains(el));
      const key = e.key;
      let next = -1;
      if (key === "Home") next = 0;
      else if (key === "End") next = buttons.length - 1;
      else if (key === "ArrowRight" || key === "ArrowLeft") next = i + (key === "ArrowRight" ? 1 : -1);
      else if (key === "ArrowDown" || key === "ArrowUp") {
        const step = key === "ArrowDown" ? 1 : -1;
        next =
          layout === "grid"
            ? adjacentRow(buttons.length, i, step, (j) => buttons[j]!.closest(".files-entry")!.getBoundingClientRect())
            : i + step;
      } else if (key.length === 1 && key.trim() && key !== "/" && key !== "?") {
        const t = performance.now();
        const prefix = (t - typed.current.time > 800 ? "" : typed.current.text) + key.toLocaleLowerCase();
        typed.current = { time: t, text: prefix };
        next = nextMatch(buttons.length, i, prefix, (j) => buttons[j]!.title);
      }
      if (i >= 0 && buttons[next]) {
        e.preventDefault();
        const el = buttons[next]!;
        el.focus();
        if (e.shiftKey && (key.startsWith("Arrow") || key === "Home" || key === "End")) {
          const item = shown.find((row) => row.id === el.dataset.item);
          if (item) toggle(item, true, buttons[i]!.dataset.item);
        } else {
          anchorAt(el.dataset.item);
        }
      }
    }
    if (e.key === "Escape" && anyone) {
      e.preventDefault();
      clear();
    }
    if (!singlePick && canUseFileKeys(e.nativeEvent) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      selectAll();
    }
    if (e.key === "Delete" && anyone && canRemove && !trash && !picking && !e.defaultPrevented) {
      e.preventDefault();
      batch("trash");
    }
  };
}
