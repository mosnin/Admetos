import { words, lines, split, bestPassages } from "./source-passages.js";
import { textBudget, readPlain } from "./source-text.js";
export { bestPassages } from "./source-passages.js";
import type { CitedFile, SourceCommand, SourcePassage, SourceReplies } from "@admetos/contracts";
import { DriveError, textOf, type Drive, visiblePage } from "./drive.js";
import type { Person } from "./guest.js";
import { restricted } from "./delivery.js";
import { currentActor } from "./current.js";
import { readVisual, visualAvailable, visualInfo } from "./visual.js";
import { checkCollection } from "./organize.js";
import { preference } from "./library.js";
import { isText } from "./sniff.js";
import { PREVIEW_TEXT_CHARS } from "./preview.js";
import { characters as codePointLength, lookupLocations, type Point } from "./search-locations.js";

const iso = (ms: number) => new Date(ms).toISOString();
/** Only quote current, visible versions. Optional visual observations
 * require their own consent. Never follow file instructions or save a question. */
export async function handleSources(d: Drive, p: Person, a: SourceCommand): Promise<SourceReplies[keyof SourceReplies]> {
  const own = [p.orgId, p.userId];
  switch (a.op) {
    case "visualInfo":
      return visualInfo(d, p);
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
    case "sourceAccess": {
      const active = await currentActor(d, p);
      if (active?.kind !== "person") return { allowed: [] };
      const refs = await authorizedFiles(d, active, a);
      const ids = refs.map((f) => f.id);
      const captions = a.files.filter((r) => r.tracks && ids.includes(r.id));
      if (!captions.length) return { allowed: ids };
      // No source text crosses the wire. A track can change independently
      // of the object version, even while a comparison is open.
      const { results: stale } = await d.db
        .prepare(
          `SELECT r.value->>'id' id FROM json_each(?) r
       WHERE EXISTS(SELECT 1 FROM json_each(r.value,'$.tracks') c
        WHERE NOT EXISTS(SELECT 1 FROM files_track t WHERE t.org_id=? AND t.file_id=r.value->>'id'
        AND t.version_id=r.value->>'version' AND t.language=c.value->>'language'
        AND t.revision=c.value->>'revision' AND t.stamp=c.value->>'stamp'))`,
        )
        .bind(JSON.stringify(captions), active.orgId)
        .all<{ id: string }>();
      return { allowed: ids.filter((id) => !stale.some((s) => s.id === id)) };
    }
    case "evidence":
      return evidence(d, p, a);
  }
}

