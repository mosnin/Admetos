import { z } from "zod";
import type { SourcePassage } from "@admetos/contracts";

// The isolated detector returns only IDs and coordinates, never free text.
// Index zero ("person") is not an available category.
const categories = [
  "",
  "bicycle",
  "car",
  "motorcycle",
  "airplane",
  "bus",
  "train",
  "truck",
  "boat",
  "traffic light",
  "fire hydrant",
  "stop sign",
  "parking meter",
  "bench",
  "bird",
  "cat",
  "dog",
  "horse",
  "sheep",
  "cow",
  "elephant",
  "bear",
  "zebra",
  "giraffe",
  "backpack",
  "umbrella",
  "handbag",
  "tie",
  "suitcase",
  "frisbee",
  "skis",
  "snowboard",
  "sports ball",
  "kite",
  "baseball bat",
  "baseball glove",
  "skateboard",
  "surfboard",
  "tennis racket",
  "bottle",
  "wine glass",
  "cup",
  "fork",
  "knife",
  "spoon",
  "bowl",
  "banana",
  "apple",
  "sandwich",
  "orange",
  "broccoli",
  "carrot",
  "hot dog",
  "pizza",
  "donut",
  "cake",
  "chair",
  "sofa",
  "potted plant",
  "bed",
  "dining table",
  "toilet",
  "TV",
  "laptop",
  "mouse",
  "remote",
  "keyboard",
  "phone",
  "microwave",
  "oven",
  "toaster",
  "sink",
  "refrigerator",
  "book",
  "clock",
  "vase",
  "scissors",
  "teddy bear",
  "hair dryer",
  "toothbrush",
];
const colors = ["red", "orange", "yellow", "green", "cyan", "blue", "purple", "pink", "gray", "white", "black"];
const sample = z.number().int().min(0).max(7);
const coord = z.number().int().min(0).max(9999);
const length = z.number().int().min(1).max(10000);
export const region = z
  .strictObject({ x: coord, y: coord, width: length, height: length })
  .refine(({ x, y, width, height }) => x + width <= 10000 && y + height <= 10000);
const observation = z.strictObject({
  sample,
  area: region,
  label: z.number().int().min(1).max(79),
  score: z.number().int().min(50).max(99),
  color: z
    .number()
    .int()
    .min(0)
    .max(colors.length - 1)
    .optional(),
});
const result = z
  .strictObject({
    samples: z.array(z.number().int().min(0).max(239999)).min(1).max(8),
    objects: z.array(observation).max(128),
    truncated: z.boolean(),
  })
  .refine(
    ({ samples, objects }) =>
      samples[0] === 0 &&
      samples.every((v, i) => !i || v > samples[i - 1]!) &&
      samples.every((_, i) => objects.filter((o) => o.sample === i).length <= 16) &&
      objects.every((o) => o.sample < samples.length),
  );

