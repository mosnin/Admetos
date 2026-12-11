// The post-sign-in preloader, ported from Podium's components/preloader (our own code). Plays once per
// sign-in, over the dashboard, which renders and loads underneath the whole time:
//   1. the Admetos mark settles in alone while its fill moves through the mark's colours (1.1 s)
//   2. it eases up and scales to 0.92 while the workspace's name fades in below it (0.7 s)
//   3. both fade into the dashboard together (0.4 s)
// If the dashboard is not `ready` when step 2 ends it holds, breathing slowly, for up to 6 s, then fades.
// Reduced motion: the final stack, static, then one 300 ms fade. Colours are tokens (--brand-*).
import { type CSSProperties, useEffect, useState } from "react";
import { clearPreloaderFlag } from "./flag";

type Phase = "logo" | "lockup" | "hold" | "out" | "done";

const LOGO_MS = 1100;
const CROSSFADE_MS = 700;
const OUT_MS = 400;
const HOLD_MAX_MS = 6000;
const REDUCED_MIN_MS = 700;
const REDUCED_OUT_MS = 300;

const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function PostSignInPreloader({ play, ready = true, name, onDone }: { play: boolean; ready?: boolean; name: string; onDone?: () => void }) {
  const [phase, setPhase] = useState<Phase>(play ? "logo" : "done");
  const [reduced] = useState(reducedMotion);
  const [holdTimedOut, setHoldTimedOut] = useState(false);

  useEffect(() => {
    if (play) clearPreloaderFlag();
  }, [play]);

  useEffect(() => {
    if (phase === "logo") {
      const t = setTimeout(() => setPhase("lockup"), reduced ? REDUCED_MIN_MS : LOGO_MS);
      return () => clearTimeout(t);
    }
    if (phase === "lockup") {
      const t = setTimeout(() => setPhase("hold"), reduced ? 0 : CROSSFADE_MS);
      return () => clearTimeout(t);
    }
    if (phase === "out") {
      const t = setTimeout(() => setPhase("done"), reduced ? REDUCED_OUT_MS : OUT_MS);
      return () => clearTimeout(t);
    }
  }, [phase, reduced]);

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
    <div className="pl" data-phase={phase} data-reduced={reduced || undefined} role="status" aria-label={`Opening ${name}`}>
      <div className="pl-stage" aria-hidden="true">
        <div className="pl-logo" style={{ "--pl-logo-mask": `url("/brand-mark-96.png")` } as CSSProperties}>
          <img className="pl-mark-img" src="/brand-mark-96.png" alt="" width={64} height={64} decoding="async" />
          <div className="pl-logo-fill" />
        </div>
        <div className="pl-lockup">
          <span className="pl-name">{name}</span>
        </div>
      </div>
    </div>
  );
}
