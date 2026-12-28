import { freshSignature, seconds } from "./webhook-signature.js";

/**
 * The v1 bus signs the original UTF-8 text. Sign and verify with WebCrypto
 * in the host runtime. No key material, body or signature belongs in errors.
 */
const enc = new TextEncoder();
// TextEncoder otherwise silently substitutes U+FFFD for an unpaired surrogate.
const illFormed = /[\uD800-\uDFFF]/u;

async function signingInputs(secret: string, raw: string, t: number, use: "sign" | "verify") {
  if (typeof secret !== "string" || !secret.trim() || illFormed.test(secret) ||
      typeof raw !== "string" || illFormed.test(raw)) throw new TypeError("invalid webhook text");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [use]);
  return { key, bytes: enc.encode(`${t}.${raw}`) };
}

/** Emit one canonical `t=<seconds>,v1=<hex>` field for this delivery attempt. */
export async function signWebhook(secret: string, rawBody: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const t = seconds(nowSeconds);
  const { key, bytes } = await signingInputs(secret, rawBody, t, "sign");
  const tag = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
  const hex = [...tag].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `t=${t},v1=${hex}`;
}

/**
 * Verify exactly one v1 signature over the original text within five minutes
 * of the trusted clock. A receiver can shorten the window down to zero.
 * Use a bounded, strict UTF-8 reader and persist event ids for deduplication.
 */
export async function verifyWebhook(
  secret: string,
  rawBody: string,
  header: string | null | undefined,
  opts: { toleranceSeconds?: number; nowSeconds?: number } = {},
): Promise<void> {
  const { t, hex } = freshSignature(header, opts);
  const { key, bytes } = await signingInputs(secret, rawBody, t, "verify");
  const tag = new Uint8Array(32);
  for (let i = 0; i < tag.length; i++) tag[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  if (!await crypto.subtle.verify("HMAC", key, tag, bytes)) throw new Error("bad signature");
}
