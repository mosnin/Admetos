import { DRIVE_EVENT_DATA, DRIVE_EVENT_TYPES, driveUrn, type DriveEventType } from "@admetos/contracts";
import { outboundTraceparent } from "@admetos/sdk/trace";
import type { Drive } from "./context.js";
import type { Actor } from "./identity.js";
import { newId } from "../util.js";

export const iso = (ms: number) => new Date(ms).toISOString();

/** A condition a statement is written under, checked in the same transaction: an SQL expression and its values. */
export type Guard = { when: string; args: unknown[] };

/** A competing replacement can commit after a reader observes the version
 * number. Derive it from the row just inserted in this transaction. D1
 * requires a positive integer and the contract validates the other fields. */
export function versionEventStmt(
  d: Drive,
  type: typeof DRIVE_EVENT_TYPES.fileCreated | typeof DRIVE_EVENT_TYPES.fileVersioned,
  data: { org: string; fileId: string; space: string; versionId: string; by: ReturnType<typeof evActor> },
): D1PreparedStatement {
  const parsed = DRIVE_EVENT_DATA[type].omit({ version: true }).parse(data);
  return d.db
    .prepare(
      `INSERT INTO outbox (id,org_id,type,subject,data,trace_id,created_at)
    SELECT ?,v.org_id,?,?,json_set(?, '$.version',v.version),?,?
    FROM file_version v WHERE v.id=? AND v.file_id=? AND v.org_id=?`,
    )
    .bind(
      newId("dev"),
      type,
      driveUrn("file", parsed.fileId),
      JSON.stringify(parsed),
      outboundTraceparent() ?? null,
      d.now(),
      parsed.versionId,
      parsed.fileId,
      parsed.org,
    );
}

/** `ifVersion`: written only when that version row exists by then in the same batch, or when the guard holds. */
export function eventStmt(
  d: Drive,
  orgId: string,
  type: DriveEventType,
  subject: string,
  data: Record<string, unknown>,
  ifVersion?: string | Guard,
): D1PreparedStatement {
  // The schema is strict: a name, a type, a size or content cannot reach the bus.
  const parsed = DRIVE_EVENT_DATA[type].parse(data);
  const values = [newId("dev"), orgId, type, subject, JSON.stringify(parsed), outboundTraceparent() ?? null, d.now()];
  if (ifVersion === undefined)
    return d.db
      .prepare("INSERT INTO outbox (id, org_id, type, subject, data, trace_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(...values);
  if (typeof ifVersion === "object")
    return d.db
      .prepare(
        `INSERT INTO outbox (id, org_id, type, subject, data, trace_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${ifVersion.when}`,
      )
      .bind(...values, ...ifVersion.args);
  return d.db
    .prepare(
      "INSERT INTO outbox (id, org_id, type, subject, data, trace_id, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM file_version WHERE id = ?)",
    )
    .bind(...values, ifVersion);
}

/** `ifVersion`: written only when that version row exists by then (and, given a key, reads that object). */
export function auditStmt(
  d: Drive,
  orgId: string,
  actor: Actor,
  action: string,
  target: string,
  detail: Record<string, string | number | null> = {},
  ifVersion?: string | { id: string; key: string } | Guard,
): D1PreparedStatement {
  const values = [
    newId("aud"),
    d.now(),
    orgId,
    actor.type,
    actor.id,
    action,
    target,
    JSON.stringify(detail),
    outboundTraceparent() ?? null,
  ];
  const insert = "INSERT INTO audit_log (id, at, org_id, actor_type, actor_id, action, target, detail, trace_id)";
  if (ifVersion === undefined) return d.db.prepare(`${insert} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(...values);
  if (typeof ifVersion === "object" && "when" in ifVersion)
    return d.db.prepare(`${insert} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${ifVersion.when}`).bind(...values, ...ifVersion.args);
  if (typeof ifVersion === "string")
    return d.db
      .prepare(`${insert} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM file_version WHERE id = ?)`)
      .bind(...values, ifVersion);
  return d.db
    .prepare(`${insert} SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM file_version WHERE id = ? AND object_key = ?)`)
    .bind(...values, ifVersion.id, ifVersion.key);
}

export const evActor = (a: Actor) => ({ type: a.type === "system" ? ("app" as const) : a.type, id: a.id });
