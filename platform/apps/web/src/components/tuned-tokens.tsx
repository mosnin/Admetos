// Writes the motion vocabulary (lib/ease.ts) and the surface entries (lib/surfaces.ts) onto :root, so the CSS
// that reads them runs on what the TypeScript declares. In development a value moves as its control is dragged;
// everywhere else this runs once with the declared values, which styles.css already holds for first paint.
import { useLayoutEffect } from "react";
import { motionVars, useMotion } from "../lib/ease";
import { surfaceVars, useSurfaces } from "../lib/surfaces";

export function TunedTokens() {
  const motion = useMotion();
  const surfaces = useSurfaces();
  const vars = { ...motionVars(motion), ...surfaceVars(surfaces) };
  const key = JSON.stringify(vars);
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return null;
}
