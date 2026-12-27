import type { OwnerAlarms } from "@admetos/sdk/alarms";
import type { mcp20260728 } from "@admetos/sdk/mcp";
import { serveApp, withEtag, type AccessRequest, type AdmissionPort, type Handlers, type VerifierOptions } from "@admetos/sdk/app";
import { records, type RecordOptions } from "@admetos/sdk/records";
import { lifecycle, type Enrollment } from "@admetos/sdk/lifecycle";
import { webhookInbox, type InboxOptions } from "@admetos/sdk/inbox";
import type { ServiceMetric } from "@admetos/sdk/metrics";
import { outbox, type OutboxOptions } from "@admetos/sdk/outbox";
import type { AtomicStore, StoreReader, Transaction } from "@admetos/sdk/storage";
import { Note, notes, webhook } from "./contract.js";

export const registry = lifecycle(notes);

export const layoutKey = (org: string, userId: string) => "app/layout/" + JSON.stringify([org, userId]);
const profileKey = (org: string, userId: string) => "app/display/" + JSON.stringify([org, userId]);

/** From a trusted membership lookup only. Display names are optional and never part of a note or event. */
export function enrollMember(tx: Transaction, entry: Enrollment, displayName?: string) {
  if (!registry.enroll(tx, entry)) return false;
  if (displayName) tx.put(profileKey(entry.orgId, entry.userId), displayName);
  return true;
}

export interface Host extends VerifierOptions {
  /** Optional per-request tools revision. Keep off until every instance at this origin is ready. */
  mcp?: typeof mcp20260728;
  store: AtomicStore;
  /** One local gate shared by every MCP request in this process. */
  admission?: AdmissionPort;
  /** Optional synchronous observer. Do not block on export during a request. */
  onService?: (event: ServiceMetric) => void;
  /** One coordinator shared by the authenticated webhook and tool handlers on this store. */
  alarms?: OwnerAlarms;
  /** Optional. Only prepared saves become eligible for explicit receipt cleanup. */
  retainPreparedForMs?: number;
  /** Used to replay delivery scenarios in the offline suite. Leave unset in a running service. */
  now?: () => number;
  /** Lookup by tenant and event type. Keep subscription secrets on the server. */
  lookup: InboxOptions["lookup"];
  /** Enforce product-specific policy and note access, in addition to the lifecycle checks. */
  permit(tx: StoreReader, request: AccessRequest): boolean;
}

type HandlerHost = Pick<Host, "store" | "now" | "retainPreparedForMs" | "alarms"> & {
  current: RecordOptions<typeof Note>["current"];
};

export function noteHandlers({ store, now, retainPreparedForMs, alarms, current }: HandlerHost): Handlers<typeof notes.tools> {
  const db = records({
    app: notes, kind: "note", schema: Note, schemaVersion: 1,
    store, now, current, event: "changed", retainPreparedForMs,
  });
  return {
    async get(ctx, input) {
      const { etag, ...snapshot } = input.prepare ? await db.prepare(ctx) : db.read(ctx);
      return withEtag(snapshot, etag);
    },
    save(ctx, input) {
      const save = () => db.change(ctx, input.version, input.value);
      return alarms ? alarms.protect(save) : save();
    },
    receipt(ctx, input) {
      return { receipt: db.receipt(ctx, input.requestId) };
    },
  };
}

export function createService({ store, alarms, now, lookup, permit, retainPreparedForMs, ...auth }: Host) {
  const access = (tx: StoreReader, request: AccessRequest) => {
    const grant = registry.authorize(tx, request);
    return grant && permit(tx, request) === true ? grant : null;
  };
  const inbox = webhookInbox({
    store, alarms, manifest: notes.manifest, endpoint: webhook, lookup,
    current: (tx, org) => registry.grant(tx, org, "events:subscribe"),
    apply(tx, event) {
      const notice = registry.apply(tx, event);
      if (notice?.kind === "person_erased") {
        tx.delete(profileKey(notice.orgId, notice.userId));
        tx.delete(layoutKey(notice.orgId, notice.userId));
        registry.eraseReceipts(tx); // One bounded page. The scheduler handles any remaining pages.
      }
    },
  });
  const service = serveApp(notes, {
    ...auth,
    authorize: (request) => store.transaction((tx) => access(tx, request)),
    handlers: noteHandlers({ store, now, current: access, alarms, retainPreparedForMs }),
  });
  return {
    ...service,
    fetch: (request: Request) => request.url === webhook ? inbox.fetch(request) : service.fetch(request),
  };
}

/** Run drain() from a durable schedule on each owner, including after a process restart. */
export function createPublisher(options: Omit<OutboxOptions, "app" | "current">) {
  return outbox({ ...options, app: notes, current: (tx, target) => registry.grant(tx, target.orgId, "events:publish") });
}
