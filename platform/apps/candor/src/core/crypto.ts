// Adapted from Atrium (Apache-2.0), mosnin/agentic-dataroom@aec71af — modified for Candor
/**
 * Crypto helpers on WebCrypto only (Workers, Node 22): SHA-256, HMAC-SHA256,
 * AES-256-GCM and ECDSA P-256. No custom primitives.
 *
 * Changes from Atrium:
 * - Ids come from `src/ids.ts` (the platform's 22-character form), so
 *   `newId` is not here.
 * - PBKDF2 password hashing is dropped: Candor has no password gate.
 * - Every hash of something identifying is keyed (`keyedHash`), with a
 *   purpose label so an address hash can never be replayed as a network
 *   hash or a pseudonym. Atrium hashed addresses with plain SHA-256, which
 *   anyone holding a list of addresses can reverse.
 * - The envelope binds the wrapped data key to its row as well as the
 *   sealed value (additional data on both layers), and adds `rewrapDek` so a
 *   data key moves to a new key-encryption key without its plaintext
 *   leaving this module's callers.
 * - Signed tokens carry a purpose (`typ`) checked on verify.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

export function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  return crypto.getRandomValues(new Uint8Array(new ArrayBuffer(n)));
}

export function toHex(b: ArrayBuffer | Uint8Array): string {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  return Array.from(u, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function b64url(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  if (/[^A-Za-z0-9_-]/.test(s)) throw new Error("bad base64url");
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? enc.encode(data) : new Uint8Array(data);
  return toHex(await crypto.subtle.digest("SHA-256", bytes));
}

/** Constant-time comparison; unequal lengths compare unequal without an early exit. */
export function timingSafeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length);
  for (let i = 0; i < n; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

/* ---------------- keyed hashes ---------------- */

/** What a keyed hash is of. The label is part of the MAC input, so hashes of one purpose never match another's. */
export type HashPurpose = "email" | "ip" | "pseudonym" | "otp" | "session" | "input";

const MIN_HMAC_KEY_BYTES = 32;

/** An HMAC-SHA256 key from its base64url form; at least 32 bytes. */
export async function hmacKey(b64: string): Promise<CryptoKey> {
  const raw = fromB64url(b64);
  if (raw.length < MIN_HMAC_KEY_BYTES) throw new Error(`an HMAC key must be at least ${MIN_HMAC_KEY_BYTES} bytes`);
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function hmacHex(key: CryptoKey, message: string): Promise<string> {
  return toHex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

/** `HMAC(key, "candor/<purpose>/v1\n" + value)` in hex. The only hash Candor keeps of an address, a network address or a code. */
export function keyedHash(key: CryptoKey, purpose: HashPurpose, value: string): Promise<string> {
  return hmacHex(key, `candor/${purpose}/v1\n${value}`);
}

/* ---------------- signed tokens ---------------- */

/** Compact signed token `base64url(json).hexsig`, with a purpose and an expiry. For short-lived tickets, never sessions. */
export async function signToken(key: CryptoKey, typ: string, payload: Record<string, unknown>, ttlSeconds: number, now = Date.now()): Promise<string> {
  const body = b64url(enc.encode(JSON.stringify({ ...payload, typ, exp: Math.floor(now / 1000) + ttlSeconds })));
  return `${body}.${await hmacHex(key, body)}`;
}

export async function verifyToken<T extends Record<string, unknown>>(key: CryptoKey, typ: string, token: string, now = Date.now()): Promise<T | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts as [string, string];
  if (!body || !sig || !timingSafeEqual(await hmacHex(key, body), sig)) return null;
  try {
    const payload = JSON.parse(dec.decode(fromB64url(body))) as T & { exp?: unknown; typ?: unknown };
    if (payload.typ !== typ) return null;
    if (typeof payload.exp !== "number" || payload.exp < Math.floor(now / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

/* ---------------- envelope encryption (AES-256-GCM) ---------------- */

/** A key-encryption key: its id (stored beside each wrapped key) and the key. */
export interface Kek {
  id: string;
  key: CryptoKey;
}

/** A KEK from its base64url form; exactly 32 bytes. */
export async function importKek(id: string, b64: string): Promise<Kek> {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(id)) throw new Error("a KEK id is 1 to 32 characters of [A-Za-z0-9_-]");
  const raw = fromB64url(b64);
  if (raw.length !== 32) throw new Error("a KEK must be 32 bytes");
  return { id, key: await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]) };
}

export interface WrappedKey {
  /** `base64url(iv ‖ ciphertext)` of the data key under the KEK. */
  wrapped: string;
  kekId: string;
}

export function generateDek(): Uint8Array<ArrayBuffer> {
  return randomBytes(32);
}

async function gcmSeal(key: CryptoKey, plaintext: Uint8Array, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  const iv = randomBytes(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, new Uint8Array(plaintext)));
  const out = new Uint8Array(new ArrayBuffer(12 + ct.length));
  out.set(iv);
  out.set(ct, 12);
  return out;
}

async function gcmOpen(key: CryptoKey, blob: Uint8Array, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  if (blob.length < 12 + 16) throw new Error("sealed value too short");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(blob.slice(0, 12)), additionalData: enc.encode(aad) }, key, new Uint8Array(blob.slice(12)));
  return new Uint8Array(pt);
}

