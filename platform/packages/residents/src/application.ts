import { AgentId, ResidentId, federatedToolName } from "@admetos/contracts";
import { AdmetosError, type Application, type ToolDefinitions } from "@admetos/sdk/app";
import {
  openModelTurn, type AgentReadBinding, type AgentTool, type AgentTurnOptions, type ModelTurnOptions, type ModelView,
} from "@admetos/sdk/agent";
import { memoryStore } from "@admetos/sdk/storage";
import type { GatewayOutcome, ResidentReadPort, ResidentReadStep } from "./ports.js";

type Reads<T extends ToolDefinitions> = AgentTool<T> & {
  [N in keyof T & string]: T[N] extends { policy: { effect: "read" } }
    ? T[N] extends { keyArgument: string } ? never : N
    : never
}[keyof T & string];

export interface ResidentReadOptions<T extends ToolDefinitions, K extends Reads<T>>
  extends Pick<AgentTurnOptions<K>,
    "agentId" | "orgId" | "slug" | "issuer" | "jwks" | "baseUrl" | "fetch" | "onRequest" |
    "timeoutMs" | "mcp" | "durationMs" | "permit"> {
  readonly residentId: string;
  /** The host derives the federated name from the declaration. It cannot be renamed to pass a different filter. */
  readonly tools: { readonly [N in K]: Omit<ModelView<T[N]>, "name"> };
  /** Check exact correspondence before any selected fields enter the transcript. */
  readonly accept: AgentReadBinding["accept"];
}

function notSent(): GatewayOutcome {
  return { kind: "refused", message: "The host did not send this read." };
}

/**
 * One installed app and one resident. Supply this as the host's gateway after provisioning.
 * All authority comes from the normal agent, gateway and product. There is no general invoke port.
 */
export function residentReads<T extends ToolDefinitions, const K extends Reads<T>>(
  app: Application<T>, options: ResidentReadOptions<T, K>,
): ResidentReadPort {
  const {
    residentId, orgId, agentId, slug, baseUrl, issuer, jwks, mcp, fetch, onRequest,
    permit, accept, timeoutMs, durationMs,
  } = options;
  if (!ResidentId.safeParse(residentId).success || !AgentId.safeParse(agentId).success ||
      typeof permit !== "function" || typeof accept !== "function") throw new AdmetosError("invalid_argument");
  const selection = Object.keys(options.tools) as K[];
  if (!selection.length || selection.length > 25) throw new AdmetosError("invalid_argument");
  const choices = selection.map((local) => {
    const tool = app.tools[local];
    if (!Object.hasOwn(app.tools, local) || tool?.agents !== true || tool.policy.effect !== "read" ||
        tool.policy.credential || tool.policy.irreversible || tool.keyArgument !== undefined) {
      throw new AdmetosError("forbidden");
    }
    const name = federatedToolName(app.manifest.id, local);
    const view = structuredClone(options.tools[local]);
    return { local, name, view: { ...view, name } };
  });

  // A fresh offer per model reply also isolates overlapping residents and outstanding, abandoned calls.
  const port: ResidentReadPort = {
    async openRead({ residentId: id, orgId: org, agentId: agent, token, signal, active, allowed, untrusted, maxResult }) {
      if (id !== residentId || org !== orgId || agent !== agentId) throw new AdmetosError("forbidden");
      const visible = choices.filter(({ name }) => allowed(name));
      if (!visible.length) return;
      const names = visible.map(item => item.local);
      // Filtering preserves the mapping between each selected key and its own view.
      const tools = Object.fromEntries(visible.map(({ local, view }) => [local, view])) as ModelTurnOptions<T, K>["tools"];
      const turn = await openModelTurn<T, K>(app, {
        orgId, agentId, slug, issuer, jwks, baseUrl, mcp, fetch, onRequest, timeoutMs, durationMs,
        token: async () => {
          if (!await active()) throw new AdmetosError("forbidden");
          return token;
        },
        maxCalls: 1, catalogCheck: "page", permit, tools, signal, untrusted,
        // This port cannot submit or resume a write. Only the resident's existing ledger stores the attempt.
        store: memoryStore(),
      });
      try {
        const offer = turn.offer(names);
        if (offer.tools.some(t => !t.readOnly)) throw new AdmetosError("forbidden");
        const step: ResidentReadStep = {
          tools: offer.tools,
          signal: turn.signal,
          close: turn.close,
          async respond(calls, effect) {
            try {
              const result = await offer.respond(calls, { idempotencyKey: effect, accept });
              const label = turn.status().untrusted;
              if (result.kind === "read") {
                const content = result.message.content;
                if (content.length > maxResult) return { kind: "indeterminate" };
                return { kind: "ok", content, isError: false, untrusted: label };
              }
              if (result.kind === "stopped") return notSent();
              if (result.kind !== "blocked") return { kind: "indeterminate" };
              switch (result.outcome.kind) {
                case "refused": return { kind: "refused", message: "The gateway declined this read.", untrusted: label };
                case "tool_error": return { kind: "ok", isError: true, content: "The product returned no verified result.", untrusted: label };
                // No unreviewed approval, raw error text, or ambiguous answer enters the transcript.
                default: return { kind: "indeterminate" };
              }
            } catch (error) {
              if (error instanceof AdmetosError && !error.sent) return notSent();
              return { kind: "indeterminate" };
            }
          },
        };
        return Object.freeze(step);
      } catch (error) {
        turn.close();
        throw error;
      }
    },
  };
  return Object.freeze(port);
}
