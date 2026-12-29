import * as v from "valibot";
import { boundedList, colorHex, fields, whole as pixel, xmlText as text } from "../office-fields";
import { validPicture } from "../native-picture";

export const PPT_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const W = 1280,
  H = 720,
  slideLimit = 60,
  layerLimit = 40;
export const themes = {
  Canvas: { paper: "#ffffff", ink: "#1a253b", sub: "#52637e", accent: "#3e57cd", soft: "#e1eaff" },
  Grove: { paper: "#f8f6ec", ink: "#1e463b", sub: "#466959", accent: "#cb4916", soft: "#dbe8d5" },
  Marine: { paper: "#102538", ink: "#f4f8ff", sub: "#bed3e2", accent: "#54e3cc", soft: "#203c54" },
  Berry: { paper: "#391635", ink: "#fff3ff", sub: "#e6c5df", accent: "#ff987d", soft: "#572e50" },
  Sand: { paper: "#faf3e8", ink: "#31291f", sub: "#796651", accent: "#9f3729", soft: "#ebdaca" },
};
export type Theme = keyof typeof themes;
export const fonts = ["Calibri", "Arial", "Georgia", "Courier New"] as const;
export const layouts = {
  cover: "Title slide",
  story: "Title and text",
  numbers: "Key figure",
  columns: "Comparison",
  statement: "Quote",
  blank: "Blank slide",
};
export type Layout = keyof typeof layouts;
const paint = v.union([v.picklist(["paper", "ink", "sub", "accent", "soft"]), colorHex]);
export type Paint = v.InferOutput<typeof paint>;
export function color(t: Theme, s: Paint) {
  return s.startsWith("#") ? s : themes[t][s as keyof typeof themes.Canvas];
}
const area = { x: pixel(0, W - 1), y: pixel(0, H - 1), w: pixel(4, W), h: pixel(4, H) };
const layer = v.pipe(
  v.union([
    fields({
      ...area,
      kind: v.literal("text"),
      text: text(2000),
      size: pixel(11, 156),
      font: v.picklist(fonts),
      align: v.picklist(["left", "center", "right"]),
      bold: v.boolean(),
      italic: v.boolean(),
      color: paint,
      placeholder: text(100),
    }),
    fields({ ...area, kind: v.picklist(["box", "oval"]), color: paint }),
    fields({
      ...area,
      kind: v.literal("image"),
      src: v.pipe(
        v.string(),
        v.check((src: string) => validPicture(src)),
      ),
      alt: v.pipe(
        text(300),
        v.check((s) => !!s.trim()),
      ),
    }),
  ]),
  v.check((b) => b.x + b.w <= W && b.y + b.h <= H),
);
const slide = fields({
  theme: v.picklist(["Canvas", "Grove", "Marine", "Berry", "Sand"]),
  layers: boundedList(layer, layerLimit),
  notes: text(8000),
});
const schema = fields({ version: v.literal(1), slides: boundedList(slide, slideLimit, 1) });
export type Deck = v.InferOutput<typeof schema>;
export type Slide = Deck["slides"][number];
export type Layer = Slide["layers"][number];
export type TextLayer = Extract<Layer, { kind: "text" }>;
export type DeckSource = { kind: "blank" } | { kind: "native"; deck: Deck } | { kind: "copy"; slides: string[][] };
export const docData = (raw: unknown) => {
  const parsed = v.safeParse(schema, raw, { abortEarly: true });
  if (!parsed.success) throw Error("Try a smaller slide or a supported layout.");
  const string = JSON.stringify(parsed.output);
  const length = new TextEncoder().encode(string).length;
  if (length > 5 * 1024 * 1024)
    throw Error("Use fewer pictures or split this presentation. Decks can contain up to 5 MiB of editable content.");
  if (parsed.output.slides.reduce((n, s) => n + s.layers.filter((l) => l.kind === "image").length, 0) > 60)
    throw Error("A deck can have up to 60 images.");
  return parsed.output;
};
export const box = (x: number, y: number, w: number, h: number, color: Paint, kind: "box" | "oval" = "box"): Layer => ({
  x,
  y,
  w,
  h,
  color,
  kind,
});
export const words = (
  x: number,
  y: number,
  w: number,
  h: number,
  size: number,
  placeholder: string,
  bold = false,
  color: Paint = "ink",
  text = "",
): TextLayer => ({
  x,
  y,
  w,
  h,
  size,
  placeholder,
  bold,
  color,
  text,
  font: "Calibri",
  italic: false,
  align: "left",
  kind: "text",
});
export function layout(key: Layout, theme: Theme = "Canvas"): Slide {
  const defaults: Record<Layout, Layer[]> = {
    cover: [
      box(910, 0, 370, 720, "soft"),
      box(860, 174, 332, 332, "accent", "oval"),
      box(905, 218, 245, 245, "paper", "oval"),
      box(1030, 365, 126, 126, "ink", "oval"),
      box(86, 96, 86, 10, "accent"),
      words(86, 220, 748, 213, 76, "Add a title", true),
      words(89, 485, 732, 102, 32, "Add a subtitle", false, "sub"),
    ],
    story: [
      box(78, 148, 1124, 4, "accent"),
      words(78, 46, 1117, 95, 58, "Slide title", true),
      words(78, 202, 1110, 463, 35, "Add your text"),
    ],
    numbers: [
      box(0, 0, 576, 720, "soft"),
      box(87, 123, 64, 8, "accent"),
      words(76, 262, 480, 212, 118, "00%", true, "accent"),
      words(640, 195, 555, 170, 54, "Key finding", true),
      words(640, 392, 555, 230, 30, "What does this mean?", false, "sub"),
    ],
    columns: [
      box(76, 169, 547, 460, "soft"),
      box(655, 169, 547, 460, "soft"),
      words(76, 42, 1120, 105, 56, "Compare two ideas", true),
      words(116, 205, 462, 78, 41, "First idea", true, "accent"),
      words(116, 293, 462, 290, 29, "Add details"),
      words(695, 205, 462, 78, 41, "Second idea", true, "accent"),
      words(695, 293, 462, 290, 29, "Add details"),
    ],
    statement: [
      box(0, 0, 50, 720, "accent"),
      words(150, 150, 1000, 306, 60, "Add a quote", false, "ink"),
      words(150, 540, 1000, 90, 34, "Source", true, "accent"),
    ],
    blank: [],
  };
  return { theme, notes: "", layers: defaults[key] };
}
export function initial(source: DeckSource, recovered?: string): Deck {
  if (recovered !== undefined) return docData(JSON.parse(recovered));
  if (source.kind === "native") return docData(source.deck);
  if (source.kind === "copy") {
    const slides = source.slides.map((lines) => {
      const s = layout("story");
      const title = s.layers[1] as TextLayer,
        body = s.layers[2] as TextLayer;
      title.text = lines[0] ?? "";
      body.text = lines.slice(1).join("\n");
      body.size = body.text.length > 440 ? 21 : 31;
      return s;
    });
    return docData({ version: 1, slides });
  }
  return { version: 1, slides: [layout("cover")] };
}
export function bound(b: Layer, change: Partial<Pick<Layer, "x" | "y" | "w" | "h">>): Layer {
  const n = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));
  const w = n(change.w ?? b.w, 4, W),
    h = n(change.h ?? b.h, 4, H);
  return { ...b, w, h, x: n(change.x ?? b.x, 0, W - w), y: n(change.y ?? b.y, 0, H - h) };
}
export function move<T>(all: T[], from: number, to: number) {
  if (!Number.isInteger(to) || !Number.isInteger(from) || to < 0 || to >= all.length || from < 0 || from >= all.length || from === to)
    return all;
  const result = all.slice();
  const [item] = result.splice(from, 1);
  result.splice(to, 0, item!);
  return result;
}
export const title = (s: Slide, i: number) =>
  s.layers
    .find((l): l is TextLayer => l.kind === "text" && !!l.text.trim())
    ?.text.split("\n")[0]
    ?.slice(0, 90) || "Slide " + (i + 1);
export function fitImage(src: string, b: { x: number; y: number; w: number; h: number }) {
  const bytes = Uint8Array.from(atob(src.slice(22, 54)), (c) => c.charCodeAt(0));
  const v = new DataView(bytes.buffer);
  const ratio = v.getUint32(16) / v.getUint32(20);
  const w = Math.min(b.w, b.h * ratio),
    h = Math.min(b.h, b.w / ratio);
  return { w, h, x: b.x + (b.w - w) / 2, y: b.y + (b.h - h) / 2 };
}
