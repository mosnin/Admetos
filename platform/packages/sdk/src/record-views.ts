import {
  MAX_INLINE_DATA_BYTES, RECORD_VIEW_SCHEMA, RecordProjection, RecordView, type EventEnvelope, type UniversalKind,
} from "@admetos/contracts";
import { ToolRefusal } from "./app.js";
import { freezeJson } from "./json.js";
import { createEvent } from "./events.js";
import { ViewPosition } from "./local-rows.js";
import { storeKey, type Transaction } from "./storage.js";
import { encodeJson } from "./transport.js";

/**
 * Pure product code. Select only fields suitable for all subscribers. Graph
 * visibility restricts Graph reads, not delivery of the underlying event.
 */
export type PublishView<T> = (
  value: Readonly<T>, record: { readonly orgId: string; readonly subject: string },
) => RecordProjection;

type Projection = RecordProjection | {
  visibility: "deleted"; links: never[]; audience: { principals: never[]; teams: never[] };
};

export function project<T>(
  select: PublishView<T>, value: T | null, kind: UniversalKind, orgId: string, subject: string,
): Projection {
  if (value === null) return { visibility: "deleted", links: [], audience: { principals: [], teams: [] } };
  const raw = select(freezeJson(value), Object.freeze({ orgId, subject }));
  // Snapshot without accessors, defaults, extra keys or async callbacks.
  const parsed = RecordProjection.safeParse(JSON.parse(encodeJson(raw, MAX_INLINE_DATA_BYTES)));
  if (!parsed.success || parsed.data.object.is !== kind) throw new ToolRefusal("invalid_argument");
  return parsed.data;
}

/**
 * The Graph names a record by (org, subject) beyond an installation lifetime.
 * Keep one durable counter there. The installation row also remembers its
 * latest revision so a missing position cannot silently restart an active view.
 */
export function advanceView(
  tx: Transaction, orgId: string, subject: string, installationId: string,
  version: number, previous: number | undefined, active: boolean,
): number | undefined {
  const key = storeKey("view", orgId, subject);
  const raw = tx.get(key);
  if (!active && previous === undefined && raw === undefined) return;
  const position = raw === undefined ? undefined : ViewPosition.parse(JSON.parse(raw));
  if (!active) throw new ToolRefusal("conflict");
  if (position?.installationId === installationId) {
    if (position.revision !== previous || position.version !== version - 1) throw new ToolRefusal("conflict");
  } else if (previous !== undefined || (position && version !== 1)) {
    throw new ToolRefusal("conflict");
  }
  const revision = (position?.revision ?? 0) + 1;
  if (!Number.isSafeInteger(revision)) throw new ToolRefusal("capacity_exhausted");
  tx.put(key, JSON.stringify({ viewVersion: 1, revision, installationId, version }));
  return revision;
}

export function viewEvent(
  app: string, kind: string, verb: string, view: Projection, revision: number, version: number,
  envelope: Pick<EventEnvelope, "orgid" | "subject" | "time" | "traceparent" | "id">, agentId?: string,
): EventEnvelope {
  const type = `com.admetos.${app}.${kind}.${view.visibility === "deleted" ? "deleted" : verb}`;
  return createEvent({
    ...envelope, type, source: "adm://" + app, actortype: "system", actorid: app, dataschema: RECORD_VIEW_SCHEMA,
    data: RecordView.parse({ ...view, viewVersion: 1, revision, version, ...(agentId ? { agentId } : {}) }),
  });
}
