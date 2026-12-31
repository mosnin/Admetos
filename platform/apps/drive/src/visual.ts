import { objectPassages, region } from "./object-passages.js";
import type { SourcePassage } from "@admetos/contracts";
import { z } from "zod";
import { restricted } from "./access/authority.js";
import { visibleItem } from "./access/visibility.js";
import type { Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { throttle } from "./core/throttle.js";
import { currentActor } from "./current.js";
import { privateJson } from "./private-json.js";

type Region = NonNullable<SourcePassage["area"]>;
const line = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(720)
    .regex(/^[^\u0000-\u001F\u007F-\u009F\u202a-\u202e\u2066-\u2069]+$/u),
  sample: z.number().int().min(0).max(5),
  area: region,
});
const output = z
  .strictObject({
    samples: z.array(z.number().int().min(0).max(240000)).min(1).max(6),
    lines: z.array(line).max(320),
    truncated: z.boolean(),
  })
  .refine(
    ({ samples, lines }) =>
      samples[0] === 0 &&
      samples.slice(1).every((t, i) => t > samples[i]!) &&
      lines.every((l) => l.sample < samples.length) &&
      lines.reduce((n, l) => n + l.text.length, 0) <= 40000,
  );

type Line = z.infer<typeof line>;
function sameRow(a: Region, b: Region) {
  const gap = b.x - a.x - a.width;
  const overlap = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return gap >= 0 && gap < 800 && overlap >= Math.max(a.height, b.height) * 0.6;
}

/** Receipts and title cards often split a line into a label and a value.
 * Only join neighboring boxes on one baseline in the same image. */
function rows(lines: Line[]) {
  const ordered = [...lines].sort((a, b) => a.sample - b.sample || a.area.y - b.area.y || a.area.x - b.area.x);
  const out: Line[] = [];
  for (const row of ordered) {
    const previous = [...out]
      .reverse()
      .find(
        (other) =>
          other.sample === row.sample &&
          other.text.length + row.text.length < 360 &&
          (sameRow(row.area, other.area) || sameRow(other.area, row.area)),
      );
    if (!previous) {
      out.push({ ...row });
      continue;
    }
    const [first, last] = previous.area.x < row.area.x ? [previous, row] : [row, previous];
    const a = first.area,
      b = last.area;
    previous.text = first.text + " " + last.text;
    previous.area = {
      x: a.x,
      y: Math.min(a.y, b.y),
      width: b.x + b.width - a.x,
      height: Math.max(a.y + a.height, b.y + b.height) - Math.min(a.y, b.y),
    };
  }
  return out;
}
export function visualPassages(raw: unknown, video: boolean) {
  const data = output.parse(raw);
  if (!video && data.samples.length !== 1) throw new Error("Not a still image");
  const passages = rows(data.lines).map(({ text, area, sample }): SourcePassage => ({
    quote: text,
    area,
    ...(video ? { timeMs: data.samples[sample]! } : {}),
  }));
  return { passages, video, samples: data.samples.length, partial: video || data.truncated };
}

const pictures = /^image\/(png|jpeg|webp)$/;
const movies = /^video\/(mp4|quicktime|webm|x-msvideo|x-matroska)$/;
const mib = 1024 * 1024;

export function visualAvailable(d: Drive, p: Person, objects = false) {
  return !!(objects ? d.vision : d.ocr?.visual) && !p.guest && !p.consent;
}
const hourly = 12;
export async function visualInfo(d: Drive, p: Person) {
  const available = visualAvailable(d, p);
  const objects = visualAvailable(d, p, true);
  if (!available && !objects) return { available: false };
  // A read-only estimate. The atomic increment in readVisual is authoritative
  // even if another tab checks an image between this response and submission.
  const now = d.now();
  const hour = Math.floor(now / 3600000);
  const resetAt = (hour + 1) * 3600000;
  const row = await d.db
    .prepare("SELECT uses FROM files_throttle WHERE user_id=? AND operation='readVisual' AND window=?")
    .bind(p.userId, hour)
    .first<{ uses: number }>();
  return {
    available,
    ...(objects ? { objects: true as const } : {}),
    budget: { limit: hourly, remaining: Math.max(0, hourly - (row?.uses ?? 0)), resetAt, resetInMs: resetAt - now },
  };
}
type Input = {
  objects?: { question: string; highlights: boolean } | undefined;
  id: string;
  version: string;
  mediaType: string;
  bytes: number;
  key: string;
};

/** Only one explicitly selected source per inquiry. The private processor never
 * receives the question, object key, user, URL, title, or any account tokens.
 * Its temporary output never enters the index, history, or assistant memory. */
export async function readVisual(d: Drive, p: Person, input: Input) {
  const { id, version, mediaType, bytes, key } = input;
  const video = movies.test(mediaType);
  const service = input.objects ? d.vision : d.ocr?.visual;
  if (
    !visualAvailable(d, p, !!input.objects) ||
    !service ||
    (!pictures.test(mediaType) && !video) ||
    bytes < 1 ||
    bytes > (video ? 128 : 24) * mib
  )
    return;
  const active = await currentActor(d, p);
  if (active?.kind !== "person") return;
  const item = (await visibleItem(d, active, id))?.file;
  if (
    !item ||
    item.orgId !== p.orgId ||
    item.versionId !== version ||
    item.space.kind === "app" ||
    item.mediaType !== mediaType ||
    item.bytes !== bytes ||
    (await restricted(d, active, p.orgId, [id], ["download", "copy"])).size
  )
    return;
  await throttle(d, p, "readVisual", hourly);
  await auditStmt(d, p.orgId, actorOf(p), input.objects ? "file.visual_objects_requested" : "file.visual_text_requested", id, {
    version,
    media: video ? "video" : "image",
  }).run();
  const file = await d.blobs.get(key);
  if (!file || file.size !== bytes) {
    await file?.body.cancel();
    return;
  }
  try {
    const res = await service.fetch(input.objects ? "https://files-vision.internal/objects" : "https://files-ocr.internal/visual", {
      method: "POST",
      redirect: "manual",
      body: file.body,
      signal: AbortSignal.timeout(105000),
      headers: { "content-type": mediaType, "x-files-length": String(bytes) },
    });
    if (input.objects) return objectPassages(await privateJson(res, 40 * 1024), video, input.objects.question, input.objects.highlights);
    return visualPassages(await privateJson(res, 160 * 1024), video);
  } catch {
    return;
  }
}
