import { CHANNELS, type InboundMessage, type MessagingChannel, type MessagingProvider } from "@admetos/contracts";

/**
 * The messaging provider port (ADR 0037), offline: a deterministic fake for
 * tests and demos, and the checks any adapter passes before the service
 * trusts it with a person's handles. Nothing here reaches a network.
 */

export const FAKE_MESSAGING_SECRET = "fake-messaging-webhook-secret";
const WINDOW_SECONDS = 5 * 60;

export interface FakeSend {
  channel: MessagingChannel;
  to: string;
  text: string;
  key: string;
  conversation?: string | undefined;
  line?: string | undefined;
  replyTo?: string | undefined;
}

export interface FakeMessagingProvider extends MessagingProvider {
  /** Everything sent, in order. A retried key is recorded once. */
  readonly sent: FakeSend[];
  /** Lines `prepare` assigned and not released. */
  readonly lines: Map<string, { channel: MessagingChannel; address?: string | undefined }>;
  /** Make every call throw as if the provider did not answer, until set back. */
  down: boolean;
  /** A signed delivery of one message, as the provider would post it. */
  delivery(m: { id: string; channel: MessagingChannel; from: string; text: string; at?: number; senderKind?: "human" | "agent"; secret?: string; timestamp?: number }): Promise<{ headers: Headers; body: string }>;
  /** The texts sent to an address, oldest first. */
  textsTo(address: string): string[];
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
  return [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Where each channel's messages go in the fake: reserved test numbers and example.com. */
export const FAKE_LINES: Readonly<Record<MessagingChannel, string>> = {
  imessage: "+15550100900",
  sms: "+15550100901",
  whatsapp: "+15550100902",
  telegram: "https://t.me/example_admetos_bot",
  email: "messages@example.com",
  slack: "https://slack.com/app_redirect?app=A0EXAMPLE",
};

export function fakeMessagingProvider(opts: { channels?: readonly MessagingChannel[]; secret?: string } = {}): FakeMessagingProvider {
  const secret = opts.secret ?? FAKE_MESSAGING_SECRET;
  const channels = [...(opts.channels ?? CHANNELS)];
  const sent: FakeSend[] = [];
  const keys = new Map<string, string>();
  const lines = new Map<string, { channel: MessagingChannel; address?: string | undefined }>();
  let seq = 0;
  const fake: FakeMessagingProvider = {
    name: "fake",
    sent,
    lines,
    down: false,
    channels: () => channels,
    async prepare({ channel, address, key }) {
      if (fake.down) throw new Error("provider down");
      const line = `line_${key}`;
      if (channel === "imessage") lines.set(line, { channel, address });
      return channel === "imessage" ? { to: FAKE_LINES.imessage, line } : { to: FAKE_LINES[channel] };
    },
    async release({ line }) {
      if (fake.down) throw new Error("provider down");
      lines.delete(line);
    },
    async send(req) {
      if (fake.down) throw new Error("provider down");
      const known = keys.get(req.key);
      if (known) return { providerMessageId: known, conversation: req.conversation ?? `conv_${req.to}` };
      const id = `fake_msg_${++seq}`;
      keys.set(req.key, id);
      sent.push({ channel: req.channel, to: req.to, text: req.text, key: req.key, conversation: req.conversation, line: req.line, replyTo: req.replyTo });
      return { providerMessageId: id, conversation: req.conversation ?? `conv_${req.to}` };
    },
    async receive({ headers, body, now }) {
      const id = headers.get("fake-id");
      const ts = headers.get("fake-timestamp");
      const sig = headers.get("fake-signature");
      if (!id || !ts || !sig || !/^\d+$/.test(ts)) return null;
      if (Math.abs(Math.floor(now / 1000) - Number(ts)) > WINDOW_SECONDS) return null;
      if (!equal(sig, await hmacHex(secret, `${id}.${ts}.${body}`))) return null;
      try {
        const m = JSON.parse(body) as Omit<InboundMessage, "deliveryId">;
        return [{ ...m, deliveryId: id }];
      } catch {
        return [];
      }
    },
    async delivery(m) {
      const at = m.at ?? Date.now();
      const body = JSON.stringify({
        providerMessageId: `fake_in_${m.id}`,
        channel: m.channel,
        from: m.from,
        conversation: `conv_${m.from}`,
        line: `line_for_${m.channel}`,
        text: m.text,
        senderKind: m.senderKind ?? "human",
        at,
      });
      const ts = String(m.timestamp ?? Math.floor(at / 1000));
      const headers = new Headers({ "content-type": "application/json", "fake-id": m.id, "fake-timestamp": ts, "fake-signature": await hmacHex(m.secret ?? secret, `${m.id}.${ts}.${body}`) });
      return { headers, body };
    },
    textsTo(address) {
      return sent.filter((s) => s.to === address).map((s) => s.text);
    },
  };
  return fake;
}

// ---- the adapter checks ---------------------------------------------------------------

/** An adapter under test, with a way to make deliveries the real provider would send. */
export interface MessagingProviderUnderTest {
  provider: MessagingProvider;
  /** A delivery of one text message, signed with the configured secret, or with `secret` when given, at `timestamp` (seconds) when given. */
  delivery(m: { id: string; channel: MessagingChannel; from: string; text: string; at: number; secret?: string; timestamp?: number }): Promise<{ headers: Headers; body: string }>;
  /** A channel the adapter is configured for, and a raw sender address on it with its normalized form. */
  sample: { channel: MessagingChannel; from: string; normalized: string };
}

export interface MessagingCheckResult {
  name: string;
  ok: boolean;
  detail?: string;
}

/**
 * What every adapter must do with inbound deliveries: read a signed one,
 * keep its id across a retry so the service dedupes it, and refuse an
 * unsigned, forged, altered or stale one (null), so a stranger can never
 * post a message as someone's handle.
 */
export async function checkMessagingProvider(t: MessagingProviderUnderTest, now = Date.now()): Promise<MessagingCheckResult[]> {
  const out: MessagingCheckResult[] = [];
  const check = async (name: string, fn: () => Promise<string | undefined>) => {
    try {
      const problem = await fn();
      out.push(problem ? { name, ok: false, detail: problem } : { name, ok: true });
    } catch (err) {
      out.push({ name, ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  };
  const { channel, from, normalized } = t.sample;
  const base = { id: "dlv_conformance_1", channel, from, text: "hello", at: now };

  await check("names its channels", async () => (t.provider.channels().includes(channel) ? undefined : `channels() lacks ${channel}`));
  await check("reads a signed delivery", async () => {
    const d = await t.provider.receive({ ...(await t.delivery(base)), now });
    if (!d || d.length !== 1) return `expected one message, got ${d === null ? "a refusal" : d.length}`;
    const m = d[0]!;
    if (m.text !== "hello" || m.channel !== channel || m.from !== normalized) return "the message was not read as sent (text, channel, normalized sender)";
    if (m.senderKind !== "human") return "a person's message was not classified human";
    return undefined;
  });
  await check("keeps the delivery id across a retry", async () => {
    const d = await t.delivery(base);
    const a = await t.provider.receive({ ...d, now });
    const b = await t.provider.receive({ ...d, now: now + 30_000 });
    return a?.[0]?.deliveryId && a[0].deliveryId === b?.[0]?.deliveryId ? undefined : "the same delivery read twice has two ids";
  });
  await check("refuses an unsigned delivery", async () => {
    const d = await t.delivery(base);
    return (await t.provider.receive({ headers: new Headers({ "content-type": "application/json" }), body: d.body, now })) === null ? undefined : "an unsigned delivery was read";
  });
  await check("refuses a forged signature", async () => {
    const d = await t.delivery({ ...base, secret: "whsec_" + btoa("not-the-secret-not-the-secret!!!") });
    return (await t.provider.receive({ ...d, now })) === null ? undefined : "a delivery signed with another secret was read";
  });
  await check("refuses an altered body", async () => {
    const d = await t.delivery(base);
    return (await t.provider.receive({ headers: d.headers, body: d.body.replace("hello", "hellp"), now })) === null ? undefined : "an altered delivery was read";
  });
  await check("refuses a stale delivery", async () => {
    const d = await t.delivery({ ...base, timestamp: Math.floor(now / 1000) - 10 * 60 });
    return (await t.provider.receive({ ...d, now })) === null ? undefined : "a ten-minute-old delivery was read";
  });
  return out;
}
