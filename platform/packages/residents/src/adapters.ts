import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { record } from "@admetos/sdk/mcp-wire";
import { MCP_NATIVE_OPERATION_KEY, RETURNS_CREDENTIAL_META, HomeMessage, IDEMPOTENCY_META, MemberRoleView, INDETERMINATE_META, PENDING_APPROVAL_META, QuestionView, SendResult, TaintLabel, UNTRUSTED_INPUT_META, UNTRUSTED_OUTPUT_META, type EventEnvelope } from "@admetos/contracts";
import { tracedFetch } from "@admetos/sdk/trace";
import type { AskPort, BusPort, HomePort, GatewayOutcome, GatewayPort, MembersPort, ModelMessage, ModelPort, ModelReply, PrincipalPort, ToolSpec, WalletPort } from "./ports.js";

/**
 * Adapters from the resident ports to real services (ADR 0054). Every one
 * takes its `fetch`, sets a deadline (the caller's signal), carries the
 * current trace (`tracedFetch`), refuses redirects, and never logs or returns
 * a credential.
 */

type Fetch = typeof fetch;

/**
 * A model through an OpenAI-compatible chat completions endpoint. With
 * Cloudflare AI Gateway that is `<gateway>/compat/chat/completions`, models
 * named `<provider>/<model>`; the gateway holds the provider keys (BYOK in its
 * secrets store), so the host sends only the gateway's own token and the
 * alias of the key to use. Any other compatible endpoint (a provider's own,
 * a self-hosted router) is the same adapter with a different `url`.
 */
export interface ChatModelOptions {
  url: string;
  /** Sent as `cf-aig-authorization` for AI Gateway, or `authorization` elsewhere. Never a provider key on the BYOK route. */
  gatewayToken: () => Promise<string>;
  /** `cf-aig` for AI Gateway (default), `bearer` for a plain OpenAI-compatible endpoint. */
  auth?: "cf-aig" | "bearer";
  /** The stored-key alias for Admetos-paid calls. */
  admetosAlias: string;
  /** The stored-key alias for an org's own key, from the credential the resident names. Keeps orgs apart: one org can never name another's key. */
  byokAlias?: (org: string, credential: string) => string;
  fetch?: Fetch;
}

