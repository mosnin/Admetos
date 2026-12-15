/**
 * Whether the post-sign-in preloader is on screen. Ported from Podium's components/preloader/veil.ts (our own
 * code). Dialogs open in the browser's top layer, which sits above any z-index, so a dialog that opens while
 * the preloader plays would cover it. Modal waits on this instead and opens once the preloader has gone.
 */
import { useSyncExternalStore } from "react";

let veiled = false;
const listeners = new Set<() => void>();

export function setVeiled(v: boolean): void {
  if (veiled === v) return;
  veiled = v;
  for (const l of listeners) l();
}

export function useVeiled(): boolean {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => veiled,
    () => false, // server render and tests: nothing is veiled
  );
}
