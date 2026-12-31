import {
  LinkedCommand,
  objectUrnFromReference,
  parseUrn,
  type FileLinkCard,
  type FilesContext,
  type LinkedDetails,
  type LinkedReplies,
} from "@admetos/contracts";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, canWrite, type Person } from "./core/identity.js";
import { checkLocation } from "./organize.js";
import { canonicalJson, constantTimeEqual, hmacSha256Hex, newId } from "./util.js";

const missing = () => new DriveError("not_found", "The linked item is unavailable");
const stale = () => new DriveError("conflict", "The provider or item changed. Review it again.");
const limit = 8;
type Row = { id: string; urn: string | null; installation: string | null; location: string };

function allowed(p: Person, a: LinkedCommand) {
  if (!canRead(p) || p.guest || ("actor" in a && (a.actor.person !== p.userId || a.actor.workspace !== p.orgId))) throw missing();
  if ((a.op === "pinLinked" || a.op === "removeLinked") && !canWrite(p)) throw missing();
}

async function rows(d: Drive, p: Person, a: Extract<LinkedCommand, { op: "linkedItems" | "openLinked" }>) {
  if (a.op === "linkedItems" && a.location) await checkLocation(d, p, a.location);
  const sql = "SELECT id,urn,installation,location FROM files_linked_item WHERE org_id=? AND user_id=?";
  const where = a.op === "openLinked" ? " AND id=?" : " AND id>?" + (a.location ? " AND location=?" : "") + " ORDER BY id LIMIT " + (limit + 1);
  const args = a.op === "openLinked" ? [a.id] : [a.cursor ?? "", ...(a.location ? [a.location] : [])];
  return (
    await d.db
      .prepare(sql + where)
      .bind(p.orgId, p.userId, ...args)
      .all<Row>()
  ).results;
}

/** Only the private web binding receives identifiers for Events. Stored
 * identifiers are never returned by the browser action endpoint. */
export async function referenceIndex(d: Drive, p: Person, input: LinkedCommand) {
  const parsed = LinkedCommand.safeParse(input);
  if (!parsed.success) throw missing();
  const a = parsed.data;
  allowed(p, a);
  if (a.op === "removeLinked") return [];
  if (a.op === "previewLinked" || a.op === "pinLinked") {
    const urn = objectUrnFromReference(a.reference);
    if (!urn || parseUrn(urn)?.app === "drive") throw missing();
    return [urn];
  }
  const data = await rows(d, p, a);
  return [...new Set(data.slice(0, limit).flatMap((r) => (r.urn ? [r.urn] : [])))];
}
async function resolve(d: Drive, p: Person, where: string, urn: string | null, cards: FileLinkCard[], installed?: string | null) {
  if (!urn || !d.fileTarget) return;
  const parsed = parseUrn(urn);
  const card = cards.find((c) => c.urn === urn);
  if (!parsed || parsed.app === "drive" || !card?.title.trim() || card.title.length > 200 || !card.event) return;
  const product = await d.fileTarget(p.orgId, urn).catch(() => null);
  if (
    !product ||
    !product.epoch ||
    !product.name ||
    product.app !== parsed.app ||
    product.is !== card.is ||
    (installed !== undefined && installed !== product.epoch) ||
    !URL.canParse(product.url)
  )
    return;
  const url = new URL(product.url);
  if (url.protocol !== "https:" || url.username || url.password || url.href.length > 2048) return;
  const proof = await hmacSha256Hex(d.urlSecret, "files.link.v1\n" + canonicalJson({ org: p.orgId, user: p.userId, where, card, product }));
  const detail: LinkedDetails = { provider: product.name, kind: card.is, name: card.title, origin: url.origin, proof };
  return { detail, product, url: url.href };
}

export async function handleLinked(d: Drive, p: Person, a: LinkedCommand, c: FilesContext): Promise<LinkedReplies[keyof LinkedReplies]> {
  allowed(p, a);
  const cards = c.cards ?? [];
  if (a.op === "removeLinked") {
    await d.db.prepare("DELETE FROM files_linked_item WHERE org_id=? AND user_id=? AND id=?").bind(p.orgId, p.userId, a.id).run();
    return null;
  }
  if (a.op === "previewLinked" || a.op === "pinLinked") {
    const urn = objectUrnFromReference(a.reference);
    await checkLocation(d, p, a.location);
    const r = await resolve(d, p, a.location, urn, cards);
    if (!r || !urn) throw missing();
    if (a.op === "previewLinked") return r.detail;
    if (!constantTimeEqual(a.proof, r.detail.proof)) throw stale();
    const id = newId("lnk");
    const pinned = await d.db
      .prepare(
        `INSERT INTO files_linked_item(id,org_id,user_id,location,urn,app_id,installation,created_at)
    SELECT ?1,?2,?3,?4,?5,?6,?7,?8
    WHERE (SELECT count(*) FROM files_linked_item WHERE org_id=?2 AND user_id=?3 AND location=?4 AND urn IS NOT ?5)<100
      AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=?2 AND deleting=1)
      AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?2 AND user_id=?3)
      AND (substr(?4,1,4)<>'fld_' OR EXISTS (SELECT 1 FROM folder WHERE id=?4 AND org_id=?2 AND trashed_at IS NULL))
    ON CONFLICT(org_id,user_id,location,urn) DO UPDATE SET installation=excluded.installation
    RETURNING id`,
      )
      .bind(id, p.orgId, p.userId, a.location, urn, r.product.app, r.product.epoch, d.now())
      .first<{ id: string }>();
    if (!pinned) throw new DriveError("conflict", "This folder is full or unavailable");
    return { id: pinned.id };
  }
  const data = await rows(d, p, a);
  if (a.op === "openLinked") {
    const row = data[0];
    if (!row) throw missing();
    const r = await resolve(d, p, row.location, row.urn, cards, row.installation);
    if (!r) throw missing();
    if (!constantTimeEqual(a.proof, r.detail.proof)) throw stale();
    return { url: r.url };
  }
  const items = await Promise.all(
    data.slice(0, limit).map(async (row) => {
      const r = await resolve(d, p, row.location, row.urn, cards, row.installation);
      return r ? { id: row.id, target: r.detail } : { id: row.id };
    }),
  );
  return { items, ...(data.length > limit ? { cursor: items.at(-1)!.id } : {}) };
}
