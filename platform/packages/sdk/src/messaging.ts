import { MESSAGING_AUDIENCE, InboxMessage, MessageId, SendResult, SendRequest } from "@admetos/contracts";
import { appToken } from "./auth.js";
import { serviceRequests } from "./service-request.js";

/**
 * A product's client for account messaging (ADR 0037): text a person who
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
  const { url, issuer, clientId, clientSecret, org, timeoutMs } = opts;
  const doFetch = opts.fetch ?? fetch;
  let cached: { token: string; until: number } | undefined;

  async function token(signal: AbortSignal): Promise<string> {
    if (cached && cached.until > Date.now()) return cached.token;
    const start = Date.now();
    const t = await appToken({
      issuer, clientId, clientSecret, org, resource: MESSAGING_AUDIENCE,
      scopes: ["messaging:read", "messaging:send"], fetch: doFetch, signal,
    });
    signal.throwIfAborted();
    cached = { token: t.access_token, until: start + Math.max(0, Math.min(300, t.expires_in) - 60) * 1000 };
    return t.access_token;
  }

  const call = serviceRequests({
    url, token, fetch: doFetch, timeoutMs: timeoutMs ?? 10_000,
    failure(status, code) {
      if (status === 401 || status === 403) cached = undefined;
      return new MessagingError(status, code);
    },
  });
  const invalid = () => new MessagingError(0, "invalid_response");

  return {
    async send(req) {
      const input = SendRequest.safeParse(req);
      if (!input.success) throw new MessagingError(0, "invalid_argument");
      const result = SendResult.safeParse((await call("POST", "/v1/messages", input.data)).message);
      if (!result.success) throw invalid();
      return result.data;
    },
    async inbox(o = {}) {
      const limit = o.limit ?? 20;
      if (!Number.isSafeInteger(limit)) throw new MessagingError(0, "invalid_argument");
      const r = await call("GET", `/v1/inbox?limit=${Math.min(Math.max(limit, 1), 100)}`);
      const result = InboxMessage.array().max(100).safeParse(r.messages);
      if (!result.success) throw invalid();
      return result.data;
    },
    async acknowledge(ids) {
      if (!ids.length) return 0;
      const input = MessageId.array().max(100).safeParse(ids);
      if (!input.success) throw new MessagingError(0, "invalid_argument");
      const { acknowledged } = await call("POST", "/v1/inbox/ack", { ids: input.data });
      if (typeof acknowledged !== "number" || !Number.isSafeInteger(acknowledged) ||
          acknowledged < 0 || acknowledged > input.data.length) throw invalid();
      return acknowledged;
    },
  };
}
