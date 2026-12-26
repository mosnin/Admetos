import { HOME_BITS, MAX_CELL_SPLITS, type PlacementLayout } from "@admetos/contracts/placement";
import { geometry, type Geometry } from "./geometry.js";

/** Encode complete levels implicitly while preserving exactly the requested cut. */
export function refinement(layout: PlacementLayout, additional: readonly string[]): Geometry | undefined {
  const all = [...layout.splits, ...additional];
  const counts = new Uint32Array(HOME_BITS);
  for (const p of all) counts[p.length] = counts[p.length]! + 1;
  let depth = layout.depth;
  while (depth < HOME_BITS && counts[depth] === 2 ** depth) depth++;
  const splits = all.filter((p) => p.length >= depth);
  if (splits.length > MAX_CELL_SPLITS || layout.revision === Number.MAX_SAFE_INTEGER) return;
  return geometry({ geometryVersion: 1, revision: layout.revision + 1, depth, splits });
}
