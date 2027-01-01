// The motion vocabulary: the app's curves and the durations they travel with, one source for CSS and JS.
// styles.css carries the same values as the first-paint fallback (test/tuning.test.ts keeps the two equal);
// <TunedTokens /> writes these onto :root, so what is declared here is what runs.
//
// One ease-out, deliberately. The app had two: Podium's (0.22, 1, 0.36, 1) on every surface and an expo
// (0.16, 1, 0.3, 1) on the preloader alone. The preloader now takes the shared curve, so "ease-out" means
// one thing everywhere. The strong curve is a separate word, not a variant: presses and pops.
import type { DialConfig } from "dialkit/store";
import { useDialKit } from "./tuning/stand-in";

export type Bezier = [number, number, number, number];

export const MOTION = {
  // Enter, open, move. Its duration is --duration-fast (menus, segmented controls, toasts' pop).
  easeOut: { type: "easing", duration: 0.25, ease: [0.22, 1, 0.36, 1] },
  // Presses and pops. Its duration is --duration-press.
  easeOutStrong: { type: "easing", duration: 0.12, ease: [0.23, 1, 0.32, 1] },
  // Leaving: quicker than arriving. A step on its way out, a lid closing. JS only, so no custom property.
  easeIn: { type: "easing", duration: 0.18, ease: [0.4, 0, 1, 1] },
  // Colour and fill changes, in ms.
  quick: [150, 80, 300, 10],
  // Toasts and the progress bar, in ms.
  medium: [350, 200, 600, 10],
  // Entrances and the check, in ms.
  slow: [500, 250, 800, 10],
} satisfies DialConfig;

type Easing = { duration: number; ease: Bezier };
export type Motion = { easeOut: Easing; easeOutStrong: Easing; easeIn: Easing; quick: number; medium: number; slow: number };

/** The vocabulary as it stands (tuned in development, the declared values everywhere else). */
export function useMotion(): Motion {
  const m = useDialKit("Motion", MOTION, { id: "motion" });
  return { easeOut: easing(m.easeOut, MOTION.easeOut), easeOutStrong: easing(m.easeOutStrong, MOTION.easeOutStrong), easeIn: easing(m.easeIn, MOTION.easeIn), quick: m.quick, medium: m.medium, slow: m.slow };
}

/** A tuned transition read as an easing. The panel can switch a curve to a spring; the curve then stays as declared. */
function easing(t: unknown, fallback: { duration: number; ease: readonly number[] }): Easing {
  const v = t as { type?: string; duration?: number; ease?: number[] };
  const source = v.type === "easing" && v.ease?.length === 4 && typeof v.duration === "number" ? v : fallback;
  return { duration: source.duration!, ease: [...source.ease!] as Bezier };
}

export const bezier = (b: readonly number[]) => `cubic-bezier(${b.join(", ")})`;
const ms = (n: number) => `${Math.round(n)}ms`;

/** The custom properties the vocabulary owns. */
export function motionVars(m: Motion): Record<string, string> {
  return {
    "--ease-out": bezier(m.easeOut.ease),
    "--duration-fast": ms(m.easeOut.duration * 1000),
    "--ease-out-strong": bezier(m.easeOutStrong.ease),
    "--duration-press": ms(m.easeOutStrong.duration * 1000),
    "--duration-quick": ms(m.quick),
    "--duration-medium": ms(m.medium),
    "--duration-slow": ms(m.slow),
  };
}
