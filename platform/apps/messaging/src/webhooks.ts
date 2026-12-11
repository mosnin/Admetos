/**
 * Webhook signature checks shared by the provider adapters. Every comparison
 * runs in time that depends only on the length of what is compared, and
 * every scheme refuses a delivery signed more than five minutes from now.
 */
export const TOLERANCE_SECONDS = 5 * 60;

const utf8 = (s: string) => new TextEncoder().encode(s);

export function b64decode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64encode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function hmacSha256(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** Whether a timestamp in seconds is within the window around now. */
export function fresh(timestamp: string | null, nowSeconds: number): boolean {
  if (!timestamp || !/^\d{1,13}$/.test(timestamp)) return false;
  let ts = Number(timestamp);
  // A few providers send milliseconds.
  if (ts > 1e11) ts = Math.floor(ts / 1000);
  return Math.abs(nowSeconds - ts) <= TOLERANCE_SECONDS;
}

/** The Standard Webhooks signature of a body, `v1,<base64>`. */
export async function standardWebhookSignature(secret: string, id: string, timestamp: string, body: string): Promise<string> {
  const raw = secret.startsWith("whsec_") ? secret.slice(6) : secret;
  return `v1,${b64encode(await hmacSha256(b64decode(raw), utf8(`${id}.${timestamp}.${body}`)))}`;
}

/** Verify a Standard Webhooks delivery (Photon, Bird). A rotating secret sends two signatures; either may match. */
export async function verifyStandardWebhook(secret: string, headers: Headers, body: string, nowSeconds: number): Promise<{ id: string } | null> {
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  const sigs = headers.get("webhook-signature");
  if (!id || !ts || !sigs || !/^\d{1,12}$/.test(ts)) return null;
  if (!fresh(ts, nowSeconds)) return null;
  let expected: string;
  try {
    expected = await standardWebhookSignature(secret, id, ts, body);
  } catch {
    return null;
  }
  let ok = false;
  for (const s of sigs.split(" ")) if (s.startsWith("v1,") && constantTimeEqual(s, expected)) ok = true;
  return ok ? { id } : null;
}

/** Slack's request signature: `v0=` and the hex HMAC-SHA256 of `v0:<timestamp>:<body>` with the app's signing secret. */
export async function slackSignature(signingSecret: string, timestamp: string, body: string): Promise<string> {
  return `v0=${hex(await hmacSha256(utf8(signingSecret), utf8(`v0:${timestamp}:${body}`)))}`;
}

export async function verifySlackRequest(signingSecret: string, headers: Headers, body: string, nowSeconds: number): Promise<boolean> {
  const ts = headers.get("x-slack-request-timestamp");
  const sig = headers.get("x-slack-signature");
  if (!sig || !fresh(ts, nowSeconds) || !/^\d{1,12}$/.test(ts!)) return false;
  return constantTimeEqual(sig, await slackSignature(signingSecret, ts!, body));
}

/**
 * Bird's webhook-subscription signature (`messagebird-signature`): base64 of
 * the HMAC-SHA256, keyed with the subscription's signing key, of the request
 * timestamp, a newline, the full URL the webhook was posted to, a newline,
 * and the raw SHA-256 of the body.
 */
export async function birdSignature(signingKey: string, timestamp: string, url: string, body: string): Promise<string> {
  const bodyHash = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(body)));
  const head = utf8(`${timestamp}\n${url}\n`);
  const data = new Uint8Array(new ArrayBuffer(head.length + bodyHash.length));
  data.set(head);
  data.set(bodyHash, head.length);
  return b64encode(await hmacSha256(utf8(signingKey), data));
}

export async function verifyBirdSignature(signingKey: string, url: string, headers: Headers, body: string, nowSeconds: number): Promise<boolean> {
  const ts = headers.get("messagebird-request-timestamp");
  const sig = headers.get("messagebird-signature");
  if (!sig || !fresh(ts, nowSeconds)) return false;
  return constantTimeEqual(sig.trim(), await birdSignature(signingKey, ts!, url, body));
}
