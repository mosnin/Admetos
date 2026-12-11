import { normalizeAddress, type DeliveryReceipt, type InboundMessage, type MessagingChannel, type MessagingProvider, type ProviderDelivery } from "@admetos/contracts";
import { createLogger } from "@admetos/sdk/trace";
import { verifyStandardWebhook } from "./webhooks.js";

const log = createLogger("messaging");

/**
 * The Photon adapter (Photon API 2.0, `https://api.photon.codes/v1`): the
 * only file, with the composition root, that knows the provider is Photon.
 *
 * - iMessage: each handle gets a shared-line assignment, so the person texts
 *   an assigned number from their own Apple account. A shared line cannot
 *   start a conversation; the proof makes the person write first, and every
 *   later message answers in that conversation (its space and line).
 * - SMS, WhatsApp, Telegram, email: one configured line per channel (a
 *   Photon user of the project: its id, and the address people write to).
 * - Webhooks: Standard Webhooks, HMAC-SHA256 of `id.timestamp.body` with the
 *   endpoint's `whsec_` secret, within five minutes, compared in constant
 *   time; `webhook-id` is the same across retries and is the dedupe key.
 *   The body is the event itself (`{id, type, apiVersion, data: {projectId,
 *   object}}`), never wrapped; an event of another API version or another
 *   project is acknowledged and ignored.
 * - Receipts: `message.delivered` and `message.failed` name the message
 *   `send` returned. A send answered with status `failed` did not go.
 * - Retries: Photon retries 404, 408, 429, 5xx and timeouts, stops on any
 *   other 4xx, and disables the destination on 410, so the service answers
 *   503 to ask again and never 410.
 */
export const PHOTON_API = "https://api.photon.codes";
/** The API contract date this adapter was written against. */
export const PHOTON_VERSION = "2026-07-01";
const TIMEOUT_MS = 10_000;

export interface PhotonLine {
  /** The project's Photon user for this channel (`pho_usr_…`). */
  user: string;
  /** What a person writes to: a number, an address, or the bot's t.me link. */
  address: string;
}

export interface PhotonOptions {
  apiKey: string;
  projectId: string;
  webhookSecret: string;
  /** iMessage needs no line here: it uses shared-line assignments. */
  lines: Partial<Record<Exclude<MessagingChannel, "imessage">, PhotonLine>>;
  imessage: boolean;
  baseUrl?: string;
  fetch?: typeof fetch;
}

const PLATFORMS: Record<string, MessagingChannel> = { imessage: "imessage", sms: "sms", whatsapp: "whatsapp", whatsapp_business: "whatsapp", telegram: "telegram", email: "email" };

export class PhotonError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`photon ${path} -> ${status}`);
  }
}

export { standardWebhookSignature, verifyStandardWebhook } from "./webhooks.js";

interface PhotonMessage {
  id?: unknown;
  platform?: unknown;
  sentBy?: { handle?: unknown; id?: unknown; kind?: unknown };
  /** Present in some versions' examples; otherwise the line is the space's other participant. */
  receivedBy?: { id?: unknown };
  space?: { id?: unknown; kind?: unknown; participantIds?: unknown };
  content?: { type?: unknown; text?: unknown };
  createdAt?: unknown;
}

/** Read Photon's `message.received` into the port's shape. Anything else (typing, receipts, groups, attachments) is not a message here. */
export function readPhotonEvent(deliveryId: string, raw: unknown, now: number, expect: { projectId?: string } = {}): InboundMessage[] {
  return readPhotonDelivery(deliveryId, raw, now, expect).messages;
}

type PhotonEvent = { type?: unknown; apiVersion?: unknown; data?: { projectId?: unknown; object?: PhotonMessage } };

/** Everything in one Photon event: a received message, or a receipt for one the service sent. */
export function readPhotonDelivery(deliveryId: string, raw: unknown, now: number, expect: { projectId?: string } = {}): ProviderDelivery {
  const none: ProviderDelivery = { messages: [], receipts: [] };
  const e = raw as PhotonEvent;
  if (!e || typeof e !== "object") return none;
  // Another version's payloads mean something else; another project's are not ours.
  if (e.apiVersion !== undefined && e.apiVersion !== PHOTON_VERSION) {
    log.warn("a Photon event of another API version", { apiVersion: String(e.apiVersion).slice(0, 20) });
    return none;
  }
  if (expect.projectId && e.data?.projectId !== undefined && e.data.projectId !== expect.projectId) return none;
  const m = e.data?.object;
  if (e.type === "message.delivered" || e.type === "message.failed") {
    if (!m || typeof m.id !== "string") return none;
    const receipt: DeliveryReceipt = { deliveryId, providerMessageId: m.id, status: e.type === "message.delivered" ? "delivered" : "failed", at: now };
    return { messages: [], receipts: [receipt] };
  }
  if (e.type !== "message.received") return none;
  const message = readReceived(deliveryId, m, now);
  return { messages: message ? [message] : [], receipts: [] };
}

