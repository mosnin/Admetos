import type { DriveRole, FilesPolicy, GuestAccess } from "@admetos/contracts";
import {restricted} from "./delivery.js";
import { DriveError, type Drive, type Principal } from "./drive.js";

export type Person = Extract<Principal, { kind: "person" }>;
export interface Guest extends GuestAccess {
  item: string;
  recipientOrg: string;
}
export async function policy(d: Drive, org: string): Promise<FilesPolicy> {
  const v = await d.db
    .prepare("SELECT * FROM files_policy WHERE org_id=?")
    .bind(org)
    .first<{ allow_external: number; allow_links: number; external_edits: number; private_start: number; allow_visitor: number }>();
  return {
    external: v?.allow_external !== 0,
    links: v?.allow_links !== 0,
    externalEdits: v?.external_edits === 1,
    privateStart: v?.private_start === 1,
    ...(d.visitor || v?.allow_visitor ? {visitorCodes: v?.allow_visitor === 1} : {}),
  };
}
export async function requireLinks(d: Drive, org: string) {
  if (!(await policy(d, org)).links) throw new DriveError("forbidden", "Public links are disabled in this workspace");
}

/** Resolve one current item using one accepted invitation. This is never a
 * workspace membership. The synthetic principal has no rights to another
 * target, no implicit workspace permissions, and no administrative role. */
export async function guestFor(d: Drive, p: Person, item: string, invitation?: string): Promise<Person | null> {
  const row = await d.db
    .prepare(
      `WITH RECURSIVE
 nodes(id,parent,org_id,space_kind,space_ref) AS (
  SELECT id,folder_id,org_id,space_kind,space_ref FROM file WHERE id=?1 AND trashed_at IS NULL AND scan='clean'
  UNION ALL SELECT id,parent_id,org_id,space_kind,space_ref FROM folder WHERE id=?1 AND trashed_at IS NULL
 ),
 path(id,parent,org_id) AS (
  SELECT id,parent,org_id FROM nodes UNION SELECT f.id,f.parent_id,f.org_id FROM folder f JOIN path x ON f.id=x.parent AND x.org_id=f.org_id WHERE f.trashed_at IS NULL
 )
 SELECT a.id,a.org_id,a.role,a.expires_at,a.sender_email
 FROM file_invitation a JOIN path ON path.id=a.target_id AND path.org_id=a.org_id
 JOIN nodes n ON n.org_id=a.org_id
 LEFT JOIN files_policy cfg ON cfg.org_id=a.org_id
 WHERE a.accepted_by=?2 AND a.accepted_org=?3 AND a.state='accepted' AND a.expires_at>?4
 AND (?5 IS NULL OR a.id=?5) AND coalesce(cfg.allow_external,1)=1 AND (a.role<>'editor' OR cfg.external_edits=1)
 AND NOT EXISTS(SELECT 1 FROM file_block WHERE user_id=?2 AND sender_id=a.sender_id)
 AND NOT EXISTS(SELECT 1 FROM departed WHERE (org_id=a.org_id AND user_id=a.sender_id) OR (org_id=?3 AND user_id=?2))
 AND n.space_kind<>'app' AND (n.space_kind<>'team' OR EXISTS(SELECT 1 FROM team t WHERE t.org_id=n.org_id AND t.team_id=n.space_ref AND t.deleted_at IS NULL))
 AND NOT EXISTS(SELECT 1 FROM file_deletion d WHERE d.target_id IN (SELECT id FROM path))
 ORDER BY CASE a.role WHEN 'editor' THEN 3 WHEN 'commenter' THEN 2 ELSE 1 END DESC, a.expires_at DESC LIMIT 1`,
    )
    .bind(item, p.userId, p.orgId, d.now(), invitation ?? null)
    .first<{ id: string; org_id: string; role: DriveRole; expires_at: number; sender_email: string }>();
  if (!row) return null;
  if((await restricted(d,null,row.org_id,[item],["external"])).size)return null;
  return {
    ...p,
    orgId: row.org_id,
    role: "member",
    personal: false,
    guest: {
      item,
      invitation: row.id,
      role: row.role,
      sender: row.sender_email,
      expiresAt: new Date(row.expires_at).toISOString(),
      recipientOrg: p.orgId,
    },
  };
}
/** Only session-bound current-version reads and explicit replacements opt
 * into guest resolution. Never use this for shares, signed links, moves,
 * history, agent tools, ZIPs, install grants, folder creation or deletion. */
export async function withGuest<T>(d: Drive, p: Principal, id: string, read: (q: Principal) => Promise<T>): Promise<T> {
  try {
    return await read(p);
  } catch (e) {
    if (p.kind !== "person" || !(e instanceof DriveError) || (e.code !== "not_found" && e.code !== "forbidden")) throw e;
    const guest = await guestFor(d, p, id);
    if (!guest) throw e;
    return read(guest);
  }
}
export async function stillInvited(d: Drive, id: string, person: string, item: string, org: string) {
  const account = await d.db
    .prepare("SELECT accepted_org FROM file_invitation WHERE id=? AND accepted_by=? AND org_id=? AND state='accepted'")
    .bind(id, person, org)
    .first<{ accepted_org: string }>();
  if (!account) return false;
  const guest = await guestFor(
    d,
    { kind: "person", orgId: account.accepted_org, userId: person, role: "member", personal: false, scopes: [] },
    item,
    id,
  );
  return guest?.guest?.role === "editor" && guest.orgId === org;
}
