import type { SourcePassage } from "@admetos/contracts";
import { z } from "zod";
import { actorOf, auditStmt, visibleItem, type Drive } from "./drive.js";
import { restricted } from "./delivery.js";
import { currentActor } from "./current.js";
import { throttle } from "./inbox.js";
import type { Person } from "./guest.js";
import { privateJson } from "./private-json.js";

type Region = NonNullable<SourcePassage["area"]>;
const coord = z.number().int().min(0).max(9999);
const length = z.number().int().min(1).max(10000);
const line = z.strictObject({
  text: z
    .string()
    .trim()
    .min(1)
    .max(720)
    .regex(/^[^\u0000-\u001F\u007F-\u009F\u202a-\u202e\u2066-\u2069]+$/u),
  sample: z.number().int().min(0).max(5),
  area: z
    .strictObject({ x: coord, y: coord, width: length, height: length })
    .refine(({ x, y, width, height }) => x + width <= 10000 && y + height <= 10000),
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
const movies = /^video\/(mp4|quicktime|webm)$/;
const mib = 1024 * 1024;

export function visualAvailable(d: Drive, p: Person) {
  return !!d.ocr?.visual && !p.guest && !p.consent;
}
type Input = { id: string; version: string; mediaType: string; bytes: number; key: string };

/** Only one explicitly selected source per inquiry. The OCR job never
 * receives the question, object key, user, URL, title, or any account tokens.
 * Its temporary output never enters the index, history, or assistant memory. */
export async function readVisual(d: Drive, p: Person, input: Input) {
  const { id, version, mediaType, bytes, key } = input;
  const video = movies.test(mediaType);
  if (!visualAvailable(d, p) || !d.ocr?.visual || (!pictures.test(mediaType) && !video) || bytes < 1 || bytes > (video ? 128 : 24) * mib)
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
  await throttle(d, p, "readVisual", 12);
  await auditStmt(d, p.orgId, actorOf(p), "file.visual_text_requested", id, { version, media: video ? "video" : "image" }).run();
  const file = await d.blobs.get(key);
  if (!file || file.size !== bytes) {
    await file?.body.cancel();
    return;
  }
  try {
    const res = await d.ocr.visual.fetch("https://files-ocr.internal/visual", {
      method: "POST",
      redirect: "manual",
      body: file.body,
      signal: AbortSignal.timeout(105000),
      headers: { "content-type": mediaType, "x-files-length": String(bytes) },
    });
    return visualPassages(await privateJson(res, 160 * 1024), video);
  } catch {
    return;
  }
}
