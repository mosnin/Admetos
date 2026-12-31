type Point = { top: number; left: number };

/** Locate the adjacent visual row first, then its nearest column. Permit
 * subpixel layout differences. Read only as far as the next row's end. */
export function adjacentRow(count: number, from: number, step: 1 | -1, point: (i: number) => Point): number {
  if (from < 0 || from >= count) return -1;
  const origin = point(from);
  let nearest = -1;
  let top: number | undefined;
  let distance = Infinity;
  for (let i = from + step; i >= 0 && i < count; i += step) {
    const next = point(i);
    if ((next.top - origin.top) * step < 2) continue;
    top ??= next.top;
    if (Math.abs(next.top - top) >= 2) break;
    const dx = Math.abs(next.left - origin.left);
    if (dx < distance) {
      nearest = i;
      distance = dx;
    }
  }
  return nearest;
}

/** Search after the current row, then wrap. Repeated letters can cycle
 * matches, while an actual repeated-letter prefix still takes priority. */
export function nextMatch(count: number, from: number, prefix: string, name: (i: number) => string) {
  if (!prefix) return -1;
  const cycle = prefix.length > 1 && [...prefix].every((letter) => letter === prefix[0]);
  let fallback = -1;
  for (let k = 1; k <= count; k++) {
    const index = (from + k) % count;
    const title = name(index).toLocaleLowerCase();
    if (title.startsWith(prefix)) return index;
    if (cycle && fallback < 0 && title.startsWith(prefix[0]!)) fallback = index;
  }
  return fallback;
}