type Area = z.infer<typeof region>;
function position(area: Area) {
  const axis = (n: number, a: string, b: string) => (n < 3333 ? a : n > 6667 ? b : "");
  const x = axis(area.x + area.width / 2, "left", "right");
  const y = axis(area.y + area.height / 2, "top", "bottom");
  return [y, x].filter(Boolean).join(" ") || "center";
}
const synonyms: Record<number, string> = {
  1: "bike cycle pushbike",
  2: "automobile auto",
  3: "motorbike",
  4: "plane aircraft",
  7: "lorry pickup",
  8: "ship",
  9: "stoplight",
  10: "hydrant",
  11: "stop",
  12: "meter",
  15: "kitten kitty",
  16: "puppy pup",
  24: "rucksack",
  26: "purse",
  28: "luggage",
  32: "ball",
  34: "bat",
  35: "glove",
  38: "racket racquet",
  40: "wineglass",
  41: "mug",
  54: "doughnut",
  57: "couch",
  58: "plant",
  60: "table",
  62: "television monitor screen",
  63: "computer notebook",
  67: "smartphone mobile cellphone",
  72: "fridge",
  77: "teddy",
  78: "hairdryer",
};
const groups: [string, number, number][] = [
  ["vehicle transport", 1, 8],
  ["animal", 14, 23],
  ["pet", 15, 16],
  ["fruit", 46, 47],
  ["fruit", 49, 49],
  ["food", 46, 55],
  ["furniture", 56, 60],
  ["electronics electronic device", 62, 67],
  ["appliance", 68, 72],
  ["bag", 24, 24],
  ["bag", 26, 26],
];
const generic = new Set(
  (
    "a an are any at appear appears around be can could describe detect detected do does for frame frames from give have here " +
    "highlight how i image images in is it list locate look me my object objects of on photo photos picture pictures please present recognize " +
    "scene see show shows something spot still tell that the there these this to video videos visible what whats when where which would you " +
    "find item items s color colour time many count matching number type kind first last earliest latest"
  ).split(" "),
);
const plurals = new Map(
  Object.entries({
    buses: "bus",
    knives: "knife",
    mice: "mouse",
    sandwiches: "sandwich",
    puppies: "puppy",
    bicycles: "bicycle",
    grey: "gray",
  }),
);
function tokens(phrase: string) {
  return (phrase.toLowerCase().match(/[a-z0-9]+/g) ?? []).map(
    (w) =>
      plurals.get(w) ??
      (!generic.has(w) && w.endsWith("s") && !["bus", "glass", "scissors", "skis", "electronics", "sports", "s"].includes(w)
        ? w.slice(0, -1)
        : w),
  );
}
function query(text: string, highlights: boolean) {
  const terms = new Set(tokens(text));
  const labels = new Set<number>();
  const shades = new Set<string>();
  if (highlights) return { labels, shades, any: true };
  for (const [id, label] of categories.entries()) {
    if (!id) continue;
    const names = tokens(label);
    if (names.every((name) => terms.has(name)) || tokens(synonyms[id] ?? "").some((t) => terms.has(t))) labels.add(id);
  }
  for (const [names, first, last] of groups)
    if (tokens(names).some((t) => terms.has(t))) {
      for (let id = first; id <= last; id++) labels.add(id);
    }
  // An orange can be the fruit itself or a color modifier.
  for (const color of colors) if (terms.has(color) && !(color === "orange" && labels.size === 1 && labels.has(49))) shades.add(color);
  if (shades.has("orange")) labels.delete(49);
  if (terms.has("hot") && terms.has("dog")) labels.delete(16);
  if (terms.has("teddy") && terms.has("bear")) labels.delete(21);
  const broad = terms.size > 0 && [...terms].every((term) => generic.has(term) || shades.has(term));
  if (!labels.size && !broad) shades.clear();
  return { labels, shades, any: broad };
}

/** These are observations in selected pixels, never an answer inferred
 * from missing detections. Prefer a variety of categories and times. */
export function objectPassages(raw: unknown, video: boolean, question: string, highlights: boolean) {
  const data = result.parse(raw);
  if (!video && data.samples.length !== 1) throw Error("Unexpected frame count");
  const { labels, any, shades } = query(question, highlights);
  const words = highlights ? [] : tokens(question);
  const showColor = shades.size || words.some((w) => w === "color" || w === "colour");
  const count = words.some((w) => w === "count" || w === "many" || w === "number");
  const first = words.includes("first") || words.includes("earliest");
  const last = words.includes("last") || words.includes("latest");
  const matches = data.objects
    .filter((o) => {
      if (labels.size && !labels.has(o.label)) return false;
      if (shades.size && (o.color === undefined || !shades.has(colors[o.color]!))) return false;
      return any || labels.size > 0 || shades.size > 0;
    })
    .sort((a, b) => (first === last ? 0 : first ? a.sample - b.sample : b.sample - a.sample) || b.score - a.score || a.sample - b.sample);
  // Answer order questions with the earliest or latest matching *sample*.
  // Frames between samples are never searched or implied to be empty.
  const window = first === last ? matches : matches.filter((hit) => hit.sample === matches[0]?.sample);
  const choices: typeof matches = [];
  for (const key of [
    (o: (typeof matches)[number]) => String(o.label),
    (o: (typeof matches)[number]) => [o.label, o.sample].join("/"),
    (o: (typeof matches)[number]) => [o.label, o.sample, position(o.area)].join("/"),
  ]) {
    for (const hit of window) {
      if (choices.length >= 4) break;
      if (!choices.some((s) => key(s) === key(hit))) choices.push(hit);
    }
  }
  const counted = new Set<number>();
  const passages = choices
    .sort((a, b) => a.sample - b.sample)
    .map(({ label, score, sample, area, color }): SourcePassage => {
      const name = categories[label]!,
        at = position(area);
      const shade = !showColor || color === undefined ? undefined : colors[color];
      const n = count && !counted.has(sample) ? matches.filter((hit) => hit.sample === sample).length : 0;
      counted.add(sample);
      const tally = n ? n + " matching region" + (n === 1 ? "" : "s") + " in this " + (video ? "frame" : "image") + ". " : "";
      return {
        detection: { label: name, score, position: at, ...(shade ? { color: shade } : {}) },
        quote: tally + "Possible " + name + " · " + at + (shade ? " · mostly " + shade + " near the center of the box" : ""),
        area,
        ...(video ? { timeMs: data.samples[sample]! } : {}),
      };
    });
  return { passages, video, samples: data.samples.length, partial: true };
}
