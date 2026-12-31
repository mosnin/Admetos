import type { DeviceCommand, FileDevice, FileDevicePolicy, FileDevices } from "@admetos/contracts";
import { fileFor } from "./access/authority.js";
import { enforce } from "./access/delivery.js";
import { VIEWER } from "./access/roles.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { constantTimeEqual, hmacSha256Hex, newId } from "./util.js";

const hour = 3600000;
const iso = (n: number) => new Date(n).toISOString();
const denied = () => new DriveError("forbidden", "Review active Files sessions or contact a workspace administrator.");
const changed = () => new DriveError("conflict", "Refresh sessions and try again.");
const manager = (p: Person) => p.role === "owner" || p.role === "admin";
const codeFor = async (d: Drive, org: string, id: string) =>
  (await hmacSha256Hex(d.urlSecret, JSON.stringify(["files.session.review.v1", org, id]))).slice(0, 8).toUpperCase();
type Row = { id: string; user_id: string; label: string; proposed: number; expires: number; granted: number; session_key: string };
export async function devicePolicy(d: Drive, p: Person): Promise<FileDevicePolicy> {
  const row = await d.db
    .prepare("SELECT exports,offline,transfers,encrypted,revision FROM files_device_policy WHERE org_id=?")
    .bind(p.orgId)
    .first<Omit<FileDevicePolicy, "transfers" | "encrypted"> & { transfers: number; encrypted: number | null }>();
  return row
    ? { ...row, transfers: !!row.transfers, encrypted: row.encrypted === null ? p.personal : !!row.encrypted }
    : { exports: "all", offline: "all", transfers: p.personal, encrypted: p.personal, revision: 0 };
}
export function admitted(policy: FileDevicePolicy, approved: boolean) {
  const allows = (mode: FileDevicePolicy["exports"]) => mode === "all" || (mode === "approved" && approved);
  return { exports: allows(policy.exports), offline: allows(policy.exports) && allows(policy.offline) };
}
export async function deviceAccess(d: Drive, p: Person) {
  const policy = await devicePolicy(d, p);
  const grant = await d.db
    .prepare("SELECT expires FROM files_session_grant WHERE org_id=? AND user_id=? AND session_key=? AND granted=1 AND expires>?")
    .bind(p.orgId, p.userId, p.filesSession ?? "", d.now())
    .first<{ expires: number }>();
  return { policy, ...admitted(policy, !!grant), expires: grant?.expires };
}
async function status(d: Drive, p: Person): Promise<FileDevices> {
  const policy = await devicePolicy(d, p);
  const { results } = await d.db
    .prepare(
      `SELECT id,user_id,label,proposed,expires,granted,session_key FROM files_session_grant
 WHERE org_id=?1 AND (?2 OR user_id=?3) AND expires>?4 ORDER BY session_key=?5 DESC,granted ASC,proposed DESC,id LIMIT 100`,
    )
    .bind(p.orgId, +manager(p), p.userId, d.now(), p.filesSession ?? "")
    .all<Row>();
  const rows: FileDevice[] = [];
  for (const row of results) {
    const current = row.user_id === p.userId && p.filesSession === row.session_key;
    rows.push({
      id: row.id,
      user: row.user_id,
      label: row.label,
      approved: !!row.granted,
      current,
      since: iso(row.proposed),
      expires: iso(row.expires),
      ...(current && !row.granted ? { code: await codeFor(d, p.orgId, row.id) } : {}),
    });
  }
  const current = rows.find((r) => r.current);
  return { policy, rows, manager: manager(p), ...(current ? { current } : {}), ...admitted(policy, !!current?.approved) };
}
export async function handleDevices(d: Drive, p: Person, a: DeviceCommand): Promise<FileDevices | { enabled: boolean; personal: boolean }> {
  if (!canRead(p) || p.guest || !p.filesSession || !/^[A-Za-z0-9_-]{43}$/.test(p.filesSession)) throw denied();
  if (a.op === "deviceStatus") return status(d, p);
  if (a.actor.workspace !== p.orgId || a.actor.person !== p.userId) throw denied();
  if (a.op === "encryptionCheck") {
    if (a.source) {
      const { file } = await fileFor(d, p, a.source.file, VIEWER);
      if (
        file.org_id !== p.orgId ||
        file.scan !== "clean" ||
        !(await d.db
          .prepare("SELECT 1 FROM file_version WHERE id=? AND file_id=? AND scan='clean'")
          .bind(a.source.version, a.source.file)
          .first())
      )
        throw denied();
      await enforce(d, p, p.orgId, file.id, ["copy", "download", "offline"]);
    }
    const access = await deviceAccess(d, p);
    if (a.source && !access.offline) throw denied();
    return { enabled: canWrite(p) && access.policy.encrypted, personal: p.personal };
  }
  if (!canWrite(p)) throw denied();
  const now = d.now(),
    org = p.orgId;
  const audit = (label: string, id: string, detail: Record<string, string | number> = {}) =>
    auditStmt(d, org, actorOf(p), "session." + label, id, detail, { when: "changes()=1", args: [] });
  async function commit(write: D1PreparedStatement, event: D1PreparedStatement) {
    const [r] = await d.db.batch([write, event]);
    if (!r?.meta.changes) throw changed();
  }
  switch (a.op) {
    case "devicePolicy": {
      if (!manager(p)) throw denied();
      await commit(
        d.db
          .prepare(
            `INSERT INTO files_device_policy(org_id,exports,offline,transfers,revision,encrypted)
    SELECT ?1,?2,?3,?4,1,?6 WHERE (?5=0 OR EXISTS(SELECT 1 FROM files_device_policy WHERE org_id=?1 AND revision=?5))
    AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=?1 AND deleting=1)
    ON CONFLICT(org_id) DO UPDATE SET exports=excluded.exports,offline=excluded.offline,transfers=excluded.transfers,encrypted=coalesce(excluded.encrypted,encrypted),revision=revision+1 WHERE revision=?5`,
          )
          .bind(org, a.exports, a.offline, +a.transfers, a.revision, a.encrypted === undefined ? null : +a.encrypted),
        audit("policy", org, {
          revision: a.revision + 1,
          exports: a.exports,
          offline: a.offline,
          transfers: +a.transfers,
          ...(a.encrypted === undefined ? {} : { encrypted: +a.encrypted }),
        }),
      );
      break;
    }
    case "requestDevice": {
      const id = newId("dev");
      await commit(
        d.db
          .prepare(
            `INSERT INTO files_session_grant(id,org_id,user_id,session_key,label,proposed,expires)
   SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE EXISTS(SELECT 1 FROM files_device_policy WHERE org_id=?2 AND revision=?8 AND
    (exports='approved' OR (exports='all' AND offline='approved')))
   AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?2 AND user_id=?3)
   AND (SELECT count(*) FROM files_session_grant WHERE org_id=?2 AND user_id=?3 AND expires>?6)<5
   AND (SELECT count(*) FROM files_session_grant WHERE org_id=?2 AND expires>?6)<100
   ON CONFLICT(org_id,user_id,session_key) DO UPDATE SET id=excluded.id,label=excluded.label,proposed=excluded.proposed,
   expires=excluded.expires,granted=0,manager=NULL WHERE expires<=?6`,
          )
          .bind(id, org, p.userId, p.filesSession, a.label, now, now + hour, a.revision),
        audit("requested", id),
      );
      break;
    }
    case "approveDevice": {
      if (!manager(p) || !constantTimeEqual(a.code, await codeFor(d, org, a.id))) throw denied();
      await commit(
        d.db
          .prepare(
            `UPDATE files_session_grant SET granted=1,manager=?1,expires=?2
   WHERE id=?3 AND org_id=?4 AND granted=0 AND expires>?5 AND EXISTS(SELECT 1 FROM files_device_policy WHERE org_id=?4 AND revision=?6)
   AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?4 AND user_id=files_session_grant.user_id)`,
          )
          .bind(p.userId, now + a.hours * hour, a.id, org, now, a.revision),
        audit("approved", a.id, { hours: a.hours }),
      );
      break;
    }
    case "forgetDevice": {
      await commit(
        d.db
          .prepare(
            `DELETE FROM files_session_grant WHERE id=?1 AND org_id=?2 AND (?3 OR user_id=?4) AND granted=?5
    AND EXISTS(SELECT 1 FROM files_device_policy WHERE org_id=?2 AND revision=?6)`,
          )
          .bind(a.id, org, +manager(p), p.userId, +a.approved, a.revision),
        audit(a.approved ? "revoked" : "dismissed", a.id),
      );
      break;
    }
  }
  return status(d, p);
}
