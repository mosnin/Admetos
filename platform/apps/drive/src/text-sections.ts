import { createLogger } from "@admetos/sdk/trace";
import type { Drive } from "./core/context.js";

const log = createLogger("drive");
export const firstTextBytes = 512 * 1024;
export const searchableBytes = 8 * 1024 ** 2;
export const sectionBytes = 256 * 1024;
const overlap = 2048;
const perRead = 4 * sectionBytes;
const retryDelay = 5 * 60 * 1000;

type Task = { through: number; goal: number; version_id: string; attempts: number };
const active = `EXISTS(SELECT 1 FROM file f
  WHERE f.id=files_search_tail.file_id AND f.version_id=files_search_tail.version_id
    AND f.org_id=files_search_tail.org_id AND f.scan='clean' AND f.trashed_at IS NULL
    AND f.indexed_version=f.version_id)`;
const owned = `file_id=?1 AND version_id=?2 AND lease=?3 AND through=?4 AND ${active}`;

// Fetch at most one MiB plus overlap at a time. Keep adjacent words and
// UTF-8 characters around each boundary in the same FTS document. Every
// insert and the progress update use the same lease and D1 transaction.
async function writePage(d: Drive, id: string, task: Task, lease: string) {
  const { version_id, through, goal } = task;
  const key = await d.db
    .prepare("SELECT object_key,bytes FROM file_version WHERE id=? AND file_id=? AND scan='clean'")
    .bind(version_id, id)
    .first<{ object_key: string; bytes: number }>();
  if (!key || key.bytes < goal) throw new Error("Revision unavailable");
  const offset = through - overlap,
    end = Math.min(goal, through + perRead),
    length = end - offset;
  const object = await d.blobs.get(key.object_key, { offset, length });
  if (!object) throw new Error("Document unavailable");
  const bytes = new Uint8Array(await new Response(object.body).arrayBuffer());
  if (object.size !== key.bytes || bytes.length !== length) throw new Error("Incomplete document range");
  const decoder = new TextDecoder();
  const stmts: D1PreparedStatement[] = [];
  const args = [id, version_id, lease, through];
  for (let pos = through; pos < end; pos += sectionBytes) {
    const slice = bytes.subarray(pos - overlap - offset, Math.min(pos + sectionBytes, end) - offset);
    const body = decoder.decode(slice).replaceAll("\0", " ");
    stmts.push(
      d.db
        .prepare(
          `INSERT INTO files_search_piece(file_id,start_byte)
     SELECT ?1,?5 FROM files_search_tail WHERE ${owned}`,
        )
        .bind(...args, pos),
      d.db
        .prepare(
          `INSERT INTO file_text_more(rowid,body)
     SELECT doc,?3 FROM files_search_piece WHERE file_id=?1 AND start_byte=?2 AND changes()=1`,
        )
        .bind(id, pos, body),
    );
  }
  stmts.push(d.db.prepare(`UPDATE files_search_tail SET through=?5,attempts=0,next_at=0,lease=NULL WHERE ${owned}`).bind(...args, end));
  const result = await d.db.batch(stmts);
  return end < goal && !!result.at(-1)?.meta.changes;
}

export async function indexSections(d: Drive, id: string, version: string, pages = 8, retry = false) {
  for (let i = 0; i < pages; i++) {
    const lease = crypto.randomUUID(),
      now = d.now();
    try {
      const task = await d.db
        .prepare(
          `UPDATE files_search_tail SET lease=?3,next_at=?4,
      attempts=CASE WHEN attempts>=3 THEN 1 ELSE attempts+1 END
      WHERE file_id=?1 AND version_id=?2 AND through<goal AND next_at<=?5 AND (attempts<3 OR ?6)
       AND ${active} RETURNING through,goal,version_id,attempts`,
        )
        .bind(id, version, lease, now + retryDelay, now, retry && i === 0 ? 1 : 0)
        .first<Task>();
      if (!task || !(await writePage(d, id, task, lease))) return;
    } catch {
      // Don't include SQL, document contents or R2 keys in diagnostics.
      // Retain the last completed offset for automatic retry after the lease.
      log.warn("Files text indexing interrupted", { sectionBatch: i + 1 });
      return;
    }
  }
}

export async function continueSections(d: Drive) {
  const tasks = await d.db
    .prepare(
      `SELECT file_id,version_id FROM files_search_tail
  WHERE through<goal AND attempts<3 AND next_at<=?1 AND ${active} ORDER BY next_at,file_id LIMIT 8`,
    )
    .bind(d.now())
    .all<{ file_id: string; version_id: string }>();
  for (const row of tasks.results) await indexSections(d, row.file_id, row.version_id, 1);
}

