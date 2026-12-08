/**
 * Standard Webhooks verification (standardwebhooks.com), as Parallel signs
 * task webhooks: HMAC SHA-256 over `<webhook-id>.<webhook-timestamp>.<body>`,
 * keyed with the base64 secret after its `whsec_` prefix, sent as one or more
 * space-separated `v1,<base64>` signatures. Five minutes of clock skew either way.
 */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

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

export async function signStandardWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", b64decode(secret.replace(/^whsec_/, "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return `v1,${b64encode(new Uint8Array(mac))}`;
}

export async function verifyStandardWebhook(secret: string, headers: { id: string | null; timestamp: string | null; signature: string | null }, body: string, nowSeconds: number): Promise<boolean> {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp) || id.length > 200) return false;
  const ts = Number(timestamp);
  if (Math.abs(nowSeconds - ts) > WEBHOOK_TOLERANCE_SECONDS) return false;
  let expected: string;
  try {
    expected = (await signStandardWebhook(secret, id, ts, body)).slice(3);
  } catch {
    return false;
  }
  return signature
    .split(" ")
    .filter((s) => s.startsWith("v1,"))
    .some((s) => constantTimeEqual(s.slice(3), expected));
}
