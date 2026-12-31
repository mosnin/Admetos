import type { FileReceipt, ReceiptCommand, ReceiptCursor, ReceiptReplies, UploadLinkReview } from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import type { Principal } from "./core/identity.js";
import { uploadLinkScope } from "./sharing/link-policy.js";

const iso = (ms: number) => new Date(ms).toISOString();
const perLink = 50,
  perFolder = 12;
const lifetime = 30 * 86400000;
const noRequest = () => new DriveError("not_found", "This upload link isn't available here");
type Row = {
  id: string;
  created_at: number;
  expires_at: number;
  mine: number;
  max_files: number;
  max_bytes: number;
  active: string | null;
  used_files: number | null;
  used_bytes: number | null;
  note: string | null;
  holds: number;
  held: number;
  received: number;
  total: number;
  blocked: number;
};
const statement = `SELECT r.id,r.created_at,r.expires_at,r.maker=?3 AS mine,r.max_files,r.max_bytes,
 s.id AS active,s.used_files,s.used_bytes,s.note,
 (SELECT count(*) FROM upload u WHERE u.by_id=r.id AND u.org_id=r.org_id AND u.by_type='link' AND u.status IN ('open','completing')) AS holds,
 (SELECT coalesce(sum(u.bytes),0) FROM upload u WHERE u.by_id=r.id AND u.org_id=r.org_id AND u.by_type='link' AND u.status IN ('open','completing')) AS held,
 (SELECT count(*) FROM files_receipt e WHERE e.request=r.id) AS received,
 (SELECT coalesce(sum(e.bytes),0) FROM files_receipt e WHERE e.request=r.id) AS total,
 (SELECT coalesce(sum(e.blocked),0) FROM files_receipt e WHERE e.request=r.id) AS blocked
 FROM files_intake r LEFT JOIN share s ON s.id=r.id AND s.org_id=r.org_id AND s.target_id=r.folder_id AND s.role='upload'
 WHERE r.org_id=?1 AND r.folder_id=?2 AND (?4=1 OR r.maker=?3) AND r.expires_at>?5`;

function review(r: Row, now: number, paused: boolean): UploadLinkReview {
  const files = Math.max(0, r.max_files - (r.used_files ?? r.received));
  const bytes = Math.max(0, r.max_bytes - (r.used_bytes ?? r.total));
  const state = r.expires_at <= now ? "expired" : !r.active ? "closed" : paused ? "paused" : !files || !bytes ? "full" : "open";
  return {
    id: r.id,
    mine: !!r.mine,
    state,
    created: iso(r.created_at),
    expires: iso(r.expires_at),
    maxFiles: r.max_files,
    maxBytes: r.max_bytes,
    remainingFiles: files,
    remainingBytes: bytes,
    reservedFiles: r.holds,
    reservedBytes: r.held,
    received: r.received,
    receivedBytes: r.total,
    blocked: r.blocked,
    ...(r.note && r.expires_at > now ? { note: r.note } : {}),
  };
}

// This operation never accepts a link token or returns one. Limit history
// for workspace editors to requests they made themselves. A complete
// handoff on the underlying folder drops the former library's receipts.
export async function handleReceipts(
  d: Drive,
  p: Extract<Principal, { kind: "person" }>,
  a: ReceiptCommand,
): Promise<ReceiptReplies[keyof ReceiptReplies]> {
  const { all, paused } = await uploadLinkScope(d, p, a.folder);
  const now = d.now();
  const args = [p.orgId, a.folder, p.userId, +all, now - lifetime];
  const at = a.before?.at ?? Number.MAX_SAFE_INTEGER;
  const end = a.before?.id ?? "";
  if (a.op === "uploadLinks") {
    const links = await d.db
      .prepare(statement + ` AND (r.created_at,r.id)<(?6,?7) ORDER BY r.created_at DESC,r.id DESC LIMIT 13`)
      .bind(...args, at, end)
      .all<Row>();
    const last = links.results[perFolder - 1];
    return {
      items: links.results.slice(0, perFolder).map((r) => review(r, now, paused)),
      ...(last && links.results.length > perFolder ? { next: { id: last.id, at: last.created_at } } : {}),
    };
  }
  // Join only to a clean file still in this folder. Never expose a new
  // destination, new name or a file ID after a move, deletion or block.
  const [link, receipts] = await d.db.batch<Row | ReceiptRow>([
    d.db.prepare(statement + " AND r.id=?6").bind(...args, a.request),
    d.db
      .prepare(
        `SELECT e.id,e.at,e.bytes,e.blocked,f.id AS file,f.name
      FROM files_receipt e JOIN files_intake r ON r.id=e.request
      LEFT JOIN file f ON f.id=e.file_id AND f.org_id=r.org_id AND f.folder_id=r.folder_id
        AND f.trashed_at IS NULL AND f.scan='clean' AND e.blocked=0
      WHERE r.org_id=?1 AND r.folder_id=?2 AND (?4=1 OR r.maker=?3) AND r.expires_at>?5
        AND r.id=?6 AND (e.at,e.id)<(?7,?8) ORDER BY e.at DESC,e.id DESC LIMIT 51`,
      )
      .bind(...args, a.request, at, end),
  ]);
  const row = link?.results[0] as Row | undefined;
  if (!row || !receipts) throw noRequest();
  const entries = receipts.results as ReceiptRow[];
  const items: FileReceipt[] = entries.slice(0, perLink).map((e) => ({
    at: iso(e.at),
    bytes: e.bytes,
    result: e.blocked ? "blocked" : e.file ? "delivered" : "unavailable",
    ...(e.file && e.name ? { file: { id: e.file, name: e.name } } : {}),
  }));
  const last = entries[perLink - 1];
  const next: ReceiptCursor | undefined = last && entries.length > perLink ? { id: last.id, at: last.at } : undefined;
  return { request: review(row, now, paused), items, ...(next ? { next } : {}) };
}
type ReceiptRow = { id: string; at: number; bytes: number; blocked: number; file: string | null; name: string | null };
