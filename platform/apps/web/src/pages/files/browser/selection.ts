/** Selection follows stable item IDs. A reviewed snapshot is the only
 * source of off-page rows. It belongs to one directory revision. */
type Row = { id: string };
export interface Selection<T extends Row> {
  ids: Set<string>;
  anchor?: string;
  independent?: ReadonlySet<string>;
  snapshot?: { entries: T[]; tick: number };
}

export function clearSelection<T extends Row>(): Selection<T> {
  return { ids: new Set() };
}

export function currentSelection<T extends Row>(state: Selection<T>, tick: number): Selection<T> {
  return state.snapshot && state.snapshot.tick !== tick ? clearSelection<T>() : state;
}

export function replaceSelection<T extends Row>(entries: T[], tick?: number): Selection<T> {
  return {
    ids: new Set(entries.map(({ id }) => id)),
    snapshot: tick === undefined ? undefined : { entries, tick },
  };
}

/** Prefer refreshed metadata for visible rows. A new arrival never joins
 * a previous "select all" decision. Preserve server order off the page. */
export function selectedItems<T extends Row>({ ids, snapshot }: Selection<T>, shown: T[]): T[] {
  const selected = shown.filter((item) => ids.has(item.id));
  if (!snapshot) return selected;
  const loaded = new Set(shown.map((row) => row.id));
  return [...selected, ...snapshot.entries.filter((row) => !loaded.has(row.id) && ids.has(row.id))];
}

export function isComplete<T extends Row>(state: Selection<T>, shown: T[], more: boolean, total?: number) {
  return (
    shown.length > 0 &&
    state.ids.size > 0 &&
    shown.every((row) => state.ids.has(row.id)) &&
    (!more || (!!state.snapshot && state.ids.size === total))
  );
}

export function moveAnchor<T extends Row>(state: Selection<T>, id?: string): Selection<T> {
  return { ids: state.ids, snapshot: state.snapshot, anchor: id };
}

export function boxSelection<T extends Row>(state: Selection<T>, ids: Set<string>, keep: boolean, anchor?: string): Selection<T> {
  if (!ids.size) return clearSelection<T>();
  return { ids, snapshot: keep ? state.snapshot : undefined, anchor };
}

type Gesture = { range?: boolean; single?: boolean; origin?: string };
export function toggleItem<T extends Row>(state: Selection<T>, shown: T[], id: string, gesture: Gesture = {}): Selection<T> {
  const target = shown.findIndex((item) => item.id === id);
  if (target < 0) return state;
  if (gesture.single) return state.ids.has(id) ? clearSelection<T>() : { ids: new Set([id]), anchor: id };

  const current = new Set(selectedItems(state, shown).map((row) => row.id));
  if (gesture.range) {
    const previous = shown.findIndex((row) => row.id === state.anchor);
    const start = previous >= 0 ? previous : shown.findIndex((row) => row.id === gesture.origin);
    if (start >= 0) {
      // Start from the independent picks each time. Shrinking or reversing
      // the range releases its old tail without erasing earlier choices.
      const independent = previous >= 0 && state.independent ? state.independent : current;
      const ids = new Set(independent);
      for (let i = Math.min(start, target); i <= Math.max(start, target); i++) ids.add(shown[i]!.id);
      return { ids, independent, anchor: shown[start]!.id, snapshot: state.snapshot };
    }
  }
  if (!current.delete(id)) current.add(id);
  return { ids: current, anchor: id, snapshot: state.snapshot };
}
