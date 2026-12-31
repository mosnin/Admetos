import { outboundTraceparent } from "@admetos/sdk/trace";
import type { Drive } from "../core/context.js";
import type { Actor } from "../core/identity.js";
import { auditStmt } from "../core/journal.js";
import { abort, claimStranded } from "../uploads/abort.js";
import type { UploadRow } from "../uploads/record.js";

/**
 * End the uploads still open through these file requests, giving back the space they reserved. One being
 * completed is ended too once its completion is stranded (no answer for five minutes), claimed the way the
 * sweep claims it; one still being completed was accepted while its request stood, and lands.
 */
/**
 * A backstop: every trash ends its files' edit links inside its own transaction (`endEditLinksStmts`), and this
 * catches any left over, after every trash and in the sweep, ending them and aborting their uploads still open.
 */
export async function endTrashedEditLinks(d: Drive, orgId: string | null, actor: Actor): Promise<void> {
  // Every one, a page at a time, before the trash returns: a link left standing would come back to life on a restore,
  // handing someone outside the workspace write access again. Each page deletes what it read, so the next read moves on.
  for (;;) {
    const { results } = await d.db
      .prepare(
        `SELECT s.id, s.org_id, s.target_id FROM share s JOIN file f ON f.id = s.target_id
         WHERE (? IS NULL OR s.org_id = ?) AND s.target_kind = 'file' AND s.grantee_kind = 'link' AND s.role = 'editor' AND f.trashed_at IS NOT NULL LIMIT ?`,
      )
      .bind(orgId, orgId, END_LINKS_PAGE)
      .all<{ id: string; org_id: string; target_id: string }>();
    if (!results.length) return;
    await d.db.batch(
      results.flatMap((s) => [
        d.db.prepare("DELETE FROM share WHERE id = ?").bind(s.id),
        auditStmt(
          d,
          s.org_id,
          actor,
          "file.unshared",
          s.target_id,
          { share: s.id, reason: "trashed" },
          { when: "changes() > 0", args: [] },
        ),
      ]),
    );
    await abortRequestUploads(
      d,
      results.map((s) => s.id),
    );
    if (results.length < END_LINKS_PAGE) return;
  }
}

const END_LINKS_PAGE = 100;

/**
 * The statements that end the edit links of the files a trash just trashed, for the trash's own batch: the
 * revocation's audit rows, then the deletes, committed with the trash or not at all, so no restore can land in
 * between and keep a link alive. `files` selects candidate file ids; only those now in the trash count.
 */
export function endEditLinksStmts(d: Drive, orgId: string, actor: Actor, files: { sql: string; args: unknown[] }): D1PreparedStatement[] {
  const links = `FROM share WHERE org_id = ? AND target_kind = 'file' AND grantee_kind = 'link' AND role = 'editor'
    AND target_id IN (SELECT id FROM file WHERE trashed_at IS NOT NULL AND id IN (${files.sql}))`;
  return [
    d.db
      .prepare(
        `INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)
         SELECT 'aud_' || lower(hex(randomblob(12))), ?, org_id, ?, ?, 'file.unshared', target_id, json_object('share', id, 'reason', 'trashed'), ? ${links}`,
      )
      .bind(d.now(), actor.type, actor.id, outboundTraceparent() ?? null, orgId, ...files.args),
    d.db.prepare(`DELETE ${links}`).bind(orgId, ...files.args),
  ];
}

/** After a trash: end the uploads still open through edit links it ended, and catch any link a trash left (the sweep does too). */
export async function afterTrash(d: Drive, orgId: string, actor: Actor): Promise<void> {
  const { results } = await d.db
    .prepare(
      "SELECT * FROM upload WHERE org_id = ? AND by_type = 'link' AND status IN ('open', 'completing') AND NOT EXISTS (SELECT 1 FROM share WHERE id = upload.by_id)",
    )
    .bind(orgId)
    .all<UploadRow>();
  for (const u of results) {
    if (u.status === "open") await abort(d, u);
    else if (await claimStranded(d, u)) await abort(d, u, "completing");
  }
  await endTrashedEditLinks(d, orgId, actor);
}

export async function abortRequestUploads(d: Drive, shareIds: string[]): Promise<void> {
  for (const id of shareIds) {
    const { results } = await d.db
      .prepare("SELECT * FROM upload WHERE by_type = 'link' AND by_id = ? AND status IN ('open', 'completing')")
      .bind(id)
      .all<UploadRow>();
    for (const u of results) {
      if (u.status === "open") await abort(d, u);
      else if (await claimStranded(d, u)) await abort(d, u, "completing");
    }
  }
}

/**
 * How many file requests' open uploads a team's deletion ends at once. Any beyond are refused on their next
 * call (their request is gone) and given back when they expire.
 */
export const REQUEST_UPLOADS_SWEPT = 200;
