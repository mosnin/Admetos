import {
  DesktopAction,
  DesktopId,
  type DesktopConnection,
  type DesktopSummary,
  type DesktopIdentity,
  type DesktopSetup,
} from "@admetos/contracts";
import type { RateLimiter } from "@admetos/sdk/ratelimit";
import { enforce } from "./access/authority.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, canWrite, type Person } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
import { spaceKey } from "./core/rows.js";
import { devicePolicy } from "./devices.js";
import { constantTimeEqual } from "./util.js";

export type Mount = {
  id: string;
  org_id: string;
  user_id: string;
  root: string;
  space_kind: string;
  space_ref: string;
  session_key: string;
  created: number;
  expires: number;
  label: string;
  state: DesktopConnection["state"] | null;
  checked: number | null;
};
const stamp = (n: number) => new Date(n).toISOString();
const manager = (p: Person) => p.role === "owner" || p.role === "admin";
const validDigest = (s: string) => typeof s === "string" && /^[a-zA-Z0-9_-]{43}$/.test(s);
const cap = 6;
export const missing = () => new DriveError("not_found", "Connection not available");
export const deny = () => new DriveError("forbidden", "Check desktop access and export policy in Files settings.");
const conflict = () => new DriveError("conflict", "Refresh desktop connections and try again.");

function checkUser(p: Person) {
  if (!canRead(p) || !p.filesSession || !validDigest(p.filesSession) || p.guest) throw deny();
}
async function policy(d: Drive, p: Person) {
  const state = await d.db
    .prepare("SELECT enabled,revision FROM files_desktop_policy WHERE org_id=?")
    .bind(p.orgId)
    .first<{ enabled: number; revision: number }>();
  const device = await devicePolicy(d, p);
  const enabled = state ? !!state.enabled : p.personal;
  // An approved browser session cannot delegate its exception to an
  // unverified computer. Both operations must be open to all sessions.
  return { enabled, revision: state?.revision ?? 0, allowed: enabled && device.exports === "all" && device.offline === "all" };
}
async function status(d: Drive, p: Person): Promise<DesktopSummary> {
  const options = await policy(d, p);
  const records = await d.db
    .prepare(
      `SELECT id,user_id,label,created,expires,checked,state,session_key FROM files_desktop
 WHERE org_id=?1 AND (user_id=?2 OR ?3) AND expires>?4 ORDER BY user_id=?2 DESC,created DESC,id LIMIT 100`,
    )
    .bind(p.orgId, p.userId, +manager(p), d.now())
    .all<Mount>();
  return {
    available: true,
    manager: manager(p),
    ...options,
    connections: records.results.map((row) => ({
      id: row.id,
      user: row.user_id,
      label: row.label,
      created: stamp(row.created),
      expires: stamp(row.expires),
      current: row.session_key === p.filesSession && row.user_id === p.userId,
      ...(row.state ? { state: row.state } : {}),
      ...(row.checked ? { checked: stamp(row.checked) } : {}),
    })),
  };
}
export async function checkRoot(d: Drive, p: Person, root: string) {
  const folder = (await visibleItem(d, p, root))?.folder;
  if (!folder || folder.limited || folder.space.kind === "app" || (folder.space.kind === "private" && folder.space.userId !== p.userId))
    throw missing();
  await enforce(d, p, p.orgId, root, ["copy", "download", "offline", "external"]);
  return folder;
}
const enabledSql = `coalesce((SELECT enabled FROM files_desktop_policy WHERE org_id=?1),?4)=1
 AND NOT EXISTS(SELECT 1 FROM files_device_policy WHERE org_id=?1 AND (exports<>'all' OR offline<>'all'))
 AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=?1 AND user_id=?2)
 AND NOT EXISTS(SELECT 1 FROM org_usage WHERE org_id=?1 AND deleting=1)`;
