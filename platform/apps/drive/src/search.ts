/**
 * Search behind two ports (ADR 0053 decision 8). Full text is D1's FTS5,
 * always on, in Drive's own database. Semantic search is optional: off unless
 * the composition root binds an index and an embedding model. Both answer
 * candidate file ids in one workspace; Drive then checks each against the
 * caller, so an index can never widen what someone sees.
 */
export interface FullTextIndex {
  put(orgId: string, fileId: string, name: string, body: string): Promise<void>;
  remove(fileIds: string[]): Promise<void>;
  query(orgId: string, query: string, limit: number): Promise<string[]>;
}

export interface SemanticIndex {
  put(orgId: string, fileId: string, text: string): Promise<void>;
  remove(orgId: string, fileIds: string[]): Promise<void>;
  query(orgId: string, text: string, limit: number): Promise<string[]>;
}

/** FTS5 terms from what a person typed: words only, each quoted, so no query syntax gets through. */
export function ftsQuery(input: string): string | null {
  const tokens: string[] = [];
  for (const chunk of input.toLowerCase().match(/"[^"]*"|[^"\s]+/gu) ?? []) {
    const words = chunk.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) continue;
    if (chunk.startsWith('"')) tokens.push('"' + words.join(" ") + '"');
    else for (const word of words) tokens.push('"' + word + '"*');
    if (tokens.length >= 8) break;
  }
  return tokens.length ? tokens.slice(0, 8).join(" ") : null;
}

// A previous Worker can still issue a write between a rolling migration
// and activation. Always verify file_id at the stored FTS row. Scan for a
// replacement only on a missed or stale locator. Never touch a reused row.
export const documentRow = (id: string) => `coalesce(
 (SELECT t.rowid FROM files_search_locator k CROSS JOIN file_text t
   WHERE k.file_id=${id} AND t.rowid=k.doc AND t.file_id=k.file_id),
 (SELECT t.rowid FROM file_text t WHERE t.file_id=${id} LIMIT 1))`;

export function d1FullText(db: D1Database): FullTextIndex {
  return {
    async put(orgId, fileId, name, body) {
      await db.batch([
        db.prepare(`DELETE FROM file_text WHERE rowid=${documentRow("?1")} AND file_id=?1`).bind(fileId),
        db.prepare("INSERT INTO file_text (name, body, file_id, org_id) VALUES (?, ?, ?, ?)").bind(name, body, fileId, orgId),
        // The automatic FTS rowid is the greatest rowid in this serialized
        // transaction. Read it back including the file id, so a stale mapping
        // from an older Worker cannot replace another file's text.
        db.prepare(`INSERT OR REPLACE INTO files_search_locator(doc,file_id)
          SELECT rowid,file_id FROM file_text ORDER BY rowid DESC LIMIT 1`),
      ]);
    },
    async remove(fileIds) {
      for (let i = 0; i < fileIds.length; i += 90) {
        const chunk = fileIds.slice(i, i + 90);
        const ids = JSON.stringify(chunk);
        await db.batch([
          db
            .prepare(
              `DELETE FROM file_text WHERE rowid IN (
            SELECT ${documentRow("j.value")} FROM json_each(?1) j
          ) AND file_id IN (SELECT value FROM json_each(?1))`,
            )
            .bind(ids),
          db.prepare("DELETE FROM files_search_locator WHERE file_id IN (SELECT value FROM json_each(?))").bind(ids),
        ]);
      }
    },
    async query(orgId, query, limit) {
      const q = ftsQuery(query);
      if (!q) return [];
      const { results } = await db
        .prepare("SELECT file_id FROM file_text WHERE file_text MATCH ? AND org_id = ? ORDER BY rank LIMIT ?")
        .bind(q, orgId, limit)
        .all<{ file_id: string }>();
      return results.map((r) => r.file_id);
    },
  };
}

/** The two bindings the semantic adapter needs, typed as narrowly as Drive uses them. */
export interface EmbeddingModel {
  embed(texts: string[]): Promise<number[][]>;
}
export interface VectorIndex {
  upsert(vectors: { id: string; values: number[]; namespace: string }[]): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
  query(values: number[], opts: { topK: number; namespace: string }): Promise<{ matches: { id: string }[] }>;
}

/**
 * Vectorize with one namespace per workspace, so a query can only ever
 * return that workspace's vectors (an index holds at most 50 000
 * namespaces on Workers Paid; past that, a second index).
 */
export function vectorSemantic(index: VectorIndex, model: EmbeddingModel): SemanticIndex {
  return {
    async put(orgId, fileId, text) {
      const [values] = await model.embed([text.slice(0, 2000)]);
      if (values) await index.upsert([{ id: fileId, values, namespace: orgId }]);
    },
    async remove(_orgId, fileIds) {
      if (fileIds.length) await index.deleteByIds(fileIds);
    },
    async query(orgId, text, limit) {
      const [values] = await model.embed([text]);
      if (!values) return [];
      return (await index.query(values, { topK: Math.min(limit, 50), namespace: orgId })).matches.map((m) => m.id);
    },
  };
}

/** Deterministic and offline: bag-of-words cosine over hashed buckets. Good enough to test the port. */
export function memorySemantic(): SemanticIndex {
  const rows = new Map<string, { org: string; v: number[] }>();
  const embed = (t: string) => {
    const v = new Array<number>(64).fill(0);
    for (const w of t
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)) {
      let h = 0;
      for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
      v[h % 64]! += 1;
    }
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n);
  };
  return {
    async put(org, fileId, text) {
      rows.set(fileId, { org, v: embed(text) });
    },
    async remove(_org, ids) {
      for (const id of ids) rows.delete(id);
    },
    async query(org, text, limit) {
      const q = embed(text);
      return [...rows.entries()]
        .filter(([, r]) => r.org === org)
        .map(([id, r]) => ({ id, s: r.v.reduce((s, x, i) => s + x * q[i]!, 0) }))
        .filter((r) => r.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, limit)
        .map((r) => r.id);
    },
  };
}