function readReceived(deliveryId: string, m: PhotonMessage | undefined, now: number): InboundMessage | undefined {
  if (!m || typeof m.id !== "string" || typeof m.platform !== "string") return undefined;
  const channel = PLATFORMS[m.platform];
  if (!channel || m.content?.type !== "text" || typeof m.content.text !== "string") return undefined;
  if (m.space?.kind !== "direct" || typeof m.space.id !== "string") return undefined;
  const senderId = typeof m.sentBy?.id === "string" ? m.sentBy.id : undefined;
  const others = Array.isArray(m.space.participantIds) ? m.space.participantIds.filter((p): p is string => typeof p === "string" && p !== senderId) : [];
  const line = typeof m.receivedBy?.id === "string" ? m.receivedBy.id : others.length === 1 ? others[0] : undefined;
  if (!line) return undefined;
  const from = typeof m.sentBy?.handle === "string" ? normalizeAddress(channel, m.sentBy.handle) : undefined;
  if (!from) return undefined;
  const at = typeof m.createdAt === "string" ? Date.parse(m.createdAt) : NaN;
  return {
    deliveryId,
    providerMessageId: m.id,
    channel,
    from,
    conversation: m.space.id,
    line,
    text: m.content.text.slice(0, 4000),
    senderKind: m.sentBy?.kind === "human" ? "human" : "agent",
    at: Number.isFinite(at) ? at : now,
  };
}

export function photonProvider(opts: PhotonOptions): MessagingProvider {
  const base = (opts.baseUrl ?? PHOTON_API).replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  const project = encodeURIComponent(opts.projectId);

  async function call<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${opts.apiKey}`,
        accept: "application/json",
        "photon-version": PHOTON_VERSION,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      // Never the body: a provider error can echo what was sent.
      log.warn("photon refused", { path: path.replace(/pho_[a-z]+_[0-9a-z]+/g, ":id"), status: res.status });
      throw new PhotonError(res.status, path);
    }
    return (res.status === 204 ? {} : await res.json()) as T;
  }

  const platformOf = (c: MessagingChannel) => c;

  async function accept({ headers, body, now }: { headers: Headers; body: string; now: number }): Promise<ProviderDelivery | null> {
    const ok = await verifyStandardWebhook(opts.webhookSecret, headers, body, Math.floor(now / 1000));
    if (!ok) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      return { messages: [], receipts: [] };
    }
    return readPhotonDelivery(ok.id, raw, now, { projectId: opts.projectId });
  }

  return {
    name: "photon",
    channels() {
      return [...(opts.imessage ? (["imessage"] as const) : []), ...(Object.keys(opts.lines) as MessagingChannel[])];
    },
    async prepare({ channel, address, key }) {
      if (channel === "imessage") {
        if (!address) throw new Error("iMessage needs the handle");
        const a = await call<{ id: string; assignedPhoneNumber: string }>("POST", `/v1/projects/${project}/platforms/imessage/assignments`, { handle: address }, `assign-${key}`);
        return { to: a.assignedPhoneNumber, line: a.id };
      }
      const line = opts.lines[channel];
      if (!line) throw new Error(`no ${channel} line`);
      return { to: line.address };
    },
    async release({ channel, line }) {
      if (channel !== "imessage") return;
      await call("DELETE", `/v1/projects/${project}/platforms/imessage/assignments/${encodeURIComponent(line)}`);
    },
    async send({ channel, to, text, key, conversation, line, replyTo }) {
      let spaceId = conversation;
      let senderId = line;
      if (!spaceId || !senderId) {
        // Start a conversation from the channel's line. A shared iMessage line cannot: the person writes first.
        const own = channel === "imessage" ? undefined : opts.lines[channel];
        if (!own) throw new Error(`cannot start a ${channel} conversation`);
        const user = await call<{ id: string }>("POST", `/v1/projects/${project}/users`, { handle: to, platform: platformOf(channel) });
        const space = await call<{ id: string }>("POST", `/v1/projects/${project}/spaces`, { participantIds: [own.user, user.id], platform: platformOf(channel) }, `space-${key}`);
        spaceId = space.id;
        senderId = own.user;
      }
      const sent = await call<{ id: string; status?: string }>(
        "POST",
        `/v1/projects/${project}/messages`,
        { spaceId, senderId, ...(replyTo ? { parentMessageId: replyTo } : {}), content: { type: "text", format: "plain", text } },
        `send-${key}`,
      );
      // Photon answers `failed` when it could not send at all; dispatched and accepted mean it is on its way.
      if (sent.status === "failed") throw new PhotonError(422, "/messages");
      return { providerMessageId: sent.id, conversation: spaceId };
    },
    accept,
    async receive(req) {
      return (await accept(req))?.messages ?? null;
    },
  };
}

/** `PHOTON_LINES`: JSON, channel to `{user, address}`. Malformed entries are dropped and logged. */
export function parsePhotonLines(raw: string | undefined): PhotonOptions["lines"] {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const out: PhotonOptions["lines"] = {};
    for (const c of ["sms", "whatsapp", "telegram", "email"] as const) {
      const l = v[c] as { user?: unknown; address?: unknown } | undefined;
      if (l && typeof l.user === "string" && /^pho_usr_/.test(l.user) && typeof l.address === "string" && l.address) out[c] = { user: l.user, address: l.address };
    }
    return out;
  } catch {
    log.error("PHOTON_LINES is malformed; only iMessage is available");
    return {};
  }
}
