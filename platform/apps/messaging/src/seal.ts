/**
 * Credentials at rest: AES-256-GCM via WebCrypto, keyed by the
 * MESSAGING_SEAL_KEY Worker secret (base64, 32 bytes), the same form the
 * events service uses for webhook secrets. Stored as `v1:` + base64(iv[12] ||
 * ciphertext+tag). The additional data binds a ciphertext to its row, so it
 * cannot be moved to another.
 */
const PREFIX = "v1:";

/** Throws when the key is missing or malformed: callers fail closed. */
export async function importSealKey(base64: string | undefined): Promise<CryptoKey> {
  if (!base64) throw new Error("MESSAGING_SEAL_KEY is not configured");
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = Uint8Array.from(atob(base64.trim()), (c) => c.charCodeAt(0));
  } catch {
    throw new Error("MESSAGING_SEAL_KEY is not base64");
  }
  if (raw.length !== 32) throw new Error("MESSAGING_SEAL_KEY must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const utf8 = (s: string) => new TextEncoder().encode(s);

export async function seal(key: CryptoKey, plaintext: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(aad) }, key, utf8(plaintext)));
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  let s = "";
  for (const b of out) s += String.fromCharCode(b);
  return PREFIX + btoa(s);
}

/** Throws on anything that is not a sealed value for this row: there is no plaintext form. */
export async function open(key: CryptoKey, stored: string, aad: string): Promise<string> {
  if (!stored.startsWith(PREFIX)) throw new Error("not a sealed value");
  const raw = Uint8Array.from(atob(stored.slice(PREFIX.length)), (c) => c.charCodeAt(0));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: utf8(aad) }, key, raw.slice(12));
  return new TextDecoder().decode(pt);
}