export async function manageDesktop(d: Drive, p: Person, action: DesktopAction, setup?: DesktopSetup): Promise<DesktopSummary> {
  checkUser(p);
  const result = DesktopAction.safeParse(action);
  if (!result.success) throw new DriveError("invalid", "Check the connection name and duration.");
  const a = result.data;
  if (a.op === "status") return status(d, p);
  if (!canWrite(p) || a.actor.person !== p.userId || a.actor.workspace !== p.orgId) throw deny();
  const now = d.now();
  const commit = async (statement: D1PreparedStatement, name: string, id: string, detail: Record<string, string | number> = {}) => {
    const [r] = await d.db.batch([
      statement,
      auditStmt(d, p.orgId, actorOf(p), "desktop." + name, id, detail, { when: "changes()=1", args: [] }),
    ]);
    // Only one primary key can match. D1 may also count the connections
    // revoked by the policy trigger in this statement's change count.
    if (!r?.meta.changes) throw conflict();
  };
  if (a.op === "policy") {
    if (!manager(p)) throw deny();
    const q =
      a.revision === 0
        ? d.db.prepare("INSERT OR IGNORE INTO files_desktop_policy(org_id,enabled,revision) VALUES(?,?,1)").bind(p.orgId, +a.enabled)
        : d.db
            .prepare("UPDATE files_desktop_policy SET enabled=?,revision=revision+1 WHERE org_id=? AND revision=?")
            .bind(+a.enabled, p.orgId, a.revision);
    await commit(q, "policy", p.orgId, { enabled: +a.enabled });
  } else if (a.op === "disconnect") {
    await commit(
      d.db.prepare("DELETE FROM files_desktop WHERE org_id=? AND id=? AND (user_id=? OR ?)").bind(p.orgId, a.id, p.userId, +manager(p)),
      "disconnect",
      a.id,
    );
  } else {
    if (
      !setup ||
      !DesktopId.safeParse(setup.id).success ||
      !validDigest(setup.digest) ||
      !/^[-a-zA-Z0-9_]{16}\.[-a-zA-Z0-9_]{24,2048}$/.test(setup.ticket)
    )
      throw deny();
    if (!(await policy(d, p)).allowed) throw deny();
    const root = await checkRoot(d, p, a.root);
    const q = d.db
      .prepare(
        `INSERT OR IGNORE INTO files_desktop(org_id,user_id,root,space_kind,space_ref,id,label,session_key,created,expires,secret_digest,sealed_ticket)
   SELECT ?1,?2,f.id,f.space_kind,f.space_ref,?5,?6,?7,?8,?9,?10,?11 FROM folder f
   WHERE f.org_id=?1 AND f.id=?3 AND f.space_kind=?13 AND f.space_ref=?14 AND f.trashed_at IS NULL AND f.limited_id IS NULL
   AND (f.space_kind IN ('team','workspace') OR (f.space_kind='private' AND f.space_ref=?2))
   AND ${enabledSql}
   AND (SELECT count(*) FROM files_desktop WHERE org_id=?1 AND user_id=?2 AND expires>?8)<?12
   AND (SELECT count(*) FROM files_desktop WHERE org_id=?1 AND expires>?8)<100`,
      )
      .bind(
        p.orgId,
        p.userId,
        a.root,
        +p.personal,
        setup.id,
        a.label,
        p.filesSession!,
        now,
        now + 3600000 * a.hours,
        setup.digest,
        setup.ticket,
        cap,
        root.space.kind,
        spaceKey(root.space).ref,
      );
    await commit(q, "connect", a.root, { id: setup.id, hours: a.hours });
  }
  return status(d, p);
}

/** Only the private web binding can ask. A random per-mount password
 * unlocks an opaque Web ticket, never an account credential. */
export async function desktopLookup(d: Drive, limiter: RateLimiter, identity: DesktopIdentity, source: string) {
  if (!DesktopId.safeParse(identity.id).success || !validDigest(identity.digest) || !validDigest(source)) throw missing();
  const key = "files:desktop:" + source;
  const limit = await limiter.take(key, [{ key, max: 900, windowSeconds: 60 }]);
  if (!limit.ok) throw new DriveError("rate_limited", "Try again later");
  const row = await d.db
    .prepare("SELECT secret_digest,sealed_ticket FROM files_desktop WHERE id=? AND expires>?")
    .bind(identity.id, d.now())
    .first<{ secret_digest: string; sealed_ticket: string }>();
  if (!row || !constantTimeEqual(row.secret_digest, identity.digest)) throw missing();
  return row.sealed_ticket;
}

export async function activeDesktop(d: Drive, p: Person, identity: DesktopIdentity) {
  checkUser(p);
  const row = await d.db
    .prepare(
      `SELECT id,user_id,org_id,root,space_kind,space_ref,state,checked FROM files_desktop
 WHERE org_id=?1 AND user_id=?2 AND id=?3 AND session_key=?5 AND secret_digest=?6 AND expires>?7 AND ${enabledSql}`,
    )
    .bind(p.orgId, p.userId, identity.id, +p.personal, p.filesSession!, identity.digest, d.now())
    .first<Mount>();
  if (!row) throw missing();
  return row;
}
export async function noteDesktop(d: Drive, m: Mount, state: NonNullable<DesktopConnection["state"]>) {
  const now = d.now();
  if (m.checked && m.checked > now - 300000 && m.state === state) return;
  await d.db
    .prepare(`UPDATE files_desktop SET checked=?,state=? WHERE id=? AND checked IS ? AND expires>?`)
    .bind(now, state, m.id, m.checked, now)
    .run();
}
