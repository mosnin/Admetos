/**
 * Agent orb identity: the curated palette and the seed hash.
 *
 * Shared verbatim by the web orb (AgentOrb.tsx, agent-orb.vanilla.ts) and the
 * Expo orb (AgentOrb.native.tsx). An agent's colours are ecosystem identity,
 * not product branding: the same seed must produce the same orb in every
 * Admetos product, so this file is the one place agent colours live and it is
 * copied unchanged into every repo. Never re-order or edit an entry; that
 * would repaint every existing agent. Add entries only at the end, and only
 * with a version bump in the README.
 *
 * Seed rule: the Admetos agent id (`agt_...`) when the agent has one,
 * otherwise the product's own local agent id. See `orbSeed`.
 */

export type OrbSwatch = {
  /** Stable name, for docs and tests only. Never shown in UI. */
  readonly name: string;
  /** First gradient stop: the orb's dominant colour. */
  readonly a: string;
  /** Second gradient stop: the colour it drifts toward. */
  readonly b: string;
  /** Third stop: a light, high-key tint that carries the inner light. */
  readonly c: string;
};

/** Twelve gradient pairs (plus a light third stop), spread around the hue wheel. */
export const ORB_PALETTE: readonly OrbSwatch[] = [
  { name: "iris", a: "#6E5BFF", b: "#36B5FF", c: "#C9C2FF" },
  { name: "lagoon", a: "#00B39A", b: "#2468FF", c: "#9DF5E4" },
  { name: "ember", a: "#FF6B3D", b: "#E8255C", c: "#FFC9A8" },
  { name: "dawn", a: "#FF9F5A", b: "#F2558F", c: "#FFE0B8" },
  { name: "citrus", a: "#FFB524", b: "#FF6A3D", c: "#FFF0A8" },
  { name: "mint", a: "#2FD8A6", b: "#1A8FE0", c: "#C4FFE9" },
  { name: "orchid", a: "#B45CFF", b: "#FF5C9E", c: "#EDC7FF" },
  { name: "glacier", a: "#5FC8FF", b: "#4F5BFF", c: "#D6F2FF" },
  { name: "moss", a: "#8EDB3A", b: "#14A37F", c: "#E2FFB8" },
  { name: "indigo", a: "#4A5BFF", b: "#8A2BE2", c: "#B9C3FF" },
  { name: "rose", a: "#FF8A80", b: "#C63DFF", c: "#FFD6D0" },
  { name: "tide", a: "#13C4D9", b: "#6A4DFF", c: "#BDF6FF" },
] as const;

/** FNV-1a, 32-bit. Small, fast, and identical on every JS runtime. */
export function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export type OrbIdentity = {
  readonly swatch: OrbSwatch;
  /** Index into ORB_PALETTE. */
  readonly index: number;
  /** Resting angle of the gradient, so still orbs (paused, reduced motion) differ. */
  readonly angle: number;
  /** Phase offset in seconds, so a grid of orbs never drifts in lockstep. */
  readonly phase: number;
  /** Interval for the optional idle blink, 6 to 12 s. */
  readonly blinkEvery: number;
};

/** Everything an orb derives from its seed. Pure and deterministic. */
export function orbIdentity(seed: string): OrbIdentity {
  const h = hashSeed(seed || "agent");
  const index = h % ORB_PALETTE.length;
  // Use bits above the palette index so the extras do not correlate with colour.
  const angle = ((h >>> 8) % 360) | 0;
  const phase = ((h >>> 16) % 1000) / 1000;
  const blinkEvery = 6 + ((h >>> 20) % 61) / 10; // 6.0 .. 12.0 s
  return { swatch: ORB_PALETTE[index]!, index, angle, phase, blinkEvery };
}

/**
 * Pick the seed for an agent. Pass the Admetos agent id when the agent has one
 * (products store it as e.g. `agents.admetosAgentId`), so the agent looks the
 * same in every product; otherwise the product's local id.
 */
export function orbSeed(agent: {
  admetosAgentId?: string | null;
  id: string;
}): string {
  const global = agent.admetosAgentId?.trim();
  return global ? global : agent.id;
}

export const ORB_SIZES = [16, 20, 24, 32, 40, 64, 96] as const;
export type OrbSize = (typeof ORB_SIZES)[number];

export type OrbState = "working" | "idle" | "paused" | "offline";

/** At 16 and 20 px the eyes are dropped: only the orb remains. */
export function orbHasEyes(size: number): boolean {
  return size > 20;
}
