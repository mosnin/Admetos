import { useLayoutEffect, useRef, type PointerEvent as Start } from "react";
import "./box-selection.css";

type Edges = Pick<DOMRect, "left" | "top" | "right" | "bottom">;
type Hit = Edges & { id: string };
type Operation = "replace" | "add" | "toggle";

export function hits(items: Hit[], bounds: Edges, selected: ReadonlySet<string>, op: Operation) {
  const result = new Set(op === "replace" ? [] : selected);
  let first: string | undefined;
  let last: string | undefined;
  for (const item of items) {
    if (item.left >= bounds.right || item.right <= bounds.left || item.top >= bounds.bottom || item.bottom <= bounds.top) continue;
    if (op === "toggle" && result.delete(item.id)) continue;
    result.add(item.id);
    first ??= item.id;
    last = item.id;
  }
  return { result, first, last };
}

// Start only in unoccupied space. A drag that starts on an item still
// belongs to the native move gesture. Touch keeps scroll and long press.
export function useBoxSelection(
  items: { id: string }[],
  selected: Set<string>,
  disabled: boolean,
  commit: (ids: Set<string>, keep: boolean, anchor?: string) => void,
) {
  const active = useRef<{ cancel: () => void; ids: string[] } | null>(null);
  useLayoutEffect(() => () => active.current?.cancel(), [disabled, selected]);
  useLayoutEffect(() => {
    const task = active.current;
    if (task && (task.ids.length !== items.length || items.some((row, i) => row.id !== task.ids[i]))) task.cancel();
  });

  return (event: Start<HTMLElement>) => {
    if (
      disabled ||
      active.current ||
      !items.length ||
      !event.isPrimary ||
      event.button !== 0 ||
      !["mouse", "pen"].includes(event.pointerType) ||
      event.altKey ||
      event.defaultPrevented
    )
      return;
    const root = event.currentTarget;
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      (root !== target && !target.matches(".files-entries,.files-grid-title,.files-count,.files-count > span"))
    )
      return;
    const panel = root.closest<HTMLElement>(".files-panel");
    if (!panel || document.querySelector("dialog[open],[role=menu]")) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(".files-entries > .files-entry"));
    if (nodes.length !== items.length) return;
    const op = event.ctrlKey || event.metaKey ? "toggle" : event.shiftKey ? "add" : "replace";
    const pointer = event.pointerId;
    event.preventDefault();
    root.setPointerCapture(pointer);

    // One geometry read per tile, in scroll-content coordinates. Highlight
    // the provisional set without moving the toolbar or rebuilding the list.
    const base = panel.scrollTop;
    const limits = panel.getBoundingClientRect();
    const area = root.getBoundingClientRect();
    const tiles = nodes.map((el, i) => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return { left, top, right, bottom, id: items[i]!.id };
    });
    const startX = event.clientX,
      startY = event.clientY;
    let x = startX,
      y = startY,
      frame = 0,
      dragging = false;
    let pick = hits([], area, selected, op);
    const box = document.createElement("div");
    box.className = "files-selection-box";
    box.setAttribute("aria-hidden", "true");
    const count = document.createElement("span");
    box.append(count);
    const listeners = new AbortController();
    const { signal } = listeners;
    const cancel = () => {
      active.current = null;
      listeners.abort();
      cancelAnimationFrame(frame);
      if (root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer);
      box.remove();
      if (dragging) for (const node of nodes) node.removeAttribute("data-box");
    };
    const draw = () => {
      const delta = panel.scrollTop - base;
      const endY = y + delta;
      const left = Math.max(limits.left, area.left - 12, Math.min(startX, x));
      const right = Math.min(limits.right, area.right + 12, Math.max(startX, x));
      const top = Math.min(startY, endY);
      const bottom = Math.max(startY, endY);
      const shownTop = Math.max(limits.top, top - delta);
      const shownBottom = Math.min(limits.bottom, bottom - delta);
      pick = hits(tiles, { left, top, right, bottom }, selected, op);
      const amount = pick.result.size;
      count.textContent = amount.toLocaleString();
      box.dataset.reverse = String(y < startY - delta);
      Object.assign(box.style, {
        left: left + "px",
        top: shownTop + "px",
        width: Math.max(1, right - left) + "px",
        height: Math.max(1, shownBottom - shownTop) + "px",
      });
      nodes.forEach((node, i) => {
        const id = tiles[i]!.id,
          marked = pick.result.has(id);
        if (marked === selected.has(id)) {
          if (node.hasAttribute("data-box")) node.removeAttribute("data-box");
        } else if (node.dataset.box !== String(marked)) node.dataset.box = String(marked);
      });
    };
    let last = performance.now();
    const tick = (at: number) => {
      frame = 0;
      if (!dragging || signal.aborted) return;
      const before = panel.scrollTop;
      const edge = 42;
      const rate =
        y < limits.top + edge ? -Math.min(1, (limits.top + edge - y) / edge) : Math.max(0, Math.min(1, (y - limits.bottom + edge) / edge));
      if (rate) panel.scrollTop += rate * Math.max(4, Math.min(32, at - last));
      last = at;
      draw();
      if (before !== panel.scrollTop) frame = requestAnimationFrame(tick);
    };
    const schedule = () => {
      if (dragging && !frame) frame = requestAnimationFrame(tick);
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      x = e.clientX;
      y = e.clientY;
      if (!dragging && Math.hypot(x - startX, y - startY) >= 4) {
        dragging = true;
        document.body.append(box);
      }
      schedule();
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      move(e);
      if (dragging) draw();
      const anchor = y + panel.scrollTop - base < startY ? pick.first : pick.last;
      cancel();
      if (!dragging && op !== "replace") return;
      commit(pick.result, op !== "replace", anchor);
      const entry = anchor ? nodes[tiles.findIndex((t) => t.id === anchor)] : null;
      (entry?.querySelector<HTMLElement>(".files-name-cell") ?? root).focus({ preventScroll: true });
    };
    active.current = { cancel, ids: tiles.map((t) => t.id) };
    root.addEventListener("pointermove", move, { signal });
    root.addEventListener("pointerup", up, { signal });
    root.addEventListener("pointercancel", cancel, { signal });
    root.addEventListener("lostpointercapture", cancel, { signal });
    panel.addEventListener("scroll", schedule, { signal });
    window.addEventListener("resize", cancel, { signal });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          cancel();
        } else if (!["Control", "Meta", "Shift"].includes(e.key)) cancel();
      },
      { signal, capture: true },
    );
  };
}
