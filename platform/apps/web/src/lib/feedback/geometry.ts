import type { Rect } from "distortion-waves";

export function positionOf(el: Element): string {
  const b = el.getBoundingClientRect();
  return [b.left/innerWidth, b.top/innerHeight, b.width/innerWidth, b.height/innerHeight]
    .map(v => Math.round(Math.max(0, Math.min(1, v)) * 1000)).join(",");
}

export function place(value: string, width: number, height: number): Rect | null {
  if (!/^\d{1,4}(?:,\d{1,4}){3}$/.test(value)) return null;
  const [x,y,w,h] = value.split(",").map(Number) as [number,number,number,number];
  if (!w || !h || x + w > 1002 || y + h > 1002 || width <= 0 || height <= 0) return null;
  return { x:x*width/1000, y:y*height/1000, w:w*width/1000, h:h*height/1000 };
}

export function direction(source: Rect, width: number, height: number) {
  if (source.y + source.h/2 >= height*.62) return "vertical";
  if (source.x + source.w/2 < width*.24) return "horizontal";
  return "center";
}

export function motionAllowed() {
  return !document.hidden && typeof matchMedia === "function" && !matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Ask the browser before mounting an overlay or taking any DOM snapshots.
export function canRenderWave(canvas: HTMLCanvasElement): boolean {
  try {
    const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: true });
    if (!gl) return false;
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return true;
  } catch {
    return false;
  }
}