export const defaultByokAlias = (org: string, credential: string) => `${org}--${credential}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 128);

export function chatModel(o: ChatModelOptions): ModelPort {
  const f = tracedFetch(o.fetch ?? fetch);
  return {
    async complete({ org, route, messages, tools, signal }): Promise<ModelReply> {
      const token = await o.gatewayToken();
      const alias = route.via === "byok" ? (o.byokAlias ?? defaultByokAlias)(org, route.credential!) : o.admetosAlias;
      const headers: Record<string, string> = { "content-type": "application/json" };
      if ((o.auth ?? "cf-aig") === "cf-aig") {
        headers["cf-aig-authorization"] = `Bearer ${token}`;
        headers["cf-aig-byok-alias"] = alias;
      } else {
        headers.authorization = `Bearer ${token}`;
      }
      const res = await f(o.url, {
        method: "POST",
        headers,
        redirect: "manual",
        signal,
        body: JSON.stringify({
          model: route.model,
          messages: messages.map(toWire),
          ...(tools.length ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })) } : {}),
        }),
      });
      if (!res.ok) throw new Error(`model answered ${res.status}`);
      const body = (await res.json()) as {
        choices?: { message?: { content?: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const msg = body.choices?.[0]?.message ?? {};
      return {
        text: msg.content ?? "",
        toolCalls: (msg.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: parseArgs(c.function.arguments) })),
        usage: { inputTokens: body.usage?.prompt_tokens ?? 0, outputTokens: body.usage?.completion_tokens ?? 0 },
      };
    },
  };
}

function parseArgs(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toWire(m: ModelMessage): Record<string, unknown> {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
  if (m.role === "assistant" && m.toolCalls?.length) {
    return { role: "assistant", content: m.content || null, tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments) } })) };
  }
  return { role: m.role, content: m.content };
}

/**
 * The org's MCP gateway over Streamable HTTP, as the resident's principal.
 * A call carries its idempotency key in `params._meta` (`IDEMPOTENCY_META`).
 * Anything that may have run and gave no usable answer is `indeterminate`;
 * only a clear refusal is `refused`.
 */
export function mcpGateway(o: { url: string; fetch?: Fetch }): GatewayPort {
  const client = createGatewayClient({ url: o.url, fetch: tracedFetch(o.fetch ?? fetch), client: { name: "admetos-residents", version: "1" } });
  return {
    async listTools(token, signal): Promise<ToolSpec[]> {
      const tools = new Map<string, ToolSpec>();
      for await (const page of client.pages(token, signal)) {
        for (const t of page.tools) {
          if (typeof t.name !== "string" || !record(t.inputSchema) || tools.has(t.name)) throw new Error("Invalid gateway tool");
          // The host stores model history and must not receive minted secrets.
          if (record(t._meta) && t._meta[RETURNS_CREDENTIAL_META] === true) continue;
          const inputSchema = { ...t.inputSchema };
          const readOnly = record(t.annotations) && t.annotations.readOnlyHint === true;
          if (!readOnly) {
            // The effect ledger supplies one immutable key. Neither the
            // native product nor the synthetic wrapper key is a model input.
            if (record(inputSchema.properties)) {
              const fields = { ...inputSchema.properties };
              delete fields[MCP_NATIVE_OPERATION_KEY];
              delete fields.idempotencyKey;
              inputSchema.properties = fields;
            }
            if (Array.isArray(inputSchema.required)) {
              inputSchema.required = inputSchema.required.filter(k => k !== MCP_NATIVE_OPERATION_KEY && k !== "idempotencyKey");
            }
          }
          tools.set(t.name, { name: t.name, description: typeof t.description === "string" ? t.description : "", inputSchema, readOnly });
        }
      }
      return [...tools.values()];
    },
    async call(token, call, signal): Promise<GatewayOutcome> {
      let body;
      try {
        const meta = { [IDEMPOTENCY_META]: call.idempotencyKey, ...(call.untrusted ? { [UNTRUSTED_INPUT_META]: call.untrusted } : {}) };
        const args = { ...call.arguments };
        delete args[MCP_NATIVE_OPERATION_KEY];
        delete args.idempotencyKey;
        body = await client.request({ token, method: "tools/call", id: 2, params: { name: call.name, arguments: args, _meta: meta }, signal });
      } catch {
        return { kind: "indeterminate" };
      }
      if (body.status >= 500 || body.status === 408) return { kind: "indeterminate" };
      if (body.status < 200 || body.status >= 300) return { kind: "refused", message: `gateway answered ${body.status}` };
      if (body.error) {
        // An app's own error is labelled like its answer, in `error.data._meta` (ADR 0040, 0077); the gateway's refusals carry none.
        const data = body.error.data;
        const errMeta = data && typeof data === "object" && !Array.isArray(data) ? (data as { _meta?: Record<string, unknown> })._meta : undefined;
        const label = TaintLabel.safeParse(errMeta?.[UNTRUSTED_OUTPUT_META]);
        return { kind: "refused", message: body.error.message, ...(label.success ? { untrusted: label.data } : {}) };
      }
      const result = body.result;
      if (!result || !Array.isArray(result.content) || !result.content.every(record)) return { kind: "indeterminate" };
      const meta = record(result._meta) ? result._meta : {};
      if (meta[RETURNS_CREDENTIAL_META]) return { kind: "indeterminate" };
      if (meta[INDETERMINATE_META]) return { kind: "indeterminate" };
      const text = result.content.map(c => typeof c.text === "string" ? c.text : "").join("\n");
      // Held for approval: not run yet, and the gateway will tell the resident how it ends. Reported as an answer, not a failure.
      if (meta[PENDING_APPROVAL_META]) return { kind: "ok", content: text, isError: false };
      // The gateway's label on an untrusted answer (ADR 0040, 0077): the host carries it on the record.
      const label = TaintLabel.safeParse(meta[UNTRUSTED_OUTPUT_META]);
      return { kind: "ok", content: text, isError: result.isError === true, ...(label.success ? { untrusted: label.data } : {}) };
    },
  };
}

/** The wallet (billing app). Tokens carry `wallet:charge` for the agent layer's app; the key makes every write once. */
export function billingWallet(o: { url: string; token: (org: string) => Promise<string>; fetch?: Fetch; deadlineMs?: number }): WalletPort {
  const f = tracedFetch(o.fetch ?? fetch);
  const post = async (org: string, path: string, body: unknown) =>
    f(`${o.url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await o.token(org)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(o.deadlineMs ?? 10_000),
    });
  return {
    async hold({ org, idempotencyKey, micros, agentId }) {
      const res = await post(org, "/v1/holds", { idempotencyKey, micros, meter: "resident.turn", ...(agentId ? { agentId } : {}) });
      if (res.status === 402 || res.status === 409 || res.status === 403) return { refused: `wallet answered ${res.status}` };
      if (!res.ok) throw new Error(`wallet answered ${res.status}`);
      const body = (await res.json()) as { hold: { id: string } };
      return { id: body.hold.id };
    },
    async capture({ org, holdId, idempotencyKey, micros }) {
      const res = await post(org, `/v1/holds/${encodeURIComponent(holdId)}/capture`, { idempotencyKey, micros, meter: "resident.model" });
      if (!res.ok) throw new Error(`wallet answered ${res.status}`);
    },
    async release({ org, holdId }) {
      const res = await post(org, `/v1/holds/${encodeURIComponent(holdId)}/release`, {});
      if (!res.ok && res.status !== 409) throw new Error(`wallet answered ${res.status}`);
    },
  };
}

