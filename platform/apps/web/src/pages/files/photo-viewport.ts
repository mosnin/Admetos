import { useEffect, useRef, useState, type PointerEvent } from "react";
import { fit, frame, reframe, type Box, type Point, type PhotoView } from "./photo-model";

const zero = { x: 0, y: 0 };
const span = (a: Point, b: Point) => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
const middle = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

type Gesture = { view: PhotoView; at: Point; distance: number; swipe: boolean };

export function usePhotoViewport(image: Box, pause: () => void, step: (delta: 1 | -1) => void) {
  const stage = useRef<HTMLDivElement>(null);
  const [box, size] = useState({ width: 0, height: 0 });
  const [view, set] = useState(fit);
  const current = useRef(view);
  const touches = useRef(new Map<number, Point>());
  const gesture = useRef<Gesture | null>(null);
  const change = (next: PhotoView) => {
    current.current = next;
    set(next);
  };
  const reset = () => {
    touches.current.clear();
    gesture.current = null;
    change(fit);
  };
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const update = () => size({ width: el.clientWidth, height: el.clientHeight });
    const observer = new ResizeObserver(update);
    update();
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const local = (e: { clientX: number; clientY: number }): Point => {
    const bounds = stage.current?.getBoundingClientRect();
    return bounds ? { x: e.clientX - bounds.x - bounds.width / 2, y: e.clientY - bounds.y - bounds.height / 2 } : zero;
  };
  const zoom = (factor: number, at = zero) => {
    pause();
    change(reframe(image, box, current.current, factor, at));
  };
  const pan = (dx: number, dy: number) => {
    pause();
    change(reframe(image, box, current.current, current.current.zoom, zero, { x: dx, y: dy }));
  };
  const rotate = () => {
    pause();
    change({ ...fit, turns: (current.current.turns + 1) % 4 });
  };
  const begin = (swipe: boolean) => {
    const [a, b] = touches.current.values();
    gesture.current = !a
      ? null
      : {
          view: current.current,
          at: b ? middle(a, b) : a,
          distance: b ? span(a, b) : 0,
          swipe: swipe && !b && current.current.zoom === 1,
        };
  };
  const handlers = {
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      if (e.button !== 0 || touches.current.size >= 2 || (e.target as Element).closest("button,a,select,input")) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      touches.current.set(e.pointerId, local(e));
      if (touches.current.size > 1) pause();
      begin(true);
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      if (!touches.current.has(e.pointerId)) return;
      touches.current.set(e.pointerId, local(e));
      const start = gesture.current;
      if (!start) return;
      const [a, b] = touches.current.values();
      if (!a || start.swipe) return;
      const z = start.view.zoom * (b && start.distance ? span(a, b) / start.distance : 1);
      change(reframe(image, box, start.view, z, start.at, b ? middle(a, b) : a));
    },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      if (!touches.current.delete(e.pointerId)) return;
      const start = gesture.current;
      begin(false);
      if (start?.swipe) {
        const at = local(e);
        const dx = at.x - start.at.x,
          dy = at.y - start.at.y;
        if (Math.abs(dx) > Math.min(82, Math.max(42, box.width * 0.12)) && Math.abs(dx) > 1.5 * Math.abs(dy)) {
          reset();
          step(dx > 0 ? -1 : 1);
        }
      }
    },
    onLostPointerCapture(e: PointerEvent<HTMLDivElement>) {
      if (touches.current.delete(e.pointerId)) begin(false);
    },
    onPointerCancel(_e: PointerEvent<HTMLDivElement>) {
      touches.current.clear();
      gesture.current = null;
    },
    onDoubleClick(e: { clientX: number; clientY: number; target: EventTarget }) {
      if (!image.width || (e.target as Element).closest("button,a,select,input")) return;
      zoom(current.current.zoom === 1 ? 2 : 1, local(e));
    },
  };
  return { stage, view, reset, zoom, rotate, pan, handlers, rect: frame(image, box, view) };
}
