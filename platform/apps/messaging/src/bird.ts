import { normalizeAddress, type DeliveryReceipt, type DeliveryStatus, type InboundMessage, type MessagingChannel, type MessagingProvider, type ProviderDelivery } from "@admetos/contracts";
import { createLogger } from "@admetos/sdk/trace";
import { sha256 } from "./store.js";
import { verifyBirdSignature, verifyStandardWebhook } from "./webhooks.js";

const log = createLogger("messaging");

/**
 * The Bird adapter (bird.com Channels API, ADR 0063): SMS, and WhatsApp as an
 * alternative to Photon. The only file, with the composition root, that knows
 * the provider is Bird.
 *
 * - Lines: one Bird channel per messaging channel (an SMS number, a WhatsApp
 *   Business number), each with the number people write to.
 * - Sending: `POST /workspaces/<ws>/channels/<channel>/messages` with
 *   `Authorization: AccessKey <key>`, the receiver as a phone number contact,
 *   a plain text body and the service's key as `reference`. WhatsApp outside
 *   the 24 hour window after the person last wrote needs a template, which
 *   the service does not send: Bird refuses and the send reads `failed`.
 * - Webhooks: `{service, event, payload}`. `sms.inbound` and
 *   `whatsapp.inbound` are messages; the outbound events carry the status of
 *   a message the service sent (delivered, read, failed). Signed either with
 *   Standard Webhooks headers (`webhook-id`, `webhook-timestamp`,
 *   `webhook-signature`) or with Bird's subscription signature
 *   (`messagebird-signature`, `messagebird-request-timestamp`, over the
 *   timestamp, the URL and the body's SHA-256); both are checked in constant
 *   time within five minutes, and an unsigned delivery is refused.
 * - STOP, START and HELP are the service's own keywords on every channel.
 */
export const BIRD_API = "https://api.bird.com";
export const BIRD_PROVIDER = "bird";
const TIMEOUT_MS = 10_000;

export interface BirdLine {
  /** The Bird channel id (a UUID). */
  channelId: string;
  /** The number people write to, E.164. */
  address: string;
}

export interface BirdOptions {
  accessKey: string;
  workspaceId: string;
  signingKey: string;
  /** The full URL Bird posts to, which its subscription signature covers. */
  webhookUrl: string;
  lines: Partial<Record<"sms" | "whatsapp", BirdLine>>;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export class BirdError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`bird ${path} -> ${status}`);
  }
}

const STATUS: Record<string, DeliveryStatus> = {
  delivered: "delivered",
  read: "read",
  failed: "failed",
  delivery_failed: "failed",
  sending_failed: "failed",
  rejected: "failed",
  undeliverable: "failed",
};

type BirdPayload = {
  id?: unknown;
  channelId?: unknown;
  status?: unknown;
  direction?: unknown;
  createdAt?: unknown;
  sender?: { contact?: { identifierValue?: unknown } };
  body?: { type?: unknown; text?: { text?: unknown } };
};

/** Read one Bird webhook body. `configured`: channel id to the messaging channel it serves; anything else is not ours. */
export function readBirdDelivery(deliveryId: string, raw: unknown, now: number, configured: ReadonlyMap<string, MessagingChannel>): ProviderDelivery {
  const none: ProviderDelivery = { messages: [], receipts: [] };
  const e = raw as { service?: unknown; event?: unknown; payload?: BirdPayload };
  if (!e || typeof e.event !== "string" || !e.payload) return none;
  const p = e.payload;
  if (typeof p.id !== "string" || typeof p.channelId !== "string") return none;
  const channel = configured.get(p.channelId);
  if (!channel) return none;
  if (e.event === `${channel}.inbound`) {
    if (p.body?.type !== "text" || typeof p.body.text?.text !== "string") return none;
    const raw = p.sender?.contact?.identifierValue;
    const from = typeof raw === "string" ? normalizeAddress(channel, raw) : undefined;
    if (!from) return none;
    const at = typeof p.createdAt === "string" ? Date.parse(p.createdAt) : NaN;
    const message: InboundMessage = {
      deliveryId,
      providerMessageId: p.id,
      channel,
      from,
      conversation: `${p.channelId}:${from}`,
      line: p.channelId,
      text: p.body.text.text.slice(0, 4000),
      // A number writing in is a person; Bird does not classify senders further.
      senderKind: "human",
      at: Number.isFinite(at) ? at : now,
    };
    return { ...none, messages: [message] };
  }
  if (e.event.startsWith(`${channel}.`) && p.direction !== "incoming" && typeof p.status === "string" && STATUS[p.status]) {
    const receipt: DeliveryReceipt = { deliveryId, providerMessageId: p.id, status: STATUS[p.status]!, at: now };
    return { ...none, receipts: [receipt] };
  }
  return none;
}

