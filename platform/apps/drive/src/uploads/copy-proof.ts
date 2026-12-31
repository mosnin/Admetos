import { DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { fileFor } from "../access/authority.js";
import { enforce } from "../access/delivery.js";
import { MANAGER } from "../access/roles.js";
import { DriveError, type Drive } from "../core/context.js";
import { actorOf, type Person } from "../core/identity.js";
import { auditStmt } from "../core/journal.js";

export type Offer = {
  id: string;
  org_id: string;
  user_id: string;
  sender: string;
  role: Person["role"];
  personal: number;
  session_key: string;
  policy_revision: number;
  file_id: string;
  version_id: string;
  revision: number;
  target_org: string | null;
  recipient: string;
  expires: number;
};

export type Proof = { id: string; session: string; revision: number; personal: boolean; recipient: string };

export const changed = () => new DriveError("conflict", "Review this copy again");

const sender = (o: Offer): Person => ({
  kind: "person",
  userId: o.user_id,
  orgId: o.org_id,
  role: o.role,
  personal: !!o.personal,
  filesSession: o.session_key,
  scopes: [DRIVE_WRITE_SCOPE],
});

// This query runs for the named recipient before exposing even the name.
// It runs again in the publication batch. A code alone confers no access.
// Only a file manager can offer a copy. Any role change invalidates offers.
// Delivery controls targeting readers or non-managers cannot broaden this.
export const authorized = `WITH RECURSIVE
 invite AS (SELECT * FROM files_account_copy WHERE id=?1 AND org_id<>?2 AND recipient=?5 AND expires>?8
  AND ((target_org IS NULL AND ?4=1) OR (target_org=?2 AND user_id=?3 AND ?4=0))),
 parties(org,person,personal,session,revision) AS (
  SELECT org_id,user_id,personal,session_key,policy_revision FROM invite
  UNION ALL SELECT ?2,?3,?4,?6,?7),
 source AS (SELECT f.* FROM invite o JOIN file f ON f.id=o.file_id AND f.org_id=o.org_id AND f.version_id=o.version_id
   AND f.revision=o.revision AND f.trashed_at IS NULL AND f.scan='clean'
   AND ((f.space_kind='private' AND f.space_ref=o.user_id)
      OR (o.role IN ('owner','admin') AND (f.space_kind='workspace' OR (f.space_kind='team'
        AND EXISTS(SELECT 1 FROM team t WHERE t.org_id=f.org_id AND t.team_id=f.space_ref AND t.deleted_at IS NULL)))))),
 tree(id,parent) AS (
  SELECT id,folder_id FROM source
  UNION SELECT f.id,f.parent_id FROM tree x JOIN folder f ON x.parent=f.id
  JOIN invite o ON f.org_id=o.org_id WHERE f.trashed_at IS NULL AND f.limited_id IS NULL)
SELECT f.name,f.bytes,f.media_type,f.sha256,v.object_key
FROM source f JOIN file_version v ON v.file_id=f.id AND v.id=f.version_id AND v.org_id=f.org_id AND v.scan='clean'
WHERE EXISTS(SELECT 1 FROM tree WHERE parent IS NULL)
 AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id IN (SELECT id FROM tree))
 AND NOT EXISTS(SELECT 1 FROM file_block b JOIN invite o ON b.sender_id=o.user_id AND b.user_id=?3)
 AND NOT EXISTS(SELECT 1 FROM parties p
   LEFT JOIN org_usage u ON u.org_id=p.org
   LEFT JOIN files_device_policy q ON q.org_id=p.org
   LEFT JOIN files_policy s ON s.org_id=p.org
   WHERE u.org_id IS NULL OR u.deleting=1 OR coalesce(s.allow_external,1)=0
     OR EXISTS(SELECT 1 FROM departed WHERE org_id=p.org AND user_id=p.person)
     OR coalesce(q.transfers,p.personal)=0 OR coalesce(q.revision,0)<>p.revision
     OR q.exports='none' OR (q.exports='approved' AND NOT EXISTS(SELECT 1 FROM files_session_grant g
      WHERE g.org_id=p.org AND g.user_id=p.person AND g.session_key=p.session AND g.granted=1 AND g.expires>?8)))
 AND NOT EXISTS(SELECT 1 FROM files_data_rule r JOIN parties p ON p.org=r.org_id
   WHERE r.mode='block' AND EXISTS(SELECT 1 FROM json_each(r.actions) WHERE value IN ('external','download','copy'))
   AND (r.label IS NULL OR (r.org_id=f.org_id AND EXISTS(SELECT 1 FROM file_assignment l JOIN tree t ON t.id=l.target_id
     WHERE l.org_id=r.org_id AND l.label_id=r.label AND (r.value IS NULL OR l.value=r.value))))
   AND NOT EXISTS(SELECT 1 FROM files_exception e WHERE e.org_id=f.org_id AND e.rule=r.id AND e.target=f.id AND e.expires_at>?8))`;

export function check(p: Pick<Person, "orgId" | "userId">, proof: Proof, now: number) {
  return [proof.id, p.orgId, p.userId, +proof.personal, proof.recipient, proof.session, proof.revision, now];
}

type Incoming = {
  account_copy: string | null;
  org_id: string;
  by_type: string;
  by_id: string;
  by_role: Person["role"] | null;
  expires_at: number;
  folder_id: string | null;
  space_kind: string;
  space_ref: string;
  replace_file_id: string | null;
  file_id: string;
  name: string;
  bytes: number;
};

export async function publishCopy(d: Drive, u: Incoming, digest: string) {
  const proof = JSON.parse(u.account_copy!) as Proof;
  if (
    u.by_type !== "user" ||
    u.folder_id ||
    u.replace_file_id ||
    u.expires_at <= d.now() ||
    (proof.personal ? u.space_kind !== "workspace" || u.space_ref !== "" : u.space_kind !== "private" || u.space_ref !== u.by_id)
  )
    throw changed();
  const o = await d.db.prepare("SELECT * FROM files_account_copy WHERE id=?").bind(proof.id).first<Offer>();
  if (!o) throw changed();
  const source = sender(o);
  const target: Person = {
    kind: "person",
    userId: u.by_id,
    orgId: u.org_id,
    role: u.by_role ?? "member",
    personal: proof.personal,
    filesSession: proof.session,
    scopes: [DRIVE_WRITE_SCOPE],
  };
  const { file } = await fileFor(d, source, o.file_id, MANAGER);
  if (file.sha256 !== digest || file.name !== u.name || file.bytes !== u.bytes || file.version_id !== o.version_id) throw changed();
  await enforce(d, source, o.org_id, o.file_id, ["download", "external", "copy"]);
  await enforce(d, target, u.org_id, u.file_id, ["download", "external", "copy"]);
  return [
    d.db
      .prepare(
        `INSERT INTO files_product_guard(valid) SELECT EXISTS(
    SELECT 1 FROM (${authorized}) x WHERE x.sha256=?9 AND x.name=?10 AND x.bytes=?11 AND ?8<?12)`,
      )
      .bind(...check(target, proof, d.now()), digest, u.name, u.bytes, u.expires_at),
    d.db.prepare("DELETE FROM files_account_copy WHERE id=?").bind(o.id),
    auditStmt(d, o.org_id, actorOf(source), "copy.sent", o.file_id, { version: o.version_id }),
    auditStmt(d, u.org_id, actorOf(target), "copy.received", u.file_id, { bytes: u.bytes }),
  ];
}