/** The bus: `POST /v1/events` with the agent layer's publish token. */
export function eventsBus(o: { url: string; token: (org: string) => Promise<string>; fetch?: Fetch; deadlineMs?: number }): BusPort {
  const f = tracedFetch(o.fetch ?? fetch);
  return {
    async publish(org: string, events: EventEnvelope[]) {
      const res = await f(`${o.url}/v1/events`, {
        method: "POST",
        headers: { authorization: `Bearer ${await o.token(org)}`, "content-type": "application/json" },
        body: JSON.stringify({ events }),
        redirect: "manual",
        signal: AbortSignal.timeout(o.deadlineMs ?? 10_000),
      });
      if (!res.ok) throw new Error(`bus answered ${res.status}`);
    },
  };
}

/**
 * Messaging's questions (ADR 0071), with the agent layer's machine token
 * (`messaging:send`, app `agents`). A clear 4xx on asking is a refusal the
 * resident is told about; anything else that fails throws, and the host
 * treats the question as possibly sent.
 */
export function messagingAsks(o: { url: string; token: (org: string) => Promise<string>; fetch?: Fetch }): AskPort {
  const f = tracedFetch(o.fetch ?? fetch);
  const call = async (org: string, method: "GET" | "POST", path: string, body: unknown, signal: AbortSignal) =>
    f(`${o.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${await o.token(org)}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      signal,
    });
  const gone = (id: string): QuestionView => ({ id: id as QuestionView["id"], status: "refused", reason: "not_found", expiresAt: 0 });
  const view = async (res: Response): Promise<QuestionView> => {
    if (!res.ok) throw new Error(`messaging answered ${res.status}`);
    return QuestionView.parse(((await res.json()) as { question?: unknown }).question);
  };
  return {
    async ask(org, question, signal) {
      const res = await call(org, "POST", "/v1/questions", question, signal);
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) return { id: question.id, status: "refused", reason: `messaging answered ${res.status}`, expiresAt: question.expiresAt };
      return view(res);
    },
    // Not found is its own answer: the question never reached Messaging, or is gone. It ends, it is not retried.
    async read(org, agent, id, signal) {
      const res = await call(org, "GET", `/v1/questions/${encodeURIComponent(id)}?agent=${encodeURIComponent(agent)}`, undefined, signal);
      return res.status === 404 ? gone(id) : view(res);
    },
    async close(org, agent, id, signal) {
      const res = await call(org, "POST", `/v1/questions/${encodeURIComponent(id)}/close`, { agent }, signal);
      return res.status === 404 ? gone(id) : view(res);
    },
  };
}

/** Messaging refused the request outright: it was not sent, and saying so is safe. */
export class HomeNotSent extends Error {}

/**
 * A resident's home conversation in Messaging (ADR 0076), with the agent
 * layer's machine token (`messaging:send`, app `agents`), as for questions.
 * Anything but a clear answer throws: the host reads that as "may have been
 * sent" for a reply and never sends it again.
 */
export function messagingHome(o: { url: string; token: (org: string) => Promise<string>; fetch?: Fetch }): HomePort {
  const f = tracedFetch(o.fetch ?? fetch);
  const call = async (org: string, method: "GET" | "POST" | "PUT", path: string, body: unknown, signal: AbortSignal) => {
    const res = await f(`${o.url}${path}`, {
      method,
      headers: { authorization: `Bearer ${await o.token(org)}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "manual",
      signal,
    });
    // A clear refusal of the request itself (not a timeout, not a limit): nothing was sent.
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) throw new HomeNotSent(`messaging answered ${res.status}`);
    if (!res.ok) throw new Error(`messaging answered ${res.status}`);
    return res;
  };
  const agentPath = (agent: string) => `/v1/agents/${encodeURIComponent(agent)}`;
  return {
    async introduce(org, agent, name, signal) {
      await call(org, "PUT", agentPath(agent), { name }, signal);
    },
    async inbox(org, agent, name, limit, signal) {
      const res = await call(org, "GET", `${agentPath(agent)}/inbox?limit=${limit}&name=${encodeURIComponent(name)}`, undefined, signal);
      return HomeMessage.array().parse(((await res.json()) as { messages?: unknown }).messages ?? []);
    },
    async acknowledge(org, agent, ids, signal) {
      if (ids.length) await call(org, "POST", `${agentPath(agent)}/inbox/ack`, { ids: ids.slice(0, 100) }, signal);
    },
    async reply(org, req, signal) {
      const res = await call(org, "POST", `${agentPath(req.agent)}/messages`, req, signal);
      return SendResult.parse(((await res.json()) as { message?: unknown }).message);
    },
  };
}

