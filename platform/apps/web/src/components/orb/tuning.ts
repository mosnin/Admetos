// The agent face's material and life, live-tunable in development (lib/tuning). Admetos's own file beside the
// vendored Smooth UI pieces: orb.tsx reads ORB over its library defaults, ai-orb-face.tsx reads FACE.
// Colour is never here: ORB_PALETTE (palette.ts) is ecosystem identity and is read-only.
import { type DialConfig, useDialKit } from "../../lib/tuning";

/** The shader body (faces 64px and up). Each value starts at orb.tsx's DEFAULTS. */
export const ORB = {
  // Fresnel edge: what reads as glass.
  rim: [1.3, 0, 3, 0.05],
  // The highlight.
  specular: [0.2, 0, 1, 0.01],
  // Light scattered inside, away from the highlight.
  inner: [0.38, 0, 1, 0.01],
  // Colour fringe at the edge.
  aberration: [0.8, 0, 2, 0.05],
  // How far the surface bends the marbling.
  refraction: [0.25, 0, 1, 0.01],
  // Film grain, which also hides banding.
  grain: [0.6, 0, 1.5, 0.05],
  // Where the light comes from (x, y; -1 is left and top).
  lightX: [-0.6, -1, 1, 0.05],
  lightY: [-1, -1, 1, 0.05],
  // Seconds for one seamless loop of the interior.
  loop: [7, 3, 16, 0.5],
} satisfies DialConfig;

/** The character: where it looks, how it blinks, how its expression changes. */
export const FACE = {
  // The pupils following the pointer.
  gaze: { type: "spring", stiffness: 220, damping: 26 },
  // An expression change (state to state), as a spring: bounce and seconds.
  expression: { bounce: [0.1, 0, 0.4, 0.01], duration: [0.25, 0.1, 0.6, 0.01] },
  blink: {
    // Lids snap shut and ease back open, in seconds; the curves are the shared ease-in and strong ease-out.
    close: [0.07, 0.03, 0.2, 0.005],
    open: [0.16, 0.06, 0.4, 0.01],
    // A blink every this many ms, plus up to `jitter` ms more, so it never reads as a metronome.
    every: [3200, 1500, 8000, 100],
    jitter: [2600, 0, 6000, 100],
  },
} satisfies DialConfig;

export function useOrbTuning() {
  return useDialKit("Agent orb", ORB, { id: "orb" });
}

export type GazeSpring = { stiffness?: number; damping?: number; mass?: number; visualDuration?: number; bounce?: number };

export function useFaceTuning() {
  const f = useDialKit("Agent face", FACE, { id: "orb-face" });
  // The panel can switch the gaze to a time-based spring; both shapes are what motion's useSpring takes.
  const { type: _type, ...gaze } = f.gaze as GazeSpring & { type?: string };
  return { ...f, gaze };
}