/** Wrap a data key under a KEK. `aad` is the owning row's id, so a wrapped key cannot be moved to another row. */
export async function wrapDek(dek: Uint8Array, kek: Kek, aad: string): Promise<WrappedKey> {
  if (dek.length !== 32) throw new Error("a data key must be 32 bytes");
  return { wrapped: b64url(await gcmSeal(kek.key, dek, `dek/${aad}`)), kekId: kek.id };
}

export async function unwrapDek(w: WrappedKey, kek: Kek, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  if (w.kekId !== kek.id) throw new Error(`wrapped under ${w.kekId}, not ${kek.id}`);
  return gcmOpen(kek.key, fromB64url(w.wrapped), `dek/${aad}`);
}

/** Move a wrapped data key from one KEK to another. The sealed values it protects are untouched. */
export async function rewrapDek(w: WrappedKey, from: Kek, to: Kek, aad: string): Promise<WrappedKey> {
  const dek = await unwrapDek(w, from, aad);
  try {
    return await wrapDek(dek, to, aad);
  } finally {
    dek.fill(0);
  }
}

/** Seal text under a data key: `v1.` + base64url(iv ‖ ciphertext+tag). `aad` binds it to its row id. */
export async function sealText(dek: Uint8Array, plaintext: string, aad: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new Uint8Array(dek), "AES-GCM", false, ["encrypt"]);
  return `v1.${b64url(await gcmSeal(key, enc.encode(plaintext), `val/${aad}`))}`;
}

export async function openText(dek: Uint8Array, sealed: string, aad: string): Promise<string> {
  if (!sealed.startsWith("v1.")) throw new Error("unknown seal");
  const key = await crypto.subtle.importKey("raw", new Uint8Array(dek), "AES-GCM", false, ["decrypt"]);
  return dec.decode(await gcmOpen(key, fromB64url(sealed.slice(3)), `val/${aad}`));
}

/* ---------------- ES256 (anchors) ---------------- */

const ES256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const ES256_SIGN = { name: "ECDSA", hash: "SHA-256" } as const;

/** A P-256 key pair for signing anchors. Tests use this; production imports the private JWK from Doppler. */
export async function generateSigningKey(): Promise<{ privateJwk: JsonWebKey; publicJwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey(ES256, true, ["sign", "verify"])) as CryptoKeyPair;
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  const publicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { privateJwk, publicJwk };
}

export function importSigningKey(jwk: JsonWebKey): Promise<CryptoKey> {
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d) throw new Error("the anchor key must be a private P-256 JWK");
  return crypto.subtle.importKey("jwk", jwk, ES256, false, ["sign"]);
}

export function importVerifyKey(jwk: JsonWebKey): Promise<CryptoKey> {
  if (jwk.kty !== "EC" || jwk.crv !== "P-256") throw new Error("the anchor verify key must be a public P-256 JWK");
  const { d: _d, ...pub } = jwk;
  return crypto.subtle.importKey("jwk", { ...pub, key_ops: ["verify"] }, ES256, false, ["verify"]);
}

export async function es256Sign(key: CryptoKey, message: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.sign(ES256_SIGN, key, enc.encode(message))));
}

export async function es256Verify(key: CryptoKey, message: string, sig: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify(ES256_SIGN, key, fromB64url(sig), enc.encode(message));
  } catch {
    return false;
  }
}
