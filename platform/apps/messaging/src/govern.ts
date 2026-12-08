import { createLogger, errorFields } from "@admetos/sdk/trace";
import { GOVERN_APPROVAL_FILTER } from "./manifest.js";
import { onGovernEvent, type Core } from "./service.js";

const log = createLogger("messaging");

/** The pull consumer each workspace gets on the bus (specs/events.md, "Pull consumers"). */
export const CONSUMER_NAME = "messaging-approvals";

export interface ApprovalFeed {
  /** Make sure the consumer exists; idempotent. */
  ensure(orgId: string): Promise<void>;
  pull(orgId: string, max: number): Promise<{ id: string; event: { type: string; subject?: string; data?: unknown } }[]>;
  ack(orgId: string, ids: string[]): Promise<void>;
  nack(orgId: string, ids: string[], delaySeconds: number): Promise<void>;
}

/** The bus over HTTP, with the installation's machine token (`events:subscribe`) for each org. */
export function httpApprovalFeed(opts: { eventsUrl: string; token: (orgId: string, scopes: string[]) => Promise<string>; fetch: typeof fetch }): ApprovalFeed {
  const base = `${opts.eventsUrl.replace(/\/$/, "")}/v1/consumers/${CONSUMER_NAME}`;
  const call = async (orgId: string, method: string, path: string, body: unknown) => {
    const res = await opts.fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${await opts.token(orgId, ["events:subscribe"])}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!res.ok) throw new Error(`bus ${method} ${path || "/"} HTTP ${res.status}`);
    return res.json().catch(() => ({})) as Promise<Record<string, unknown>>;
  };
  return {
    async ensure(orgId) {
      await call(orgId, "PUT", "", { filter: GOVERN_APPROVAL_FILTER, start: "now", leaseSeconds: 60 });
    },
    async pull(orgId, max) {
      const r = await call(orgId, "POST", "/pull", { max });
      return Array.isArray(r.events) ? (r.events as { id: string; event: { type: string; subject?: string; data?: unknown } }[]) : [];
    },
    async ack(orgId, ids) {
      if (ids.length) await call(orgId, "POST", "/ack", { ids });
    },
    async nack(orgId, ids, delaySeconds) {
      if (ids.length) await call(orgId, "POST", "/nack", { ids, delaySeconds });
    },
  };
}

/**
 * For each workspace where someone asked for prompts: read Govern's approval
 * events and prompt, or close prompts. An event that fails is handed back to
 * be tried again after a minute; a workspace that fails is tried next run.
 */
export async function pumpApprovals(core: Core, feed: ApprovalFeed, opts: { maxPerOrg?: number } = {}): Promise<number> {
  const { results } = await core.db.prepare("SELECT org_id FROM consumers ORDER BY created_at LIMIT 200").all<{ org_id: string }>();
  let handled = 0;
  for (const { org_id: orgId } of results) {
    try {
      await feed.ensure(orgId);
      const events = await feed.pull(orgId, opts.maxPerOrg ?? 50);
      const done: string[] = [];
      const failed: string[] = [];
      for (const e of events) {
        try {
          await onGovernEvent(core, orgId, e.event);
          done.push(e.id);
        } catch (err) {
          log.warn("an approval event failed", { orgId, type: e.event.type, ...errorFields(err) });
          failed.push(e.id);
        }
      }
      await feed.ack(orgId, done);
      await feed.nack(orgId, failed, 60);
      handled += done.length;
    } catch (err) {
      log.warn("reading approval events failed", { orgId, ...errorFields(err) });
    }
  }
  return handled;
}
