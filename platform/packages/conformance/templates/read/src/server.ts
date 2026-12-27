import type { output } from "zod";
import { serveApp, ToolRefusal, type AccessRequest, type AdmissionPort, type VerifierOptions } from "@admetos/sdk/app";
import { webhookInbox, type InboxOptions } from "@admetos/sdk/inbox";
import { lifecycle } from "@admetos/sdk/lifecycle";
import type { mcp20260728 } from "@admetos/sdk/mcp";
import type { ServiceMetric } from "@admetos/sdk/metrics";
import type { groupReads } from "@admetos/sdk/reads";
import { sameGrant } from "@admetos/sdk/records";
import type { AtomicStore, StoreReader, Transaction } from "@admetos/sdk/storage";
import { jobs, Status, webhook } from "./contract.js";

export const access = lifecycle(jobs);
export type JobKey = Readonly<{ orgId: string; installationId: string; urn: string }>;
export type Job = JobKey & output<typeof Status>;

export interface Host extends VerifierOptions {
  store: AtomicStore;
  admission?: AdmissionPort;
  /** Opt in only if every permitted reader sees precisely the same fields. */
  grouping?: { groupReads: typeof groupReads; capacity: number; size?: number; waitMs: number };
  mcp?: typeof mcp20260728;
  onService?: (event: ServiceMetric) => void;
  lookup: InboxOptions["lookup"];
  /** Check current product rights on the exact action. Controls have no action. */
  permit(tx: StoreReader, request: AccessRequest): boolean;
  /** Read from the same serializable transaction. Return the source's own identifying fields. */
  read(tx: StoreReader, key: JobKey): Job | null;
  /** Remove personal fields from this product when Accounts erases a person. */
  erase(tx: Transaction, orgId: string, userId: string): undefined;
}

export function createService({ store, lookup, permit, read, erase, grouping, ...options }: Host) {
  const current = (tx: StoreReader, request: AccessRequest) => {
    const grant = access.authorize(tx, request);
    return grant && permit(tx, request) === true ? grant : null;
  };
  const group = grouping?.groupReads({
    ...grouping, app: jobs, tool: "status", kind: "job", store, current, load: read,
    project: row => ({ urn: row.urn, state: row.state, version: row.version }),
  });
  const app = serveApp(jobs, {
    ...options,
    authorize: request => store.transaction(tx => current(tx, request)),
    handlers: {
      status(ctx, { urn }) {
        if (group) return group.read(ctx);
        return store.transaction(tx => {
          if (!sameGrant(ctx.grant, current(tx, ctx))) throw new ToolRefusal("forbidden");
          function checkTime() {
            ctx.signal.throwIfAborted();
            if (Date.now() >= ctx.principal.expiresAt * 1000) throw new ToolRefusal("forbidden");
          }
          checkTime();
          const orgId = ctx.principal.org.id, { installationId } = ctx.grant;
          const row = read(tx, Object.freeze({ orgId, installationId, urn }));
          if (row === null) throw new ToolRefusal("not_found");
          if (row.orgId !== orgId || row.installationId !== installationId || row.urn !== urn) {
            throw new Error("Inconsistent job binding");
          }
          const answer = Status.parse({ urn, state: row.state, version: row.version });
          checkTime();
          return answer;
        });
      },
    },
  });
  const inbox = webhookInbox({
    manifest: jobs.manifest, endpoint: webhook, store, lookup,
    current: (tx, org) => access.grant(tx, org, "events:subscribe"),
    apply(tx, event) {
      const notice = access.apply(tx, event);
      if (notice?.kind === "person_erased") {
        if (erase(tx, notice.orgId, notice.userId) !== undefined) throw new Error("Expected synchronous erasure");
        access.eraseReceipts(tx);
      }
    },
  });
  return {
    ...app,
    reads: group && { stats: group.stats, close: group.close },
    fetch: (req: Request) => req.url === webhook ? inbox.fetch(req) : app.fetch(req),
  };
}