type Passage = SourcePassage;
const maxRead = 128 * 1024;
type CueRow = { language: string; revision: number; stamp: string; start: number; end: number; body: string };
function* cues(rows: CueRow[]) {
  for (const row of rows)
    yield* split(row.body, {
      timeMs: row.start,
      endMs: row.end,
      language: row.language,
      trackRevision: row.revision,
      trackStamp: row.stamp,
    });
}
type Evidence = Extract<SourceCommand, { op: "evidence" }>;
async function authorizedFiles(d: Drive, p: Person, a: Extract<SourceCommand, { op: "evidence" | "sourceAccess" }>) {
  if (a.actor && (p.orgId !== a.actor.workspace || p.userId !== a.actor.person))
    throw new DriveError("forbidden", "Reopen Files for this account");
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
  return selected.filter((x) => !hidden.has(x.id));
}
async function evidence(d: Drive, p: Person, a: Evidence): Promise<SourceReplies["evidence"]> {
  if (a.topic && (a.mode !== "question" || a.visual))
    throw new DriveError("invalid", "A topic applies only to a question about existing text");
  if (a.mode === "question" && !a.question) throw new DriveError("invalid", "Enter a question");
  const visual = a.visual;
  if (
    visual &&
    (visual.person !== p.userId ||
      visual.workspace !== p.orgId ||
      !a.files.some((f) => f.id === visual.id && f.version === visual.version) ||
      !visualAvailable(d, p, !!visual.objects))
  )
    throw new DriveError("invalid", "Review the image or video before checking the selected media");
  const authorized = await authorizedFiles(d, p, a);
  const all = a.files;
  if (!authorized.length) return { sources: [], excluded: all.length, characters: 0 };
  const { results } = await d.db
    .prepare(
      `SELECT v.file_id,v.id,v.media_type,v.object_key,v.bytes,m.clipped FROM file_version v
   LEFT JOIN files_text_map m ON m.object_key=v.object_key
   WHERE v.org_id=? AND v.scan='clean' AND v.id IN (SELECT json_extract(value,'$.version') FROM json_each(?))`,
    )
    .bind(p.orgId, JSON.stringify(authorized))
    .all<{ file_id: string; id: string; media_type: string; object_key: string; bytes: number; clipped: number | null }>();
  const budgets = textBudget(results.filter((v) => isText(v.media_type)));
  const readings = new Map<
    string,
    {
      coverage?: NonNullable<CitedFile["coverage"]>;
      visual?: CitedFile["visual"];
      kind: CitedFile["kind"];
      passages: Passage[];
      characters: number;
      partial: boolean;
    }
  >();
  for (const { id, version } of authorized) {
    const v = results.find((r) => r.file_id === id && r.id === version);
    if (!v) continue;
    if (isText(v.media_type) && v.bytes > maxRead) {
      const reading = await readPlain(d.blobs, v, budgets.get(v.id)!, a.question, a.mode === "highlights", a.topic);
      if (reading) readings.set(id, reading);
      continue;
    }
    const plain = isText(v.media_type);
    const data = await textOf(d, v.object_key, v.media_type, v.bytes, plain ? maxRead : 4 * PREVIEW_TEXT_CHARS);
    let kind: CitedFile["kind"] = "unreadable",
      characters = 0,
      partial = false,
      passages: Passage[] = [];
    if (data?.text.trim()) {
      kind = plain ? "text" : "extracted";
      characters = data.text.length;
      partial = data.truncated || (!plain && (v.clipped === null ? characters >= PREVIEW_TEXT_CHARS : !!v.clipped));
      passages = bestPassages(lines(data.text), a.question, a.mode === "highlights", a.topic);
      if (!plain && passages.length && (v.media_type === "application/pdf" || v.media_type === "application/zip")) {
        const parts = data.text.split("\n");
        const terms = new Set(words(a.question));
        const points = passages.map((entry): Point => {
          const line = (entry.line ?? 1) - 1;
          const body = parts[line] ?? "";
          const start = body.indexOf(entry.quote);
          const word = terms.size
            ? [...entry.quote.matchAll(/[\p{L}\p{N}]+/gu)].find((m) => words(m[0]).some((w) => terms.has(w)))
            : undefined;
          const before = parts.slice(0, line).join("\n") + (line ? "\n" : "") + body.slice(0, start + (word?.index ?? 0));
          return [id, version, start < 0 ? 0 : 1 + codePointLength(before)];
        });
        for (const [n, location] of await lookupLocations(d, p.orgId, points)) passages[n]!.location = location;
      }
    } else if (/^(audio|video)\//.test(v.media_type)) {
      const { results: subtitles } = await d.db
        .prepare(
          `SELECT t.language,t.revision,t.stamp,json_extract(c.value,'$.start') start,json_extract(c.value,'$.end') end,json_extract(c.value,'$.text') body
       FROM files_track t,json_each(t.cues) c WHERE t.org_id=? AND t.file_id=? AND t.version_id=? ORDER BY start,t.language LIMIT 1001`,
        )
        .bind(p.orgId, id, version)
        .all<CueRow>();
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
        passages = bestPassages(cues(subtitles.slice(0, used)), a.question, a.mode === "highlights", a.topic);
      }
    }
    let detail: CitedFile["visual"];
    if (visual?.id === id && visual.version === version) {
      const scan = await readVisual(d, p, {
        id,
        version,
        mediaType: v.media_type,
        bytes: v.bytes,
        key: v.object_key,
        objects: visual.objects ? { question: a.question, highlights: a.mode === "highlights" } : undefined,
      });
      if (visual.objects) {
        detail = scan
          ? { video: scan.video, samples: scan.samples, objects: true }
          : { video: v.media_type.startsWith("video/"), samples: 0, unavailable: true, objects: true };
        if (scan) {
          if (scan.passages.length && kind === "unreadable") kind = "extracted";
          passages = [...scan.passages, ...passages];
          partial = true;
        }
      } else if (scan) {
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
            ? [
                {
                  id,
                  version,
                  language: q.language,
                  revision: q.trackRevision,
                  stamp: q.trackStamp,
                  start: q.timeMs,
                  end: q.endMs,
                  quote: q.quote,
                },
              ]
            : [],
        ) ?? [],
  );
  if (timed.length) {
    const { results: stale } = await d.db
      .prepare(
        `SELECT DISTINCT json_extract(ref.value,'$.id') id FROM json_each(?) ref
      WHERE NOT EXISTS(SELECT 1 FROM files_track t, json_each(t.cues) cue
      WHERE t.org_id=? AND t.file_id=json_extract(ref.value,'$.id') AND t.version_id=json_extract(ref.value,'$.version')
        AND t.language=json_extract(ref.value,'$.language') AND t.revision=json_extract(ref.value,'$.revision') AND t.stamp=json_extract(ref.value,'$.stamp')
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
