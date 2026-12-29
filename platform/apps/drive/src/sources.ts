import type { CitedFile, SourceCommand, SourcePassage, SourceReplies } from "@admetos/contracts";
import { DriveError, textOf, type Drive, visiblePage } from "./drive.js";
import type { Person } from "./guest.js";
import { restricted } from "./delivery.js";
import { currentActor } from "./current.js";
import { readVisual, visualAvailable } from "./visual.js";
import { checkCollection } from "./organize.js";
import { preference } from "./library.js";
import { isText } from "./sniff.js";
import { PREVIEW_TEXT_CHARS } from "./preview.js";
import {characters as codePointLength,lookupLocations,type Point} from "./search-locations.js";

const iso = (ms: number) => new Date(ms).toISOString();
/** This service only quotes current, visible versions. It never sends
 * content to a model, follows instructions in a file or saves a question. */
export async function handleSources(d: Drive, p: Person, a: SourceCommand): Promise<SourceReplies[keyof SourceReplies]> {
  const own = [p.orgId, p.userId];
  switch (a.op) {
    case "visualInfo":
      return { available: visualAvailable(d, p) };
    case "seen":
      await preference(d, p, a.id, "open", a.version);
      return { ok: true };
    case "sourceCheck": {
      await checkCollection(d, p, a.collection);
      const offset = a.offset ?? 0;
      const { results } = await d.db
        .prepare(
          "SELECT id,target_id FROM file_reference WHERE org_id=? AND user_id=? AND location=? ORDER BY created_at DESC,id LIMIT 101 OFFSET ?",
        )
        .bind(...own, a.collection, offset)
        .all<{ id: string; target_id: string }>();
      const page = results.slice(0, 100);
      const live = await visiblePage(
        d,
        p,
        page.map((i) => i.target_id),
      );
      return {
        checked: page.length,
        unavailable: page.filter((row) => !live.has(row.target_id)).map((row) => row.id),
        ...(results.length > 100 ? { next: offset + 100 } : {}),
      };
    }
    case "catchUp": {
      const offset = a.offset ?? 0;
      const { results } = await d.db
        .prepare(
          `SELECT f.id,f.version_id,pref.opened_at,pref.opened_number,old.id prev,v.change_note,v.created_at
  FROM file_preference pref JOIN file f ON f.org_id=pref.org_id AND f.id=pref.target_id
  JOIN file_version v ON v.id=f.version_id LEFT JOIN file_version old ON old.file_id=f.id AND old.id=pref.opened_version AND old.scan='clean'
  WHERE pref.org_id=? AND pref.user_id=? AND pref.opened_at IS NOT NULL AND pref.opened_version IS NOT NULL
  AND f.version_id<>pref.opened_version AND f.version>pref.opened_number AND f.trashed_at IS NULL AND f.scan='clean'
  ORDER BY v.created_at DESC,f.id LIMIT 31 OFFSET ?`,
        )
        .bind(...own, offset)
        .all<{
          id: string;
          version_id: string;
          opened_at: number;
          opened_number: number;
          prev: string | null;
          change_note: string | null;
          created_at: number;
        }>();
      const page = results.slice(0, 30);
      const live = await visiblePage(
        d,
        p,
        page.map((i) => i.id),
      );
      return {
        items: page.flatMap((r) => {
          const f = live.get(r.id)?.file;
          return f && f.versionId === r.version_id
            ? [
                {
                  id: r.id,
                  name: f.name,
                  version: r.version_id,
                  number: f.version,
                  latest: iso(r.created_at),
                  opened: iso(r.opened_at),
                  seenNumber: r.opened_number,
                  ...(r.change_note ? { note: r.change_note } : {}),
                  ...(r.prev ? { seenVersion: r.prev } : {}),
                },
              ]
            : [];
        }),
        ...(results.length > 30 ? { next: offset + 30 } : {}),
      };
    }
    case "evidence":
      return evidence(d, p, a);
  }
}