/** Govern's provisioning (ADR 0027 A1) and agent tokens (A2). */
export function governPrincipals(o: { url: string; token: (org: string) => Promise<string>; fetch?: Fetch; deadlineMs?: number }): PrincipalPort {
  const f = tracedFetch(o.fetch ?? fetch);
  const post = async (org: string, path: string, body: unknown) =>
    f(`${o.url}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${await o.token(org)}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(o.deadlineMs ?? 10_000),
    });
  return {
    async provision(org, key, name) {
      const res = await post(org, "/api/v2/specialists", { org, key, name });
      if (!res.ok) throw new Error(`govern answered ${res.status}`);
      const body = (await res.json()) as { agentId: string };
      return { agentId: body.agentId };
    },
    async token(org, agentId) {
      const res = await post(org, "/api/v2/specialists/token", { org, agentId });
      if (!res.ok) throw new Error(`govern answered ${res.status}`);
      // Accounts' token answer, passed on unchanged by Govern: a gateway token of at most five minutes.
      return ((await res.json()) as { access_token: string }).access_token;
    },
  };
}

/**
 * Accounts, for the roles of people who write to an org's resident (ADR 0076 decision 14):
 * `GET <accounts>/v1/orgs/:org/members/:person/role` with the agent layer's machine token at Accounts'
 * audience (client credentials, `resource=urn:admetos:accounts`, `org:read`), minted per org by `token`.
 * Null is "not a member". Anything else Accounts answers (a refusal, an outage, a body it cannot read)
 * throws, so the turn fails and gives its wakes back rather than hearing someone it should not.
 */
export function accountsMembers(o: { url: string; token: (org: string) => Promise<string>; fetch?: Fetch }): MembersPort {
  const f = tracedFetch(o.fetch ?? fetch);
  const base = o.url.replace(/\/+$/, "");
  return {
    async role(org, person, signal) {
      const res = await f(`${base}/v1/orgs/${encodeURIComponent(org)}/members/${encodeURIComponent(person)}/role`, {
        headers: { authorization: `Bearer ${await o.token(org)}`, accept: "application/json" },
        redirect: "manual",
        signal,
      });
      if (!res.ok) throw new Error(`accounts answered ${res.status}`);
      return MemberRoleView.parse(await res.json()).role;
    },
  };
}
