import type { CoeditCommand, CoeditKind, CoeditReplies } from "@admetos/contracts";
import { enforce, permissions } from "./access/authority.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { currentActor } from "./current.js";

const denied = () => new DriveError("forbidden", "Only current editors can take part");
const changed = () => new DriveError("conflict", "Check the current version before continuing");
const formats: Record<CoeditKind, [string, string]> = {
  document: ["docx", "wordprocessingml.document"],
  workbook: ["xlsx", "spreadsheetml.sheet"],
  presentation: ["pptx", "presentationml.presentation"],
};
export async function handleCoedit(d: Drive, p: Person, a: CoeditCommand): Promise<CoeditReplies[keyof CoeditReplies]> {
  if (p.guest || p.consent) throw denied();
  if (!d.coedit) throw new DriveError("unavailable", "Shared editing is unavailable");
  const user = p.userId;
  const run = async () => {
    const room = d.coedit!(JSON.stringify(["office", p.orgId, a.id, a.version]));
    const reply = await room.office({ input: a, user });
    if ("error" in reply) throw new DriveError(reply.error, "Check access, the version and other editors’ pending changes");
    return reply.value;
  };
  // Leaving or releasing a failed publication can never read session data.
  if (a.op === "coLeave" || (a.op === "coFinish" && !a.published)) {
    await run();
    return { ok: true };
  }
  const current = await currentActor(d, p);
  if (current?.kind !== "person") throw denied();
  p = current;
  const found = await visibleItem(d, p, a.id),
    file = found?.file;
  if (!file || !found.writable || file.space.kind === "app") throw denied();
  if (a.op === "coFinish") {
    // The upload path owns compare-and-swap, scanning, quota and the durable
    // audit of the new file. Credit a live session only for the publisher's
    // own immediate successor to the base, never an unrelated upload.
    if (
      !a.published ||
      a.published !== file.versionId ||
      !(await d.db
        .prepare(
          `SELECT 1 FROM file_version b JOIN file_version n ON n.file_id=b.file_id AND n.org_id=b.org_id AND n.version=b.version+1
        WHERE b.org_id=? AND b.file_id=? AND b.id=? AND n.id=? AND n.created_by_type='user' AND n.created_by=?`,
        )
        .bind(p.orgId, a.id, a.version, a.published, user)
        .first())
    )
      throw changed();
    const done = await run();
    if (!("contributors" in done)) throw changed();
    const version = a.published;
    await d.db.batch([
      ...done.contributors.map((id) => auditStmt(d, p.orgId, { type: "user", id }, "live.contributed", a.id, { version })),
      auditStmt(d, p.orgId, actorOf(p), "live.published", a.id, { version, base: a.version }),
    ]);
    return { ok: true };
  }
  if (file.versionId !== a.version) {
    if (a.op === "coSync") return { state: "changed" };
    throw changed();
  }
  const format = (Object.entries(formats) as [CoeditKind, [string, string]][]).find(
    ([, [ext, suffix]]) =>
      file.name.toLowerCase().endsWith("." + ext) &&
      (file.mediaType === "application/zip" || file.mediaType === "application/vnd.openxmlformats-officedocument." + suffix),
  );
  if (!format || (a.op === "coJoin" && a.kind !== format[0])) throw new DriveError("invalid", "Choose a compatible document");
  if (
    await d.db
      .prepare("SELECT 1 FROM files_content_lock WHERE file_id=? AND (expires_at IS NULL OR expires_at>?)")
      .bind(a.id, d.now())
      .first()
  )
    throw changed();
  if (a.op === "coSync") {
    if ((await permissions(d, p, a.id)).denied.some((k) => k === "copy" || k === "download")) throw denied();
    const reply = await run();
    if (!("state" in reply)) throw changed();
    return reply;
  }
  await enforce(d, p, p.orgId, a.id, ["download", "copy"]);
  const reply = await run();
  if (a.op === "coJoin") {
    if (!("ticket" in reply)) throw changed();
    await auditStmt(d, p.orgId, actorOf(p), "live.joined", a.id, { version: a.version, editor: a.kind }).run();
    return reply;
  }
  if (!("lease" in reply)) throw changed();
  return reply;
}
