// Stable palette lookup for older identity fixtures. Avatars use Orbit.
import { ORB_PALETTE, type OrbSwatch, orbIdentity } from "../../../../../src/components/orb/palette";

export const LIVE_MIN_SIZE = 64;
export const MAX_LIVE = 4;
export function agentSwatch(seed: string, color?: string | null): OrbSwatch {
  const chosen = color ? ORB_PALETTE.find((s) => s.name === color) : undefined;
  return chosen ?? orbIdentity(seed).swatch;
}
