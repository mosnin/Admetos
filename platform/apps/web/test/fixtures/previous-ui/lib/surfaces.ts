// How the two layered surfaces arrive: the centred dialog (Modal in components/ui.tsx) and the right-side sheet
// (components/sheet.tsx). Both are native <dialog>s animated in CSS (styles.css, "Modal open/close", and the
// sheet's classes), which read the custom properties below; <TunedTokens /> writes them onto :root and
// styles.css holds the same values for first paint (test/tuning.test.ts keeps the two equal). Curves come from
// the motion vocabulary (lib/ease.ts).
import type { DialConfig } from "dialkit/store";
import { useDialKit } from "./tuning/stand-in";

export const SURFACES = {
  modal: {
    // Scale a dialog grows from. Smaller reads as a zoom, larger as a fade.
    from: [0.96, 0.9, 1, 0.005],
    // Open and close, in ms. Under 300 (STANDARD, motion); closing is quicker, as every exit is.
    open: [250, 120, 300, 10],
    close: [200, 100, 300, 10],
    // The scrim behind it: how dark (%) and how soft (px).
    scrim: [32, 0, 60, 1],
    blur: [2, 0, 8, 0.5],
  },
  sheet: {
    // How far it travels in from the right edge, in px.
    offset: [24, 0, 64, 1],
    open: [250, 120, 300, 10],
    close: [200, 100, 300, 10],
    scrim: [20, 0, 60, 1],
  },
} satisfies DialConfig;

type Surfaces = { modal: { from: number; open: number; close: number; scrim: number; blur: number }; sheet: { offset: number; open: number; close: number; scrim: number } };

export function useSurfaces(): Surfaces {
  return useDialKit("Modal and sheet", SURFACES, { id: "surfaces" });
}

export function surfaceVars(s: Surfaces): Record<string, string> {
  return {
    "--modal-from": String(s.modal.from),
    "--modal-open": `${Math.round(s.modal.open)}ms`,
    "--modal-close": `${Math.round(s.modal.close)}ms`,
    "--modal-scrim": `${s.modal.scrim}%`,
    "--modal-blur": `${s.modal.blur}px`,
    "--sheet-offset": `${s.sheet.offset}px`,
    "--sheet-open": `${Math.round(s.sheet.open)}ms`,
    "--sheet-close": `${Math.round(s.sheet.close)}ms`,
    "--sheet-scrim": `${s.sheet.scrim}%`,
  };
}
