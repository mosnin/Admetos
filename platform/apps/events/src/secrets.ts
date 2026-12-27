import { WEBHOOK_SECRET_PREFIX } from "@admetos/contracts";
import { randomHex } from "./consumer-store.js";

/**
 * Webhook signing secrets at rest: AES-256-GCM via WebCrypto, keyed by the
 * WEBHOOK_SECRET_KEY Worker secret (base64, 32 bytes).
 *
 * Stored form: `v1:` + base64(iv[12] || ciphertext+tag). The additional data
 * binds a ciphertext to its subscription row, so it cannot be moved to another.
 * A value without the `v1:` prefix is a legacy plaintext secret and is used as is.
 */
export const SECRET_PREFIX = "v1:";

/** Throws when the key is missing or malformed: callers fail closed. */
export async function importSecretKey(base64: string | undefined): Promise<CryptoKey> {
  if (!base64) throw new Error("WEBHOOK_SECRET_KEY is not configured");
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = Uint8Array.from(atob(base64.trim()), (c) => c.charCodeAt(0));
  } catch {
    throw new Error("WEBHOOK_SECRET_KEY is not base64");
  }
  if (raw.length !== 32) throw new Error("WEBHOOK_SECRET_KEY must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function issueSecret(key: CryptoKey, org: string) {
  const id = `sub_${randomHex(16)}`;
  const secret = WEBHOOK_SECRET_PREFIX + randomHex(32);
  const sealed = await sealSecret(key, secret, secretAad(id, org));
  return { id, secret, sealed };
}

export function secretAad(subscriptionId: string, orgid: string): string {
  return `${orgid}/${subscriptionId}`;
}

export async function sealSecret(key: CryptoKey, plaintext: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(aad) }, key, utf8(plaintext)),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return SECRET_PREFIX + btoa(String.fromCharCode(...out));
}

export async function openSecret(key: CryptoKey, stored: string, aad: string): Promise<string> {
  if (!stored.startsWith(SECRET_PREFIX)) return stored; // legacy plaintext row
  const raw = Uint8Array.from(atob(stored.slice(SECRET_PREFIX.length)), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: raw.slice(0, 12), additionalData: utf8(aad) },
    key,
    raw.slice(12),
  );
  return new TextDecoder().decode(pt);
}

function utf8(s: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(s);
}