export function birdProvider(opts: BirdOptions): MessagingProvider {
  const base = (opts.baseUrl ?? BIRD_API).replace(/\/+$/, "");
  const doFetch = opts.fetch ?? fetch;
  const configured = new Map<string, MessagingChannel>();
  for (const c of ["sms", "whatsapp"] as const) if (opts.lines[c]) configured.set(opts.lines[c]!.channelId, c);

  async function accept({ headers, body, now }: { headers: Headers; body: string; now: number }): Promise<ProviderDelivery | null> {
    const seconds = Math.floor(now / 1000);
    let deliveryId: string | undefined;
    if (headers.has("webhook-signature")) {
      deliveryId = (await verifyStandardWebhook(opts.signingKey, headers, body, seconds))?.id;
    } else if (headers.has("messagebird-signature")) {
      // This scheme names no delivery id: the body's hash is the same across retries.
      if (await verifyBirdSignature(opts.signingKey, opts.webhookUrl, headers, body, seconds)) deliveryId = `sha256:${await sha256(body)}`;
    }
    if (!deliveryId) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      return { messages: [], receipts: [] };
    }
    return readBirdDelivery(deliveryId, raw, now, configured);
  }

  return {
    name: BIRD_PROVIDER,
    channels: () => [...configured.values()],
    async prepare({ channel }) {
      const line = channel === "sms" || channel === "whatsapp" ? opts.lines[channel] : undefined;
      if (!line) throw new Error(`no ${channel} line`);
      return { to: line.address };
    },
    async release() {},
    async send({ channel, to, text, key }) {
      const line = channel === "sms" || channel === "whatsapp" ? opts.lines[channel] : undefined;
      if (!line) throw new Error(`no ${channel} line`);
      const path = `/workspaces/${encodeURIComponent(opts.workspaceId)}/channels/${encodeURIComponent(line.channelId)}/messages`;
      const res = await doFetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `AccessKey ${opts.accessKey}`, "content-type": "application/json", accept: "application/json", "idempotency-key": key },
        body: JSON.stringify({ receiver: { contacts: [{ identifierKey: "phonenumber", identifierValue: to }] }, body: { type: "text", text: { text } }, reference: key }),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        // Never the body: a provider error can echo what was sent.
        log.warn("bird refused", { channel, status: res.status });
        throw new BirdError(res.status, "/messages");
      }
      const sent = (await res.json()) as { id?: unknown; status?: unknown };
      if (typeof sent.id !== "string") throw new BirdError(502, "/messages");
      if (typeof sent.status === "string" && STATUS[sent.status] === "failed") throw new BirdError(422, "/messages");
      return { providerMessageId: sent.id, conversation: `${line.channelId}:${to}` };
    },
    accept,
    async receive(req) {
      return (await accept(req))?.messages ?? null;
    },
  };
}

/** `BIRD_CHANNELS`: JSON, `sms` and or `whatsapp` to `{channelId, address}`. Malformed entries are dropped and logged. */
export function parseBirdLines(raw: string | undefined): BirdOptions["lines"] {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const out: BirdOptions["lines"] = {};
    for (const c of ["sms", "whatsapp"] as const) {
      const l = v[c] as { channelId?: unknown; address?: unknown } | undefined;
      const address = typeof l?.address === "string" ? normalizeAddress(c, l.address) : undefined;
      if (l && typeof l.channelId === "string" && /^[0-9a-f-]{8,64}$/i.test(l.channelId) && address) out[c] = { channelId: l.channelId, address };
    }
    return out;
  } catch {
    log.error("BIRD_CHANNELS is malformed; Bird carries nothing");
    return {};
  }
}
