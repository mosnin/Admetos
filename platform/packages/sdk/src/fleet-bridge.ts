import type { FleetWindow } from "@admetos/contracts";

type Profile = NonNullable<FleetWindow["groups"][number]["before"]>;

/** Internal nodes of the greatest common coarsening are exactly the
 * intersection of the two sets of internal nodes. Work on normalized layouts. */
export function bridgeProfile(before: Profile, after: Profile, intermediateRevision?: number): Profile | undefined {
  const old = before.layout, next = after.layout;
  const [low, high] = old.depth <= next.depth ? [old, next] : [next, old];
  const exceptions = new Set(high.splits);
  const splits = low.splits.filter((p) => p.length < high.depth || exceptions.has(p));
  // A coarsening with the same number of leaves is the same cut, even
  // when one layout represents a complete level using explicit splits.
  const cells = 2 ** low.depth + splits.length;
  const reusable = [high, low].find(p => 2 ** p.depth + p.splits.length === cells);
  const revision = reusable?.revision ?? intermediateRevision;
  if (revision === undefined || !Number.isSafeInteger(revision) ||
      (!reusable && (revision <= old.revision || revision >= next.revision))) return;
  const min = (k: keyof Profile["limits"]) => Math.min(before.limits[k], after.limits[k]);
  return {
    layout: reusable ? { ...reusable, splits: [...reusable.splits] } :
      { geometryVersion: 1, revision, depth: low.depth, splits },
    limits: { total: min("total"), perWorkspace: min("perWorkspace"), perCell: min("perCell") },
  };
}
