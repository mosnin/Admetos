import {
  FindSelectionProperties,
  SetSelectionProperties,
  type SelectionProperties,
  type PropertyCommand,
  type PropertyReplies,
} from "@admetos/contracts";
import { resolveSelection } from "./access/selections.js";
import { visibleItem } from "./access/visibility.js";
import { DriveError, type Drive } from "./core/context.js";
import { actorOf, canRead, type Person, type Principal } from "./core/identity.js";
import { auditStmt } from "./core/journal.js";
const missing = () => new DriveError("not_found", "Selection unavailable");
const conflict = () => new DriveError("conflict", "Refresh the file version and property revision");
type Row = Awaited<ReturnType<typeof resolveSelection>>;
function fields(row: Row): SelectionProperties {
  return {
    revision: row.property_revision,
    versionId: row.revision,
    previousVersion: !!row.property_version && row.property_version !== row.revision,
    fields: JSON.parse(row.properties),
  };
}

/** Read and edit grants both allow an app to maintain its own annotations.
 * The original's properties, revision, sharing and full-text index are never
 * modified. The namespace is derived from the verified installation/grant. */
export async function selectionProperties(d: Drive, p: Principal, id: string) {
  return fields(await resolveSelection(d, p, id));
}
export async function setSelectionProperties(d: Drive, p: Principal, id: string, body: unknown) {
  if (p.kind !== "app") throw missing();
  const parsed = SetSelectionProperties.safeParse(body);
  if (!parsed.success) throw new DriveError("invalid", "Provide a selection version, revision and up to sixteen distinct properties");
  const input = parsed.data;
  const row = await resolveSelection(d, p, id);
  if (row.property_revision !== input.revision || row.revision !== input.versionId) throw conflict();
  const text = JSON.stringify(input.fields);
  if (row.properties === text && (!input.fields.length || row.property_version === row.revision)) return fields(row);
  const [write] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE files_app_grant SET properties=?,property_revision=property_revision+1,property_version=?
   WHERE id=? AND org_id=? AND app_id=? AND installation=? AND property_revision=? AND revoked_at IS NULL AND expires_at>?
    AND EXISTS(SELECT 1 FROM file f WHERE f.id=files_app_grant.file_id AND f.org_id=files_app_grant.org_id
     AND f.trashed_at IS NULL AND f.scan='clean' AND coalesce(files_app_grant.version_id,f.version_id)=?)
    AND NOT EXISTS(SELECT 1 FROM departed d WHERE d.user_id=files_app_grant.owner AND d.org_id=files_app_grant.org_id)`,
      )
      .bind(text, input.fields.length ? row.revision : null, id, p.orgId, p.appId, row.installation, input.revision, d.now(), row.revision),
    auditStmt(d, p.orgId, actorOf(p), "app.properties", row.file_id, { id, count: input.fields.length }, { when: "changes()=1", args: [] }),
  ]);
  if (!write?.meta.changes) throw conflict();
  return { revision: input.revision + 1, versionId: row.revision, previousVersion: false, fields: input.fields } satisfies SelectionProperties;
}

/** Filter a bounded batch from the app's existing selection feed.
 * No global search, new identifiers, shared metadata or index of values. */
export async function findSelectionProperties(d: Drive, p: Principal, body: unknown) {
  if (p.kind !== "app") throw missing();
  const parsed = FindSelectionProperties.safeParse(body);
  if (!parsed.success) throw new DriveError("invalid", "Provide a property and up to sixteen grant IDs");
  const { grants, key, value } = parsed.data;
  const result: string[] = [];
  for (const id of new Set(grants)) {
    try {
      const row = await resolveSelection(d, p, id);
      if (fields(row).fields.some((f) => f.key === key && f.value === value)) result.push(id);
    } catch (e) {
      if (!(e instanceof DriveError && e.code === "not_found")) throw e;
    }
  }
  return result;
}

export async function ownerDetails(d: Drive, p: Person, a: PropertyCommand): Promise<PropertyReplies["appDetails"]> {
  if (p.guest || !canRead(p)) throw missing();
  const grant = await d.db
    .prepare("SELECT app_id FROM files_app_grant WHERE id=? AND owner=? AND org_id=? AND revoked_at IS NULL")
    .bind(a.grant, p.userId, p.orgId)
    .first<{ app_id: string }>();
  if (!grant) throw missing();
  const row = await resolveSelection(d, { kind: "app", appId: grant.app_id, orgId: p.orgId, personal: p.personal }, a.grant);
  if (!(await visibleItem(d, p, row.file_id))) throw missing();
  const result = fields(row),
    visible = result.fields.filter((f) => f.visibility === "owner").map(({ key, value }) => ({ key, value }));
  return { fields: visible, previousVersion: visible.length > 0 && result.previousVersion };
}
