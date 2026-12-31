import { CellIndex, cellAt, type Block, type Cell } from "./cell-index.js";
import type { FileTextLocation } from "@admetos/contracts";
import type { Drive } from "./core/context.js";

// Offsets are 1-based Unicode code points (SQLite instr), not UTF-8
// bytes or JavaScript code units. Include the end and never use an
// unindexed adjacent cell as a fallback for a missing position.
type Section = [start: number, end: number, kind: FileTextLocation["kind"], number: number, name?: string];
export type MappedText = { text: string; sections: Section[]; cells: (Block | Cell)[]; clipped: boolean };
export const emptyMap = (): MappedText => ({ text: "", sections: [], cells: [], clipped: false });
export function characters(value: string) {
  let n = 0;
  for (const _ of value) n++;
  return n;
}

// Keep precise locations independent of the size of a sheet's values.
// Only worksheet groups are retained while reading a large XML part.
export class TextMap {
  result = emptyMap();
  private cellIndex = new CellIndex();
  private length = 0;
  finish() {
    this.result.cells = this.cellIndex.finish();
    return this.result;
  }
  private section?: Section;
  private next = "";
  constructor(private limit: number) {}
  get full() {
    return this.result.text.length >= this.limit;
  }
  begin(kind: Section[2], number: number, name?: string) {
    this.section = undefined;
    this.newline();
    if (this.result.sections.length < 7000) this.section = name ? [0, 0, kind, number, name.slice(0, 100)] : [0, 0, kind, number];
  }
  end() {
    this.section = undefined;
    this.newline();
  }
  newline() {
    if (this.result.text) this.next = "\n";
  }
  append(raw: string, cell?: [row: number, column: number]) {
    if (!raw) return;
    if (this.full) {
      this.result.clipped = true;
      return;
    }
    // Remove document-controlled delimiters before deriving positions.
    const text = raw
      .replace(/[\u0000\ue5e2\ue5e3]/g, " ")
      .replace(/[ \t\r]+/g, " ")
      .replace(/ *\n */g, "\n")
      .trim();
    if (!text) return;
    const prefix = this.next;
    this.next = " ";
    const available = this.limit - this.result.text.length - prefix.length;
    if (available <= 0) {
      this.result.clipped = true;
      return;
    }
    let kept = text.slice(0, available);
    if (kept.length < text.length) {
      this.result.clipped = true;
      if (/[\ud800-\udbff]$/.test(kept)) kept = kept.slice(0, -1);
    }
    if (!kept) return;
    this.result.text += prefix + kept;
    const start = this.length + prefix.length + 1;
    this.length = start - 1 + characters(kept);
    if (this.section) {
      if (this.section[0] === 0) {
        this.section[0] = start;
        this.result.sections.push(this.section);
      }
      this.section[1] = this.length;
      if (cell && !this.cellIndex.add(start, this.length, ...cell)) this.result.clipped = true;
    }
  }
}

export function pageMap(pages: string[], limit: number, recognized?: ReadonlySet<number>) {
  const out = emptyMap();
  let end = 0;
  for (const [i, str] of pages.entries()) {
    const page = str.replace(/[\u0000\ue5e2\ue5e3]/g, " ").trim();
    if (!page) continue;
    const gap = out.text ? "\n\n" : "";
    const available = limit - out.text.length - gap.length;
    if (available <= 0) {
      out.clipped = true;
      break;
    }
    const kept = page.slice(0, available);
    if (kept.length !== page.length) out.clipped = true;
    out.text += gap + kept;
    const start = end + gap.length + 1;
    end = start - 1 + characters(kept);
    if (out.sections.length < 1000)
      out.sections.push(recognized?.has(i + 1) ? [start, end, "page", i + 1, "recognized"] : [start, end, "page", i + 1]);
  }
  return out;
}

// FTS chooses a passage, so align the link with that passage, even if
// the same words occur much earlier. Avoid returning the body across D1.
export const matchOffset = `(instr(body,snippet(file_text,1,'','','',18))+
  nullif(instr(snippet(file_text,1,char(58850,58851),'','',18),char(58850,58851)),0)-1)`;
export type Point = [id: string, version: string, offset: number];

/** Only called with a page of authorized file revisions, never arbitrary
 * caller-supplied object keys. Replaced revisions cannot supply a label. */
export async function lookupLocations(d: Drive, org: string, points: Point[]) {
  const output = new Map<number, FileTextLocation>();
  if (!points.length) return output;
  const rows = await d.db
    .prepare(
      `WITH requested AS MATERIALIZED (
    SELECT key n,json_extract(value,'$[0]') id,json_extract(value,'$[1]') version,
      json_extract(value,'$[2]') at FROM json_each(?2)
   )
   SELECT r.n,r.at,
    (SELECT value FROM json_each(m.sections)
      WHERE r.at BETWEEN json_extract(value,'$[0]') AND json_extract(value,'$[1]') LIMIT 1) part,
    (SELECT value FROM json_each(m.cells)
      WHERE r.at BETWEEN coalesce(json_extract(value,'$.from'),json_extract(value,'$[0]'))
        AND coalesce(json_extract(value,'$.to'),json_extract(value,'$[1]')) LIMIT 1) cell
   FROM requested r CROSS JOIN file f JOIN file_version v ON v.id=f.version_id AND v.file_id=f.id
   JOIN files_text_map m ON m.object_key=v.object_key
   WHERE f.id=r.id AND f.org_id=?1 AND f.version_id=r.version AND f.scan='clean'
     AND v.scan='clean' AND f.trashed_at IS NULL AND r.at>0`,
    )
    .bind(org, JSON.stringify(points))
    .all<{ n: number; at: number; part: string | null; cell: string | null }>();
  for (const row of rows.results) {
    if (!row.part) continue;
    const [, , kind, number, name] = JSON.parse(row.part) as Section;
    if (kind === "worksheet") {
      const cell = row.cell ? cellAt(row.cell, row.at) : undefined;
      output.set(row.n, { kind, number, name: name ?? "Sheet " + number, ...(cell ? { cell: { row: cell[2], column: cell[3] } } : {}) });
    } else output.set(row.n, { kind, number });
  }
  return output;
}
export async function backfillLocations(d: Drive) {
  await d.db
    .prepare(
      `UPDATE preview SET state='pending',attempts=0,claimed_at=NULL,created_at=?,places_ready=0
   WHERE object_key IN (SELECT object_key FROM preview
    WHERE places_ready=1 AND state='done' AND text_bytes IS NOT NULL AND media_type='application/zip'
    ORDER BY created_at,object_key LIMIT 2)`,
    )
    .bind(d.now())
    .run();
  await d.db
    .prepare(
      `UPDATE preview SET state='pending',attempts=0,claimed_at=NULL,created_at=?
   WHERE object_key IN (SELECT p.object_key FROM preview p WHERE p.places_ready=0 AND p.state='done' AND p.text_bytes IS NOT NULL
    AND p.media_type IN ('application/zip','application/pdf') AND NOT EXISTS (
      SELECT 1 FROM files_text_map m WHERE m.object_key=p.object_key)
    ORDER BY p.created_at,p.object_key LIMIT 4)`,
    )
    .bind(d.now())
    .run();
}
