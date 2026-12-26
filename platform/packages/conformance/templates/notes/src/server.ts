import { serveApp, withEtag, type AccessRequest, type VerifierOptions } from "@admetos/sdk/app";
import { records } from "@admetos/sdk/records";
import { lifecycle } from "@admetos/sdk/lifecycle";
import { webhookInbox, type InboxOptions } from "@admetos/sdk/inbox";
import { outbox, type OutboxOptions } from "@admetos/sdk/outbox";
import type { AtomicStore, StoreReader } from "@admetos/sdk/storage";
import { Note, notes, webhook } from "./contract.js";

export const registry = lifecycle(notes);

export interface Host extends VerifierOptions {
  store: AtomicStore;
  /** Lookup by tenant and event type. Keep subscription secrets on the server. */
  lookup: InboxOptions["lookup"];
  /** Enforce product-specific policy and note access, in addition to the lifecycle checks. */
  permit(tx: StoreReader, request: AccessRequest): boolean;
}

export function createService({ store, lookup, permit, ...auth }: Host) {
  const access = (tx: StoreReader, request: AccessRequest) => {
    const grant = registry.authorize(tx, request);
    return grant && permit(tx, request) === true ? grant : null;
  };
  const inbox = webhookInbox({
    store, manifest: notes.manifest, endpoint: webhook, lookup,
    current: (tx, org) => registry.grant(tx, org, "events:subscribe"),
    apply: registry.apply,
  });
  const db = records({
    app: notes, kind: "note", schema: Note, schemaVersion: 1,
    store, current: access, event: "changed",
  });
  const service = serveApp(notes, {
    ...auth,
    authorize: (request) => store.transaction((tx) => access(tx, request)),
    handlers: {
      get(ctx) {
        const { version, value, etag } = db.read(ctx);
        return withEtag({ version, value }, etag);
      },
      save(ctx, input) {
        return db.change(ctx, input.version, input.value);
      },
      receipt(ctx, input) {
        return { receipt: db.receipt(ctx, input.requestId) };
      },
    },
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