type Bind = (s: string) => string;
const tokens = (query: string) => query.match(/"[^"]+"\*?/g) ?? [];

// The original document covers titles and the first section. A complete
// quoted phrase must be present in one overlapping window. Independent
// words, in contrast, can each appear in any part of the file.
export function textHits(query: string, bind: Bind, placeholder = bind(query)) {
  const atoms = tokens(query);
  const one = `SELECT file_id FROM file_text WHERE org_id=?1 AND file_text MATCH ${placeholder}
 UNION ALL SELECT p.file_id FROM file_text_more m
   JOIN files_search_piece p ON p.doc=m.rowid JOIN files_search_tail s ON s.file_id=p.file_id
   WHERE s.org_id=?1 AND file_text_more MATCH ${placeholder}`;
  if (atoms.length < 2) return one;
  const terms = bind(JSON.stringify(atoms));
  return (
    one +
    ` UNION ALL SELECT hit FROM (
   SELECT t.file_id hit,term.key k FROM json_each(${terms}) term CROSS JOIN file_text t
    WHERE file_text MATCH term.value AND t.org_id=?1 AND t.file_id IN (SELECT file_id FROM files_search_tail WHERE org_id=?1)
   UNION ALL
   SELECT p.file_id hit,term.key k FROM json_each(${terms}) term CROSS JOIN file_text_more m
     JOIN files_search_piece p ON p.doc=m.rowid JOIN files_search_tail s ON s.file_id=p.file_id
    WHERE file_text_more MATCH term.value AND s.org_id=?1
 ) GROUP BY hit HAVING count(DISTINCT k)=json_array_length(${terms})`
  );
}

// FTS limits snippets in tokens, so separators can still fill hundreds
// of KiB. Clip around the first match inside SQLite before crossing D1.
export function matchSnippet(table: "file_text" | "file_text_more") {
  const marker = "char(58850,58851)";
  const sample = "snippet(" + table + "," + (table === "file_text" ? 1 : 0) + "," + marker + ",'','…',18)";
  return "substr(" + sample + ",max(1,instr(" + sample + "," + marker + ")-78),330)";
}
export function cleanExcerpt(text:string,document=false){
  const marker=String.fromCharCode(58850,58851);
  const pos=text.indexOf(marker);
  if(pos>=0){
    // Do not show the last line of a previous worksheet or slide as
    // the opening of a match. Leave room for the term on small screens.
    const line=document?text.lastIndexOf("\n",pos)+1:0;
    const max=document?16:48;
    const prefix=text.slice(line,pos).replace(/\s+/g," ");
    const cut=prefix.length>max?prefix.indexOf(" ",prefix.length-max):-1;
    const end=document?text.indexOf("\n",text.lastIndexOf(marker)):-1;
    text=(prefix.length>max?"…"+(cut<0?"":prefix.slice(cut+1)):prefix)+text.slice(pos,end<0?undefined:end);
  }
  return text.replaceAll(marker,"").replace(/\s+/g," ").trim().slice(0,260);
}

// Request excerpts for already authorized page items only. Select one
// matching window per file before asking FTS for the body. If separate
// terms are in different windows, show a passage containing one of them.
export async function moreExcerpts(d: Drive, org: string, query: string, ids: string[]) {
  const excerpts = new Map<string, string>();
  const pick = async (terms: string) => {
    const missing = ids.filter((id) => !excerpts.has(id));
    if (!missing.length) return;
    const rows = await d.db
      .prepare(
        `WITH picks AS MATERIALIZED (
     SELECT min(p.doc) doc FROM json_each(?3) j CROSS JOIN files_search_piece p
      JOIN files_search_tail s ON s.file_id=p.file_id JOIN file f ON f.id=s.file_id AND f.version_id=s.version_id
     WHERE p.file_id=j.value AND s.org_id=?2 AND f.scan='clean' AND f.trashed_at IS NULL
     AND p.doc IN (SELECT rowid FROM file_text_more WHERE file_text_more MATCH ?1) GROUP BY p.file_id
    )
    SELECT p.file_id, ${matchSnippet("file_text_more")} AS body FROM picks
     CROSS JOIN files_search_piece p CROSS JOIN file_text_more m
     WHERE p.doc=picks.doc AND m.rowid=p.doc AND file_text_more MATCH ?1`,
      )
      .bind(terms, org, JSON.stringify(missing))
      .all<{ file_id: string; body: string }>();
    for (const hit of rows.results) if (hit.body) excerpts.set(hit.file_id, cleanExcerpt(hit.body));
  };
  await pick(query);
  const atoms = tokens(query);
  if (atoms.length > 1) await pick(atoms.join(" OR "));
  return excerpts;
}
