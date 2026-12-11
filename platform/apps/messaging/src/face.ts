/**
 * An agent's face as a still picture (ADR 0066), for where a live orb cannot
 * be drawn: the icon next to an agent's messages in Slack.
 *
 * It is the painted face of `AgentFace` (apps/web/src/components/orb): the
 * body a radial gradient from the swatch's light stop to its colour, two
 * capsule eyes in the face's ink, at rest. The palette and the seed hash are
 * copied unchanged from `apps/web/src/components/orb/palette.ts`, which is the
 * one place agent colours are defined; a test holds the copy to it.
 *
 * Deterministic: the same agent id and colour give the same pixels on every
 * runtime. No secrets, no lookups, nothing stored.
 */

export type FaceSwatch = { readonly name: string; readonly a: string; readonly b: string; readonly c: string };

/** Copied unchanged from palette.ts. Never re-order or edit an entry. */
export const ORB_PALETTE: readonly FaceSwatch[] = [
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

/** FNV-1a, 32-bit, as in palette.ts. */
export function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function isFaceColor(color: unknown): color is string {
  return typeof color === "string" && ORB_PALETTE.some((s) => s.name === color);
}

/** The swatch an agent wears: its chosen one when valid, else its seed's (as `agentSwatch` in the web app). */
export function faceSwatch(seed: string, color?: string | null): FaceSwatch {
  const chosen = color ? ORB_PALETTE.find((s) => s.name === color) : undefined;
  return chosen ?? ORB_PALETTE[hashSeed(seed || "agent") % ORB_PALETTE.length]!;
}

/** The face's ink, oklch(24% 0.03 280) in sRGB. */
const FEATURE = "#1C1E2D";
/** Pixels on a side: what Slack shows at 36 to 72 points, sharp at 2x. */
export const FACE_SIZE = 192;
/** Samples per pixel on a side, for smooth edges. */
const SS = 4;

// The face's geometry, in its 100-unit viewBox (ai-orb-face.tsx).
const BODY = { cx: 50, cy: 50, r: 48 };
const EYES = [
  { x: 50 - 16 - 5.5, y: 44, w: 11, h: 26, r: 5.5 },
  { x: 50 + 16 - 5.5, y: 44, w: 11, h: 26, r: 5.5 },
];
// `radial-gradient(circle at 34% 30%, c, a 72%)` over the body's box: farthest-corner extent.
const BOX = { x: BODY.cx - BODY.r, size: BODY.r * 2 };
const GRAD = { cx: BOX.x + 0.34 * BOX.size, cy: BOX.x + 0.3 * BOX.size, r: Math.hypot(0.66, 0.7) * BOX.size, stop: 0.72 };

const rgb = (hex: string): [number, number, number] => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

function inCapsule(x: number, y: number, e: (typeof EYES)[number]): boolean {
  const qx = Math.max(e.x + e.r - x, 0, x - (e.x + e.w - e.r));
  const qy = Math.max(e.y + e.r - y, 0, y - (e.y + e.h - e.r));
  return qx * qx + qy * qy <= e.r * e.r;
}

/** The face as RGBA pixels, `size` on a side, transparent outside the body. */
export function facePixels(swatch: FaceSwatch, size = FACE_SIZE): Uint8Array {
  const light = rgb(swatch.c);
  const body = rgb(swatch.a);
  const ink = rgb(FEATURE);
  const out = new Uint8Array(size * size * 4);
  const unit = 100 / size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let cover = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const x = (px + (sx + 0.5) / SS) * unit;
          const y = (py + (sy + 0.5) / SS) * unit;
          if ((x - BODY.cx) ** 2 + (y - BODY.cy) ** 2 > BODY.r ** 2) continue;
          cover++;
          let col: [number, number, number];
          if (EYES.some((e) => inCapsule(x, y, e))) col = ink;
          else {
            const t = Math.min(Math.hypot(x - GRAD.cx, y - GRAD.cy) / GRAD.r / GRAD.stop, 1);
            col = [light[0] + (body[0] - light[0]) * t, light[1] + (body[1] - light[1]) * t, light[2] + (body[2] - light[2]) * t];
          }
          r += col[0];
          g += col[1];
          b += col[2];
        }
      }
      if (!cover) continue;
      const i = (py * size + px) * 4;
      out[i] = Math.round(r / cover);
      out[i + 1] = Math.round(g / cover);
      out[i + 2] = Math.round(b / cover);
      out[i + 3] = Math.round((cover / (SS * SS)) * 255);
    }
  }
  return out;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  const typed = out.subarray(4, 8 + data.length);
  typed.set(new TextEncoder().encode(type));
  typed.set(data, 4);
  view.setUint32(8 + data.length, crc32(typed));
  return out;
}

async function deflate(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** RGBA pixels as a PNG (8-bit, colour type 6, no filtering). */
export async function encodePng(pixels: Uint8Array, size: number): Promise<Uint8Array> {
  const raw = new Uint8Array(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) raw.set(pixels.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, size);
  v.setUint32(4, size);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** The same face as SVG, for anything that draws vectors. */
export function faceSvg(swatch: FaceSwatch): string {
  const eyes = EYES.map((e) => `<rect x="${e.x}" y="${e.y}" width="${e.w}" height="${e.h}" rx="${e.r}" fill="${FEATURE}"/>`).join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${FACE_SIZE}" height="${FACE_SIZE}">` +
    `<defs><radialGradient id="b" gradientUnits="userSpaceOnUse" cx="${GRAD.cx}" cy="${GRAD.cy}" r="${GRAD.r}">` +
    `<stop offset="0" stop-color="${swatch.c}"/><stop offset="${GRAD.stop}" stop-color="${swatch.a}"/></radialGradient></defs>` +
    `<circle cx="${BODY.cx}" cy="${BODY.cy}" r="${BODY.r}" fill="url(#b)"/>${eyes}</svg>`
  );
}

// Twelve swatches: each picture is made once per isolate.
const pngs = new Map<string, Promise<Uint8Array>>();
export function facePng(swatch: FaceSwatch): Promise<Uint8Array> {
  let p = pngs.get(swatch.name);
  if (!p) {
    p = encodePng(facePixels(swatch), FACE_SIZE);
    pngs.set(swatch.name, p);
    p.catch(() => pngs.delete(swatch.name));
  }
  return p;
}

/** Where an agent's face is served: `<base>/v1/faces/<agent>.png`, with `?color=` only when one was chosen. */
export function faceUrl(base: string, agentId: string, color?: string | null): string {
  const q = isFaceColor(color) ? `?color=${color}` : "";
  return `${base.replace(/\/+$/, "")}/v1/faces/${encodeURIComponent(agentId)}.png${q}`;
}