const stop = new Set(
  "a an and are as at be been by can could did do does for from give had has have how i in is it list me my of on or please show tell that the these this to us was we were what when where which who why will with would you about file files document documents say says find".split(
    " ",
  ),
);
function words(value: string) {
  return (
    value
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  )
    .filter((w) => !stop.has(w) && w.length <= 64)
    .map((w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
}
type Passage = SourcePassage & { trackRevision?: number };
const maxRead = 128 * 1024;
function* split(value: string, ref: Omit<Passage, "quote">): Generator<Passage> {
  let remaining = value.trim();
  while (remaining) {
    const size = Math.min(420, remaining.length);
    const edge = remaining.slice(0, size).search(/[.!?。！？](?:\s|$)/u);
    let end = edge >= 0 ? edge + 1 : size === remaining.length ? size : Math.max(300, remaining.lastIndexOf(" ", size));
    if (/[\uD800-\uDBFF]/.test(remaining[end - 1] ?? "")) end++;
    yield { ...ref, quote: remaining.slice(0, end).trim() };
    remaining = remaining.slice(end).trimStart();
  }
}
function* lines(text: string) {
  let line = 0;
  for (const part of text.split(/\r\n?|\n/)) yield* split(part, { line: ++line });
}
function* cues(rows: { language: string; revision: number; start: number; end: number; body: string }[]) {
  for (const row of rows)
    yield* split(row.body, { timeMs: row.start, endMs: row.end, language: row.language, trackRevision: row.revision });
}
/** Ranking selects verbatim spans, with high coverage for a question.
 * A partial hit on one common term is not evidence for a multi-term query. */
export function bestPassages(pieces: Iterable<Passage>, question: string, highlights: boolean) {
  const terms = [...new Set(words(question))].slice(0, 25);
  const candidates: { passage: Passage; tokens: string[]; order: number; score: number }[] = [];
  const counts = new Map<string, number>();
  let order = 0;
  for (const passage of pieces) {
    const tokens = [...new Set(words(passage.quote))];
    if (!tokens.length) continue;
    const matches = terms.filter((t) => tokens.includes(t)).length;
    if (!highlights && (!matches || matches < Math.ceil(terms.length * 0.66))) continue;
    if (highlights) for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    candidates.push({ passage, tokens, order: order++, score: matches * 10 + Math.min(1, tokens.length / 6) });
  }
  if (highlights)
    for (const part of candidates) {
      const weight = part.tokens.reduce((n, t) => n + Math.min(5, Math.log2(counts.get(t) ?? 1)), 0);
      part.score += weight / Math.sqrt(part.tokens.length) + 1 / (part.order + 1);
    }
  const selected: typeof candidates = [];
  for (const c of candidates.sort((a, b) => b.score - a.score)) {
    if (selected.some((other) => other.passage.quote === c.passage.quote)) continue;
    selected.push(c);
    if (selected.length === 3) break;
  }
  if (highlights) selected.sort((a, b) => a.order - b.order);
  return selected.map((c) => c.passage);
}

type Evidence = Extract<SourceCommand, { op: "evidence" }>;
async function evidence(d: Drive, p: Person, a: Evidence): Promise<SourceReplies["evidence"]> {
  if (a.mode === "question" && !a.question) throw new DriveError("invalid", "Enter a question");
  const visual = a.visual;
  if (
    visual &&
    (visual.person !== p.userId ||
      visual.workspace !== p.orgId ||
      !a.files.some((f) => f.id === visual.id && f.version === visual.version) ||
      !visualAvailable(d, p))
  )
    throw new DriveError("invalid", "Review the image or video before checking visible text");
  const all = a.files.map((x) => x.id);
  if (new Set(all).size !== all.length) throw new DriveError("invalid", "Select each file only once");
  const start = await visiblePage(d, p, all);
  const selected = a.files.filter((x) => start.get(x.id)?.file?.versionId === x.version);
  const hidden = await restricted(
    d,
    p,
    p.orgId,
    selected.map((x) => x.id),
    ["copy", "download"],
  );
  const authorized = selected.filter((x) => !hidden.has(x.id));
  if (!authorized.length) return { sources: [], excluded: all.length, characters: 0 };
  const { results } = await d.db
    .prepare(
      `SELECT file_id,id,media_type,object_key,bytes FROM file_version
   WHERE org_id=? AND scan='clean' AND id IN (SELECT json_extract(value,'$.version') FROM json_each(?))`,
    )
    .bind(p.orgId, JSON.stringify(authorized))
    .all<{ file_id: string; id: string; media_type: string; object_key: string; bytes: number }>();
  const readings = new Map<
    string,
    { visual?: CitedFile["visual"]; kind: CitedFile["kind"]; passages: Passage[]; characters: number; partial: boolean }
  >();
  for (const { id, version } of authorized) {
    const v = results.find((r) => r.file_id === id && r.id === version);
    if (!v) continue;
    const data = await textOf(d, v.object_key, v.media_type, v.bytes, maxRead);
    const plain = isText(v.media_type);
    let kind: CitedFile["kind"] = "unreadable",
      characters = 0,
      partial = false,
      passages: Passage[] = [];
    if (data?.text.trim()) {
      kind = plain ? "text" : "extracted";
      characters = data.text.length;
      partial = data.truncated || (!plain && characters >= PREVIEW_TEXT_CHARS);
      passages = bestPassages(lines(data.text), a.question, a.mode === "highlights");
      if(!plain&&passages.length&&(v.media_type==="application/pdf"||v.media_type==="application/zip")){
        const parts=data.text.split("\n");
        const terms=new Set(words(a.question));
        const points=passages.map((entry):Point=>{
          const line=(entry.line??1)-1;
          const body=parts[line]??"";
          const start=body.indexOf(entry.quote);
          const word=terms.size?[...entry.quote.matchAll(/[\p{L}\p{N}]+/gu)].find(m=>words(m[0]).some(w=>terms.has(w))):undefined;
          const before=parts.slice(0,line).join("\n")+(line?"\n":"")+body.slice(0,start+(word?.index??0));
          return [id,version,start<0?0:1+codePointLength(before)];
        });
        for(const [n,location] of await lookupLocations(d,p.orgId,points))passages[n]!.location=location;
      }
    } else if (/^(audio|video)\//.test(v.media_type)) {
      const { results: subtitles } = await d.db
        .prepare(
          `SELECT t.language,t.revision,json_extract(c.value,'$.start') start,json_extract(c.value,'$.end') end,json_extract(c.value,'$.text') body
       FROM files_track t,json_each(t.cues) c WHERE t.org_id=? AND t.file_id=? AND t.version_id=? ORDER BY start,t.language LIMIT 1001`,
        )
        .bind(p.orgId, id, version)
        .all<{ language: string; revision: number; start: number; end: number; body: string }>();
      let used = 0;
      for (const row of subtitles) {
        if (used >= 1000 || characters + row.body.length > maxRead) {
          partial = true;
          break;
        }
        characters += row.body.length;
        used++;
      }
      if (used) {
        kind = "captions";
        passages = bestPassages(cues(subtitles.slice(0, used)), a.question, a.mode === "highlights");
      }
    }
    let detail: CitedFile["visual"];
    if (visual?.id === id && visual.version === version) {
      const scan = await readVisual(d, p, { id, version, mediaType: v.media_type, bytes: v.bytes, key: v.object_key });
      if (scan) {
        detail = { video: scan.video, samples: scan.samples };
        const recognized = scan.passages.reduce((n, l) => n + l.quote.length, 0);
        if (recognized) {
          if (kind === "unreadable") kind = "extracted";
          if (!scan.video) {
            characters = 0;
            passages = [];
            kind = "extracted";
          }
          characters += recognized;
          passages = bestPassages([...scan.passages, ...passages], a.question, a.mode === "highlights");
        }
        partial = partial || scan.partial;
      } else {
        detail = { video: v.media_type.startsWith("video/"), samples: 0, unavailable: true };
      }
    }
    readings.set(id, { kind, passages, characters, partial, ...(detail ? { visual: detail } : {}) });
  }
  // R2 and text processing can outlive a grant or a replacement.
  const active = await currentActor(d, p);
  if (active?.kind !== "person") return { sources: [], excluded: all.length, characters: 0 };
  const ids = authorized.map((r) => r.id);
  // Caption tracks can change without a file revision. Verify the actual
  // words and cue times as well as the track revision. Recreating a deleted
  // language can start a new track at the same revision number.
  const timed = authorized.flatMap(
    ({ id, version }) =>
      readings
        .get(id)
        ?.passages.flatMap((q) =>
          q.language
            ? [{ id, version, language: q.language, revision: q.trackRevision, start: q.timeMs, end: q.endMs, quote: q.quote }]
            : [],
        ) ?? [],
  );
  if (timed.length) {
    const { results: stale } = await d.db
      .prepare(
        `SELECT DISTINCT json_extract(ref.value,'$.id') id FROM json_each(?) ref
      WHERE NOT EXISTS(SELECT 1 FROM files_track t, json_each(t.cues) cue
      WHERE t.org_id=? AND t.file_id=json_extract(ref.value,'$.id') AND t.version_id=json_extract(ref.value,'$.version')
        AND t.language=json_extract(ref.value,'$.language') AND t.revision=json_extract(ref.value,'$.revision')
        AND json_extract(cue.value,'$.start')=json_extract(ref.value,'$.start') AND json_extract(cue.value,'$.end')=json_extract(ref.value,'$.end')
        AND instr(json_extract(cue.value,'$.text'),json_extract(ref.value,'$.quote'))>0)`,
      )
      .bind(JSON.stringify(timed), p.orgId)
      .all<{ id: string }>();
    for (const row of stale) readings.delete(row.id);
  }
  const final = await visiblePage(d, active, ids);
  const denied = await restricted(
    d,
    active,
    p.orgId,
    ids.filter((id) => final.has(id)),
    ["download", "copy"],
  );
  const sources: CitedFile[] = [];
  let characters = 0;
  for (const { id, version } of authorized) {
    const f = final.get(id)?.file;
    const read = readings.get(id);
    if (f?.versionId !== version || !read || denied.has(id)) continue;
    const { characters: amount, ...content } = read;
    characters += amount;
    sources.push({ id, name: f.name, version, number: f.version, ...content });
  }
  return { sources, excluded: all.length - sources.length, characters };
}
