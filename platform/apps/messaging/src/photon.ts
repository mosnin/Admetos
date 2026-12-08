import { normalizeAddress, type InboundMessage, type MessagingChannel, type MessagingProvider } from "@admetos/contracts";
import { createLogger } from "@admetos/sdk/trace";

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
 */
export const PHOTON_API = "https://api.photon.codes";
/** The API contract date this adapter was written against. */
export const PHOTON_VERSION = "2026-07-01";
const TOLERANCE_SECONDS = 5 * 60;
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

function b64decode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64encode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** The Standard Webhooks signature of a body, `v1,<base64>`. Exported for tests and the conformance suite. */
export async function standardWebhookSignature(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const raw = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  const key = await crypto.subtle.importKey("raw", b64decode(raw), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  return `v1,${b64encode(mac)}`;
}

/** Verify a Standard Webhooks delivery. A rotating secret sends two signatures; either may match. */
export async function verifyStandardWebhook(secret: string, headers: Headers, body: string, nowSeconds: number): Promise<{ id: string } | null> {
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const sigs = headers.get("webhook-signature");
  if (!id || !ts || !sigs || !/^\d{1,12}$/.test(ts)) return null;
  if (Math.abs(nowSeconds - Number(ts)) > TOLERANCE_SECONDS) return null;
  let expected: string;
  try {
    expected = await standardWebhookSignature(secret, id, ts, body);
  } catch {
    return null;
  }
  for (const s of sigs.split(" ")) if (s.startsWith("v1,") && constantTimeEqual(s, expected)) return { id };
  return null;
}

interface PhotonMessage {
  id?: unknown;
  platform?: unknown;
  sentBy?: { handle?: unknown; id?: unknown; kind?: unknown };
  receivedBy?: { id?: unknown };
  space?: { id?: unknown; kind?: unknown };
  content?: { type?: unknown; text?: unknown };
  createdAt?: unknown;
}

/** Read Photon's `message.received` into the port's shape. Anything else (typing, receipts, groups, attachments) is not a message here. */
export function readPhotonEvent(deliveryId: string, raw: unknown, now: number): InboundMessage[] {
  const e = raw as { type?: unknown; data?: { object?: PhotonMessage } };
  if (!e || e.type !== "message.received") return [];
  const m = e.data?.object;
  if (!m || typeof m.id !== "string" || typeof m.platform !== "string") return [];
  const channel = PLATFORMS[m.platform];
  if (!channel || m.content?.type !== "text" || typeof m.content.text !== "string") return [];
  if (m.space?.kind !== "direct" || typeof m.space.id !== "string" || typeof m.receivedBy?.id !== "string") return [];
  const from = typeof m.sentBy?.handle === "string" ? normalizeAddress(channel, m.sentBy.handle) : undefined;
  if (!from) return [];
  const at = typeof m.createdAt === "string" ? Date.parse(m.createdAt) : NaN;
  return [
    {
      deliveryId,
      providerMessageId: m.id,
      channel,
      from,
      conversation: m.space.id,
      line: m.receivedBy.id,
      text: m.content.text.slice(0, 4000),
      senderKind: m.sentBy?.kind === "human" ? "human" : "agent",
      at: Number.isFinite(at) ? at : now,
    },
  ];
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
      const sent = await call<{ id: string }>(
        "POST",
        `/v1/projects/${project}/messages`,
        { spaceId, senderId, ...(replyTo ? { parentMessageId: replyTo } : {}), content: { type: "text", format: "plain", text } },
        `send-${key}`,
      );
      return { providerMessageId: sent.id, conversation: spaceId };
    },
    async receive({ headers, body, now }) {
      const ok = await verifyStandardWebhook(opts.webhookSecret, headers, body, Math.floor(now / 1000));
      if (!ok) return null;
      let raw: unknown;
      try {
        raw = JSON.parse(body);
      } catch {
        return [];
      }
      return readPhotonEvent(ok.id, raw, now);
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
