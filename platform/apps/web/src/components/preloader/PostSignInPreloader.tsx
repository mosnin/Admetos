// The post-sign-in preloader, ported from Podium's components/preloader (our own code). Plays once per
// sign-in, over the dashboard, which renders and loads underneath the whole time:
//   1. the Admetos mark settles in alone while its fill moves through the mark's colours (1.1 s)
//   2. it eases up and scales to 0.92 while the workspace's name fades in below it (0.7 s)
//   3. both fade into the dashboard together (0.4 s)
// If the dashboard is not `ready` when step 2 ends it holds, breathing slowly, for up to 6 s, then fades.
// Reduced motion: the final stack, static, then one 300 ms fade. Colours are tokens (--brand-*).
// The choreography's timings are PRELOADER below, live-tunable in development (lib/tuning), where Replay plays
// it again over the current screen.
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { type DialConfig, useDialKit } from "../../lib/tuning";
import { clearPreloaderFlag } from "./flag";

type Phase = "logo" | "lockup" | "hold" | "out" | "done";

/** The sequence, in ms. Durations of CSS motion arrive as --pl-* custom properties (styles/preloader.css). */
export const PRELOADER = {
  // 1. The mark alone.
  logo: [1100, 600, 1800, 10],
  // How the mark arrives inside step 1: from a blur and 0.88 scale.
  settle: [760, 300, 1200, 10],
  // The band of light crossing the mark inside step 1.
  sweep: [1100, 500, 1800, 10],
  // 2. Mark rises, the workspace's name fades in.
  lockup: [700, 300, 1200, 10],
  // 3. Both fade into the dashboard.
  out: [400, 200, 800, 10],
  replay: { type: "action", label: "Replay" },
} satisfies DialConfig;

export type PreloaderTiming = { logo: number; settle: number; sweep: number; lockup: number; out: number };

/** The preloader's timings; `replay` (development only) plays it again. Call it where the preloader is mounted. */
export function usePreloaderTiming(replay: () => void): PreloaderTiming {
  const ref = useRef(replay);
  ref.current = replay;
  const t = useDialKit("Preloader", PRELOADER, { id: "preloader", onAction: (path: string) => path === "replay" && ref.current() });
  return { logo: t.logo, settle: t.settle, sweep: t.sweep, lockup: t.lockup, out: t.out };
}

const HOLD_MAX_MS = 6000;
const REDUCED_MIN_MS = 700;
const REDUCED_OUT_MS = 300;

const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function PostSignInPreloader({ play, ready = true, name, onDone, timing }: { play: boolean; ready?: boolean; name: string; onDone?: () => void; timing: PreloaderTiming }) {
  const [phase, setPhase] = useState<Phase>(play ? "logo" : "done");
  const [reduced] = useState(reducedMotion);
  const [holdTimedOut, setHoldTimedOut] = useState(false);

  useEffect(() => {
    if (play) clearPreloaderFlag();
  }, [play]);

  useEffect(() => {
    if (phase === "logo") {
      const t = setTimeout(() => setPhase("lockup"), reduced ? REDUCED_MIN_MS : timing.logo);
      return () => clearTimeout(t);
    }
    if (phase === "lockup") {
      const t = setTimeout(() => setPhase("hold"), reduced ? 0 : timing.lockup);
      return () => clearTimeout(t);
    }
    if (phase === "out") {
      const t = setTimeout(() => setPhase("done"), reduced ? REDUCED_OUT_MS : timing.out);
      return () => clearTimeout(t);
    }
  }, [phase, reduced, timing.logo, timing.lockup, timing.out]);

  useEffect(() => {
    if (phase !== "hold") return;
    const t = setTimeout(() => setHoldTimedOut(true), HOLD_MAX_MS);
    return () => clearTimeout(t);
  }, [phase]);
  useEffect(() => {
    if (phase === "hold" && (ready || holdTimedOut)) setPhase("out");
  }, [phase, ready, holdTimedOut]);
  useEffect(() => {
    if (phase === "done" && play) onDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  if (phase === "done") return null;
  return (
    <div
      className="pl"
      data-phase={phase}
      data-reduced={reduced || undefined}
      role="status"
      aria-label={`Opening ${name}`}
      style={{ "--pl-settle": `${timing.settle}ms`, "--pl-sweep": `${timing.sweep}ms`, "--pl-lockup": `${timing.lockup}ms`, "--pl-out": `${timing.out}ms` } as CSSProperties}
    >
      <div className="pl-stage" aria-hidden="true">
        <div className="pl-logo">
          <img className="pl-mark-img" src={import.meta.env.BASE_URL + "brand-mark-96.png"} alt="" width={64} height={64} decoding="async" />
          <div className="pl-logo-fill" />
        </div>
        <div className="pl-lockup">
          <span className="pl-name">{name}</span>
        </div>
      </div>
    </div>
  );
}
