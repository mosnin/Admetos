import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DriveItem } from "../../../client/types";
import { useBoxSelection } from "../box-selection";
import { useTouchSelection } from "../row-controls";
import {
  boxSelection,
  clearSelection,
  currentSelection,
  isComplete,
  moveAnchor,
  replaceSelection,
  selectedItems,
  toggleItem,
} from "./selection";

type Options = {
  shown: DriveItem[];
  scope: string;
  tick: number;
  single: boolean;
  disabled: boolean;
  more?: boolean;
  total?: number;
};

/** All selection gestures share a single membership model. The directory
 * remounts on navigation. Within it, changing filters starts a new scope. */
export function useSelection({ shown, scope, tick, single, disabled, more, total }: Options) {
  const [state, update] = useState(() => clearSelection<DriveItem>());
  const [review, showReview] = useState(false);
  const [context, setContext] = useState({scope,single});
  const clear = () => update(clearSelection<DriveItem>());
  if (context.scope !== scope || context.single !== single) {
    setContext({scope,single});
    clear();
    showReview(false);
  }

  // Hide a reviewed off-page snapshot in the very render that invalidates
  // it. A refresh cannot extend its lifetime through a subsequent gesture.
  const current = currentSelection(state, tick);
  if (current !== state && context.scope === scope && context.single === single) update(current);
  const selected = current.ids;
  const chosen = selectedItems(current, shown);
  const anyone = chosen.length > 0;
  const everyone = isComplete(current, shown, !!more, total);
  const toggle = (item: DriveItem, range = false, origin?: string) =>
    update((previous) => toggleItem(currentSelection(previous, tick), shown, item.id, { range, single, origin }));
  const anchorAt = (id?: string) => update((previous) => moveAnchor(currentSelection(previous, tick), id));
  const touch = useTouchSelection(toggle, anyone);
  const root = useRef<HTMLElement>(null);
  const startBox = useBoxSelection(shown, selected, single || disabled || review, (ids, keep, edge) => {
    update((previous) => boxSelection(currentSelection(previous, tick), ids, keep, edge));
  });
  const pick = (entries: DriveItem[], fromServer: boolean) => {
    showReview(false);
    update(replaceSelection(entries, fromServer ? tick : undefined));
  };
  const selectAll = () => {
    if (single) return;
    if (everyone) return clear();
    if (more) showReview(true);
    else pick(shown, false);
  };
  return {
    selected,
    chosen,
    anyone,
    everyone,
    clear,
    toggle,
    anchorAt,
    selectAll,
    review,
    closeReview: () => showReview(false),
    pick,
    touch,
    root,
    startBox,
  };
}

export type BrowserSelection = ReturnType<typeof useSelection>;

/** Keep the live region mounted independently of the toolbar. */
export function useSelectionFeedback(count: number) {
  const [announcement, announce] = useState("");
  const lastCount = useRef(0);
  useEffect(() => {
    if (lastCount.current === count) return;
    // Keep the live region mounted when the toolbar disappears. Let a range
    // extension finish before announcing the total over the focused item.
    const timer = window.setTimeout(() => {
      lastCount.current = count;
      announce(count ? "Selected " + count.toLocaleString() + (count === 1 ? " item" : " items") : "Selection cleared");
    }, 160);
    return () => window.clearTimeout(timer);
  }, [count]);
  const anyone = count > 0;
  const selectionTools = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const tools = selectionTools.current;
    const panel = tools?.closest<HTMLElement>(".files-panel");
    if (!anyone || !tools || !panel) return;
    // On phones the selection actions are fixed. They wrap as actions,
    // orientation and text size change. Keep Undo above the whole group.
    const size = () => panel.style.setProperty("--files-action-height", tools.offsetHeight + "px");
    size();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(size);
    observer?.observe(tools);
    return () => {
      observer?.disconnect();
      panel.style.removeProperty("--files-action-height");
    };
  }, [anyone]);
  return { announcement, selectionTools };
}
