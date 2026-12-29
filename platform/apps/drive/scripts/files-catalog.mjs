// Read-only sources for Files object reconciliation. Fixed, indexed seeks
// allow an inventory larger than memory. No identifiers are interpolated.
const pageSize = 400;
const versions = (table, owners) => `SELECT object_key AS k, min(org_id) AS org, min(bytes) AS bytes, min(sha256) AS digest,
  count(*) AS refs, ${owners} AS owners,
  min(org_id)=max(org_id) AND min(bytes)=max(bytes) AND min(sha256)=max(sha256) AS consistent
  FROM ${table} WHERE object_key>?1 GROUP BY object_key ORDER BY object_key LIMIT ${pageSize}`;
const seek = (table, extra = "", where = "") =>
  `SELECT object_key AS k, org_id AS org${extra} FROM ${table} WHERE object_key>?1 ${where} ORDER BY object_key LIMIT ${pageSize}`;
const removal = `SELECT ref AS k,org_id AS org FROM file_cleanup WHERE kind='object' AND ref>?1 ORDER BY ref LIMIT ${pageSize}`;
const sources = {
  version: versions("file_version", "sum(counted)"),
  hold: versions("files_hold_archive", "0"),
  draft: seek("files_draft", ",bytes"),
  stage: seek("files_draft_stage"),
  render: seek("files_rendition", ",bytes"),
  transfer: seek(
    "upload AS u",
    `,bytes,parts,status,scan_wait,parts=1 AND EXISTS(
      SELECT 1 FROM upload_part p WHERE p.upload_id=u.id AND p.writing IS NULL AND p.n=1) AS stored`,
    "AND status IN ('open','completing')",
  ),
  preview: seek(
    "preview AS p",
    ",state,text_bytes,thumbnail,EXISTS(SELECT 1 FROM file_version v WHERE v.object_key=p.object_key AND v.org_id=p.org_id) AS linked",
  ),
  cleanup: removal,
  cleanupPreview: removal,
};
export const isCatalogQuery = (sql) => Object.values(sources).includes(sql);
export class InventoryError extends Error {}
export const ensure = (condition, message) => {
  if (!condition) throw new InventoryError(message);
};
export const nonnegative = (n) => Number.isSafeInteger(n) && n >= 0;
const orgPattern = /^org_[a-zA-Z0-9]{32}$/;
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
export const original = (key) => /^o\/org_[a-zA-Z0-9]{32}\/fil_[a-zA-Z0-9]{24}\/ver_[a-zA-Z0-9]{24}$/.test(key);
function checkKey(kind, { k, org }) {
  ensure(
    typeof k === "string" && typeof org === "string" && orgPattern.test(org) && k.split("/")[1] === org,
    "An object key does not belong to its D1 organization.",
  );
  const [prefix, , suffix, more] = k.split("/");
  const temp = (prefix === "drafts" || prefix === "renders") && more === undefined && uuidPattern.test(suffix ?? "");
  const valid = kind.startsWith("cleanup")
    ? temp || original(k)
    : ["stage", "draft", "render"].includes(kind)
      ? temp && prefix === (kind === "render" ? "renders" : "drafts")
      : original(k);
  ensure(valid, "Unexpected object key in the Files database.");
}

async function* source(kind, query) {
  let after = "";
  for (;;) {
    const rows = await query(sources[kind], after);
    ensure(Array.isArray(rows) && rows.length <= pageSize, "Invalid D1 inventory page.");
    for (const row of rows) {
      checkKey(kind, row);
      const { k } = row;
      ensure(k > after, "Unordered or duplicate D1 keys.");
      after = k;
      if (kind === "cleanupPreview" || kind === "preview") {
        if (kind === "cleanupPreview" && !original(k)) continue;
        const base = "p/" + k.slice(2) + "/";
        // Keep ASCII order within this original's namespace.
        if (kind === "cleanupPreview") {
          yield { kind, k: base + "text" };
          yield { kind, k: base + "thumbnail" };
          continue;
        }
        ensure(row.linked === 1, "A preview points to an unavailable original. Review the cleanup queue.");
        ensure([0, 1].includes(row.thumbnail) && (row.text_bytes === null || nonnegative(row.text_bytes)), "Invalid preview metadata.");
        if (row.text_bytes !== null || row.state === "pending")
          yield { kind, k: base + "text", bytes: row.text_bytes, required: row.text_bytes !== null };
        if (row.thumbnail || row.state === "pending") yield { kind, k: base + "thumbnail", thumb: true, required: !!row.thumbnail };
      } else yield { kind, ...row };
    }
    if (rows.length < pageSize) return;
  }
}

function merge(k, rows) {
  const version = rows.version,
    hold = rows.hold;
  let bytes,
    digest,
    thumb = false,
    required = false;
  if (version || hold) {
    for (const item of [version, hold]) {
      if (!item) continue;
      ensure(
        item.consistent === 1 &&
          /^[a-f0-9]{64}$/.test(item.digest) &&
          nonnegative(item.refs) &&
          item.refs > 0 &&
          item.owners === (item === version ? 1 : 0),
        "Conflicting D1 ownership, digest or version sizes.",
      );
    }
    ensure(
      !version || !hold || (version.bytes === hold.bytes && version.digest === hold.digest),
      "Archived and active references disagree.",
    );
    ensure(!rows.transfer, "An unfinished upload aliases an immutable object.");
    ({ bytes, digest } = version ?? hold);
    required = true;
  } else if (rows.draft || rows.render) {
    bytes = (rows.draft ?? rows.render).bytes;
    required = !!rows.draft || bytes > 0;
    if (!required) bytes = undefined;
  } else if (rows.transfer) {
    const u = rows.transfer;
    bytes = u.bytes;
    required = !!u.stored || !!u.scan_wait;
  } else if (rows.preview) {
    ({ required, thumb = false } = rows.preview);
    bytes = rows.preview.bytes ?? undefined;
  }
  ensure((bytes === undefined || nonnegative(bytes)) && (!required || thumb || bytes !== undefined), "Invalid D1 object size.");
  return { key: k, required, bytes, digest, thumb, rows };
}

// One record per unique R2 key, regardless of copies, old revisions,
// preservation holds, open reservations or pending release jobs.
export async function* catalog(query) {
  const cursors = [];
  for (const kind of Object.keys(sources)) {
    const it = source(kind, query);
    cursors.push({ it, next: await it.next() });
  }
  for (;;) {
    const key = cursors.flatMap((c) => (c.next.done ? [] : [c.next.value.k])).sort()[0];
    if (key === undefined) return;
    const rows = {};
    for (const cursor of cursors) {
      if (!cursor.next.done && cursor.next.value.k === key) {
        rows[cursor.next.value.kind] = cursor.next.value;
        cursor.next = await cursor.it.next();
      }
    }
    yield merge(key, rows);
  }
}
