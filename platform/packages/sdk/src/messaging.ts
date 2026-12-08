import { MESSAGING_AUDIENCE, InboxMessage, SendResult, type SendRequest } from "@admetos/contracts";
import { appToken } from "./auth.js";
import { outboundTraceparent } from "./trace.js";

/**
 * A product's client for account messaging (ADR 0036): text a person who
 * chose the product in this workspace, and read what they sent it. Agents do
 * not use this: they call `messaging_send` and `messaging_inbox` through the
 * workspace's MCP gateway, where policy runs.
 *
 * The token is the installation's machine token at `urn:admetos:messaging`
 * for one workspace, minted here and cached until a minute before it ends.
 */
export interface MessagingClientOptions {
  /** The messaging service, e.g. `https://messaging.admetos.org`. */
  url: string;
  issuer?: string;
  clientId: string;
  clientSecret: string;
  /** The workspace the product is installed in. */
  org: string;
  fetch?: typeof fetch;
  /** Milliseconds per call. Default 10 000. */
  timeoutMs?: number;
}

export class MessagingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`messaging: ${status} ${code}`);
  }
}

export interface MessagingClient {
  /** Send one message. Retry with the same `idempotencyKey`; a refusal is an answer, not an error. */
  send(req: SendRequest): Promise<SendResult>;
  /** Unread messages people sent to the product, oldest first. */
  inbox(opts?: { limit?: number }): Promise<InboxMessage[]>;
  /** Mark messages read so `inbox` stops returning them. */
  acknowledge(ids: string[]): Promise<number>;
}

export function messagingClient(opts: MessagingClientOptions): MessagingClient {
  const base = opts.url.replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  let cached: { token: string; until: number } | undefined;

  async function token(): Promise<string> {
    if (cached && cached.until > Date.now()) return cached.token;
    const t = await appToken({
      ...(opts.issuer ? { issuer: opts.issuer } : {}),
      clientId: opts.clientId,
      clientSecret: opts.clientSecret,
      org: opts.org,
      resource: MESSAGING_AUDIENCE,
      scopes: ["messaging:read", "messaging:send"],
      fetch: doFetch,
    });
    cached = { token: t.access_token, until: Date.now() + Math.max(0, t.expires_in - 60) * 1000 };
    return cached.token;
  }

  async function call(method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
    const traceparent = outboundTraceparent();
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${await token()}`,
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(traceparent ? { traceparent } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      if (res.status === 401) cached = undefined;
      throw new MessagingError(res.status, typeof json.error === "string" ? json.error : "error");
    }
    return json;
  }

  return {
    async send(req) {
      return SendResult.parse((await call("POST", "/v1/messages", req)).message);
    },
    async inbox(o = {}) {
      const r = await call("GET", `/v1/inbox?limit=${Math.min(Math.max(o.limit ?? 20, 1), 100)}`);
      return InboxMessage.array().parse(r.messages);
    },
    async acknowledge(ids) {
      if (!ids.length) return 0;
      const r = await call("POST", "/v1/inbox/ack", { ids });
      return typeof r.acknowledged === "number" ? r.acknowledged : 0;
    },
  };
}
