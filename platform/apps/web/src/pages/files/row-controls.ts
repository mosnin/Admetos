import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import type { DriveItem } from "../../client/types";

// Avoid synthesizing context actions during a scroll or a two-finger gesture.
export function useTouchSelection(toggle: (d: DriveItem) => void, selecting: boolean) {
  const hold = useRef<{ pointer: number; x: number; y: number; timer: number; id: string } | undefined>(undefined);
  // A WebKit tap may end in a MouseEvent with no pointerType. Remember
  // only the immediately preceding touch on this exact row.
  const touch = useRef<{ id: string; until: number } | undefined>(undefined);
  const touched = (d: DriveItem) => {
    touch.current = { id: d.id, until: performance.now() + 1500 };
  };
  const held = useRef<{ id: string; until: number } | undefined>(undefined);
  const cancel = () => {
    clearTimeout(hold.current?.timer);
    hold.current = undefined;
  };
  useEffect(
    () => () => {
      cancel();
      held.current = undefined;
    },
    [],
  );
  const down = (e: PointerEvent, d: DriveItem) => {
    cancel();
    held.current = undefined;
    touch.current = undefined;
    if (!e.isPrimary || e.pointerType !== "touch" || e.button !== 0) return;
    touched(d);
    const button = e.currentTarget as HTMLElement;
    const timer = window.setTimeout(() => {
      if (!button.isConnected || document.querySelector("dialog[open],[role=menu]")) return;
      held.current = { id: d.id, until: performance.now() + 1400 };
      toggle(d);
    }, 480);
    hold.current = { timer, pointer: e.pointerId, x: e.clientX, y: e.clientY, id: d.id };
  };
  const move = (e: PointerEvent) => {
    const start = hold.current;
    if (start && (start.pointer !== e.pointerId || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10)) cancel();
  };
  const consumed = (d: DriveItem) => held.current?.id === d.id && performance.now() < held.current.until;
  const click = (e: MouseEvent, d: DriveItem) => {
    const tap = touch.current?.id === d.id && performance.now() < touch.current.until;
    touch.current = undefined;
    if (consumed(d) && (tap || e.detail !== 0)) {
      held.current = undefined;
      return true;
    }
    if (selecting && (tap || (e.nativeEvent as globalThis.PointerEvent).pointerType === "touch")) {
      toggle(d);
      return true;
    }
    return false;
  };
  const reset = () => {
    cancel();
    touch.current = held.current = undefined;
  };
  return { down, move, cancel, click, touched, reset, context: (d: DriveItem) => hold.current?.id === d.id || consumed(d) };
}
