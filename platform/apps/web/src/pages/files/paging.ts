import { useLayoutEffect, useRef, useState } from "react";
import type { AdmetosClient, DriveAt } from "../../client/port";
import type { DriveFolderView } from "../../client/types";
import { useClient, useResource } from "../../lib/data";

export function joinPages(current: DriveFolderView, next: DriveFolderView): DriveFolderView {
  if (current.folder?.id !== next.folder?.id || current.cursor === next.cursor) throw new Error("Invalid next page");
  const seen = new Set(current.items.map((d) => d.id));
  return { ...current, items: current.items.concat(next.items.filter((d) => !seen.has(d.id))), cursor: next.cursor };
}

/** A refresh reads the same number of pages, including live permissions,
 * instead of dropping every row after the first page on a star or rename. */
export async function readPages(client: AdmetosClient, at: DriveAt, pages: number) {
  let page = await client.drive(at);
  for (let n = 1; n < pages && page.cursor; n++) page = joinPages(page, await client.drive({ ...at, cursor: page.cursor }));
  return page;
}

export function usePages(key: string, at: DriveAt) {
  const client = useClient();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [scope, setScope] = useState(key);
  if (scope !== key) {
    setScope(key);
    setError("");
    setLoading(false);
  }
  const state = useRef({ key, pages: 1, seq: 0 });
  useLayoutEffect(() => {
    state.current = { key, pages: 1, seq: 0 };
    return () => { state.current.seq++; };
  }, [key]);
  const resource = useResource(key, async (c) => {
    const current = state.current;
    current.seq++;
    return readPages(c, at, current.pages);
  });
  const more = async () => {
    const data = resource.data;
    if (loading || !data?.cursor || (data.folder?.id ?? null) !== (at.folder ?? null)) return;
    const current = state.current;
    const seq = current.seq;
    setError("");
    setLoading(true);
    try {
      const next = await client.drive({ ...at, cursor: data.cursor });
      if (current === state.current && current.seq === seq) {
        resource.set(joinPages(data, next));
        current.pages++;
      }
    } catch {
      if (current === state.current) setError("Couldn’t load more items. Try again.");
    } finally {
      if (state.current === current) setLoading(false);
    }
  };
  const collect = async (show = false) => {
    if (loading) return;
    const current = state.current;
    const seq = current.seq;
    const valid = () => current === state.current && current.seq === seq;
    setLoading(true);
    setError("");
    try {
      const snapshot = await collectPages(client, at, valid);
      if (show) {
        current.pages = snapshot.pages;
        resource.set(snapshot.data);
      }
      return snapshot.data.items;
    } catch {
      if (current === state.current) setError("Couldn’t confirm the full list. Refresh and try again.");
    } finally {
      if (state.current === current) setLoading(false);
    }
  };
  return { resource, more, collect, loading, error };
}

/** Snapshot every matching root before confirmation. Each read re-authorizes
 * the user. Never widen a destructive action to items arriving afterwards. */
export async function collectPages(client: AdmetosClient, at: DriveAt, valid: () => boolean = () => true) {
  let data = await client.drive(at);
  const seen = new Set(data.items.map((item) => item.id));
  const items = [...data.items];
  const cursors = new Set<string>();
  const total = data.total;
  let pages = 1;
  while (data.cursor) {
    if (cursors.has(data.cursor) || !valid()) throw new Error("Listing changed");
    cursors.add(data.cursor);
    data = await client.drive({ ...at, cursor: data.cursor });
    if (total !== data.total) throw new Error("Count changed");
    for (const item of data.items) {
      if (seen.has(item.id)) throw new Error("Item moved");
      seen.add(item.id);
      items.push(item);
    }
    pages++;
  }
  if (!valid() || (total != null && items.length !== total)) throw new Error("Listing changed");
  return { data: { ...data, items }, pages };
}
