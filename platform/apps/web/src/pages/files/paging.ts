import { useRef, useState } from "react";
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
  const state = useRef({ key, pages: 1, seq: 0 });
  if (state.current.key !== key) state.current = { key, pages: 1, seq: 0 };
  const current = state.current;
  const resource = useResource(key, async (c) => {
    current.seq++;
    return readPages(c, at, current.pages);
  });
  const more = async () => {
    const data = resource.data;
    if (loading || !data?.cursor || (data.folder?.id ?? null) !== (at.folder ?? null)) return;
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
      setLoading(false);
    }
  };
  return { resource, more, loading, error };
}
