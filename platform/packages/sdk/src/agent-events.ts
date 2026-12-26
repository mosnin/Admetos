import { GrantRevision, parseUrn } from "@admetos/contracts";
import type { AccessRequest, ToolContext } from "./app.js";
import type { Application } from "./definition.js";
import { createEvent } from "./events.js";
import { AdmetosError, encodeJson, isObject, postOnce, serviceBase, type ClientOptions } from "./transport.js";

export interface AgentFact {
  /** Stable id and time of the original occurrence. Keep them across reconciliation. */
  id: string;
  time: string;
  data: Record<string, unknown>;
}

export interface AgentEventOptions<Name extends string = string>
    extends Pick<ClientOptions, "fetch" | "onRequest" | "timeoutMs"> {
  /** Opt in individual write tools. One live event type per tool, declared by the app. */
  byTool: Partial<Record<Name, string>>;
  /** Fetch an events:publish machine token for this installation. */
  machineToken(orgId: string, signal: AbortSignal): Promise<string>;
  eventsUrl?: string;
}

type Check = (request: AccessRequest) => GrantRevision | null | Promise<GrantRevision | null>;

/**
 * A live proof is scoped to the active server handler. Do not turn it into a
 * queue entry, a fallback as a different actor, or a second attempt on failure.
 */
export function liveReports(app: Application, options: AgentEventOptions, authorize: Check) {
  const { manifest } = app;
  const url = serviceBase(options.eventsUrl ?? "https://events.admetos.org") + "/v1/events";
  if (!manifest.auth.scopes.includes("events:publish") || typeof options.machineToken !== "function") {
    throw new TypeError("Expected an installed event publisher");
  }
  const types = new Map<string, string>();
  for (const [name, type] of Object.entries(options.byTool)) {
    const tool = Object.hasOwn(app.tools, name) ? app.tools[name] : undefined;
    if (!tool?.agents || tool.policy.effect !== "write" || !tool.policy.target ||
        !type || !manifest.events.publishes.some((e) => e.type === type)) {
      throw new TypeError("Agent reports require an opted-in record write and a declared event");
    }
    types.set(name, type);
  }

  return (ctx: ToolContext, proof: string | undefined) => {
    const type = types.get(ctx.action.tool);
    if (!type || ctx.principal.kind !== "agent" || !proof) return;
    const { principal, signal, traceparent, route, grant } = ctx;
    const target = parseUrn(route.subject);
    const { machineToken, fetch, onRequest, timeoutMs } = options;
    let started = false, confirmed = false;
    const active = async () => {
      if (!proof || signal.aborted) throw new AdmetosError("forbidden");
      const check = GrantRevision.safeParse(await authorize(ctx));
      if (!proof || signal.aborted || principal.expiresAt * 1000 <= Date.now() || !check.success ||
          check.data.installationId !== grant.installationId || check.data.revision !== grant.revision) {
        throw new AdmetosError("forbidden");
      }
    };
    async function report(fact: AgentFact): Promise<string> {
      if (started || !proof || !type || !target || !type.startsWith("com.admetos." + manifest.id + "." + target.kind + ".")) {
        throw new AdmetosError("forbidden");
      }
      started = true;
      const event = createEvent({
        source: "adm://" + manifest.id, type, subject: route.subject, orgid: route.orgId,
        actorid: principal.id, actortype: "agent", traceparent,
        data: fact.data, id: fact.id, time: fact.time, idempotencykey: "sdk.agent." + fact.id,
      });
      const body = encodeJson({ events: [event] });
      await active();
      const token = await machineToken(route.orgId, signal);
      if (typeof token !== "string" || !/^[\x21-\x7e]{1,16384}$/.test(token)) throw new AdmetosError("unauthenticated");
      await active();
      if (!proof || signal.aborted) throw new AdmetosError("forbidden");
      const { status, data } = await postOnce({ fetch, onRequest, timeoutMs }, {
        operation: "publish", url, signal, traceparent, authorization: "Bearer " + token, agentProof: proof, body,
      });
      if (status < 200 || status >= 300 || !isObject(data) || !Array.isArray(data.accepted) ||
          data.accepted.length !== 1 || data.accepted[0] !== event.id ||
          (isObject(data.deduplicated) && data.deduplicated[event.id] !== undefined && data.deduplicated[event.id] !== event.id)) {
        throw new AdmetosError("invalid_response", true, status);
      }
      confirmed = true;
      return event.id;
    }
    return {
      report,
      close() { proof = undefined; },
      attempted: () => started,
      unresolved: () => started && !confirmed,
    };
  };
}
