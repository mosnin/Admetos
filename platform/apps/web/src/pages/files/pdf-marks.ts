/** All marks live in the PDF's unrotated user space. Only the projection
 * onto the preview changes when zooming, resizing or rotating a page. */
export type Point = readonly [number, number];
export type Pen = "Pen" | "Marker" | "Highlight" | "Line" | "Box";
export type Tool = Pen | "Eraser" | "Pan";
export const inks = {
  Blue: "#195ad1",
  Black: "#182139",
  Red: "#d72d49",
  Green: "#0b8962",
  Violet: "#8141c8",
  Gold: "#ffcc14",
};
export type Ink = keyof typeof inks;
export type Stroke = {
  page: number;
  tool: Pen;
  ink: Ink;
  weight: number;
  points: readonly Point[];
};
export const maxStroke = 4096;
export const maxMarks = 400;
export const maxVertices = 100000;
export function inkStyle(mark: Stroke) {
  const { tool, weight, ink } = mark;
  return {
    color: inks[ink],
    width: tool === "Highlight" ? 0 : weight * (tool === "Marker" ? 6 : 1),
    alpha: tool === "Highlight" ? 0.48 : tool === "Marker" ? 0.38 : 1,
  };
}
export function withinBounds(marks: readonly Stroke[]) {
  return (
    marks.length > 0 &&
    marks.length <= maxMarks &&
    new Set(marks.map((m) => m.page)).size <= 40 &&
    marks.reduce((count, mark) => count + mark.points.length, 0) <= maxVertices
  );
}
export function checked(mark: Stroke) {
  const { page, points, tool, ink, weight } = mark;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Object.hasOwn(inks, ink) ||
    !Number.isFinite(weight) ||
    weight <= 0 ||
    weight > 20 ||
    points.length === 0 ||
    points.length > maxStroke ||
    points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))
  )
    return false;
  if (tool === "Pen" || tool === "Marker") return true;
  if (points.length !== 2) return false;
  const [a, b] = points[0]!,
    [c, d] = points[1]!;
  if (tool === "Line") return Math.hypot(a - c, b - d) > 0.05;
  return (tool === "Box" || tool === "Highlight") && Math.abs(a - c) > 0.05 && Math.abs(b - d) > 0.05;
}
export function extend(mark: Stroke, end: Point, minDistance = 0): Stroke {
  const points = mark.points;
  if (mark.tool === "Pen" || mark.tool === "Marker") {
    const [x, y] = points.at(-1)!;
    if (points.length >= maxStroke || Math.hypot(x - end[0], y - end[1]) <= minDistance) return mark;
    return { ...mark, points: [...points, end] };
  }
  return { ...mark, points: [points[0]!, end] };
}
export function pathOf(mark: Stroke): readonly Point[] {
  const { points, tool } = mark;
  if ((tool !== "Box" && tool !== "Highlight") || points.length < 2) return points;
  const [l, b] = points[0]!,
    [r, t] = points[1]!;
  return [
    [l, b],
    [r, b],
    [r, t],
    [l, t],
    [l, b],
  ];
}
function bounds(points: readonly Point[]) {
  let x0 = Infinity,
    x1 = -Infinity,
    y0 = Infinity,
    y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  return [x0, y0, x1, y1] as const;
}
/** Erase a whole new stroke. Do not expose or edit annotations made by
 * other applications, even if the point is inside their bounding box. */
export function hit(mark: Stroke, [x, y]: Point, extra: number) {
  const points = pathOf(mark);
  const [x0, y0, x1, y1] = bounds(points);
  const margin = inkStyle(mark).width / 2 + extra;
  if (x < x0 - margin || x > x1 + margin || y < y0 - margin || y > y1 + margin) return false;
  if (mark.tool === "Highlight") return true;
  let [ax, ay] = points[0]!;
  for (const [bx, by] of points) {
    const dx = bx - ax,
      dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(x - ax - dx * t, y - ay - dy * t) <= margin) return true;
    ax = bx;
    ay = by;
  }
  return false;
}
export type MarkHistory = { current: readonly Stroke[]; past: readonly Stroke[][]; future: readonly Stroke[][] };
export const emptyMarks: MarkHistory = { current: [], past: [], future: [] };
export function revise(history: MarkHistory, next: Stroke[] | "undo" | "redo"): MarkHistory {
  const { current, past, future } = history;
  if (next === "undo")
    return past.length ? { past: past.slice(0, -1), current: past.at(-1)!, future: [...future, current.slice()] } : history;
  if (next === "redo")
    return future.length ? { past: [...past, current.slice()], current: future.at(-1)!, future: future.slice(0, -1) } : history;
  return { past: [...past.slice(-63), current.slice()], current: next, future: [] };
}
/** The PDF.js 6 editor's serialized Ink and Highlight input. Both the
 * vector geometry and the appearance stream are written to the PDF. */
export function toAnnotation(mark: Stroke, types: { INK: number; HIGHLIGHT: number }, now: number) {
  if (!checked(mark)) throw new Error("Invalid annotation");
  const { color, width, alpha } = inkStyle(mark);
  const points = pathOf(mark);
  const [l, b, r, t] = bounds(points);
  const pad = width / 2;
  const base = {
    color: [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16)),
    opacity: alpha,
    pageIndex: mark.page - 1,
    rect: [l - pad, b - pad, r + pad, t + pad],
    rotation: 0,
    date: now,
  };
  if (mark.tool === "Highlight")
    return { ...base, annotationType: types.HIGHLIGHT, quadPoints: [l, t, r, t, l, b, r, b], outlines: [[l, b, l, t, r, t, r, b]] };
  // Each straight line uses a six-number segment with no control points.
  const lines = points.flatMap(([x, y]) => [NaN, NaN, NaN, NaN, x, y]);
  return { ...base, annotationType: types.INK, thickness: width, paths: { points: [points.flat()], lines: [lines] } };
}
