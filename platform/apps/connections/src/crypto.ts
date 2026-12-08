/**
 * The small crypto the direct connectors need (ADR 0045, 0046), on WebCrypto
 * only: sealing credentials at rest, PKCE, link state, webhook signatures,
 * and RS256 for the GitHub App's own JWT.
 */

const enc = new TextEncoder();

export function utf8(s: string): Uint8Array<ArrayBuffer> {
  return enc.encode(s);
}

export function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(text: string | Uint8Array<ArrayBuffer>): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", typeof text === "string" ? utf8(text) : text)));
}

/** The PKCE S256 challenge for a verifier (RFC 7636). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(verifier))));
}

/** Constant-time string equality: the length is not secret, the content is. */
export function timingSafeEqual(a: string, b: string): boolean {
  const x = utf8(a);
  const y = utf8(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i]! ^ y[i]!;
  return d === 0;
}

export async function hmacHex(hash: "SHA-1" | "SHA-256", secret: string, body: Uint8Array<ArrayBuffer>): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, body)));
}

// ---- sealing ---------------------------------------------------------------------------

export interface Sealer {
  seal(plaintext: string, aad: string): Promise<string>;
  open(stored: string, aad: string): Promise<string>;
}

const PREFIX = "v1:";

/**
 * AES-256-GCM under `CONNECTIONS_SEAL_KEY` (base64, 32 bytes). Stored as
 * `v1:` + base64(iv || ciphertext+tag); the additional data is the
 * connection id, so a sealed credential cannot be moved to another row.
 * Throws on a missing or malformed key: callers fail closed.
 */
export async function aesSealer(base64Key: string): Promise<Sealer> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = Uint8Array.from(atob(base64Key.trim()), (c) => c.charCodeAt(0));
  } catch {
    throw new Error("CONNECTIONS_SEAL_KEY is not base64");
  }
  if (raw.length !== 32) throw new Error("CONNECTIONS_SEAL_KEY must be 32 bytes");
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return {
    async seal(plaintext, aad) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: utf8(aad) }, key, utf8(plaintext)));
      const out = new Uint8Array(iv.length + ct.length);
      out.set(iv);
      out.set(ct, iv.length);
      let s = "";
      for (const b of out) s += String.fromCharCode(b);
      return PREFIX + btoa(s);
    },
    async open(stored, aad) {
      if (!stored.startsWith(PREFIX)) throw new Error("not a sealed value");
      const bytes = Uint8Array.from(atob(stored.slice(PREFIX.length)), (c) => c.charCodeAt(0));
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: utf8(aad) }, key, bytes.slice(12));
      return new TextDecoder().decode(pt);
    },
  };
}

// ---- RS256 (the GitHub App's JWT) -------------------------------------------------------

function der(tag: number, body: Uint8Array): Uint8Array {
  const n = body.length;
  const len = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : n < 0x10000 ? [0x82, n >> 8, n & 0xff] : [0x83, n >> 16, (n >> 8) & 0xff, n & 0xff];
  const out = new Uint8Array(1 + len.length + n);
  out[0] = tag;
  out.set(len, 1);
  out.set(body, 1 + len.length);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
}

/**
 * A PEM private key as PKCS#8 DER. GitHub hands out PKCS#1 (`BEGIN RSA
 * PRIVATE KEY`); WebCrypto imports only PKCS#8, so a PKCS#1 key is wrapped
 * in a PrivateKeyInfo with the rsaEncryption algorithm identifier.
 */
export function pkcs8FromPem(pem: string): Uint8Array<ArrayBuffer> {
  const m = /-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (RSA )?PRIVATE KEY-----/.exec(pem.replace(/\\n/g, "\n"));
  if (!m) throw new Error("the GitHub App key is not a PEM private key");
  const body = Uint8Array.from(atob(m[2]!.replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  if (!m[1]) return body;
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  // SEQUENCE { OID 1.2.840.113549.1.1.1, NULL }
  const algorithm = Uint8Array.of(0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00);
  const wrapped = der(0x30, concat(version, algorithm, der(0x04, body)));
  return Uint8Array.from(wrapped);
}

export async function rs256Signer(pem: string): Promise<(claims: Record<string, unknown>) => Promise<string>> {
  const key = await crypto.subtle.importKey("pkcs8", pkcs8FromPem(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  return async (claims) => {
    const input = `${base64url(utf8(JSON.stringify({ alg: "RS256", typ: "JWT" })))}.${base64url(utf8(JSON.stringify(claims)))}`;
    const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, utf8(input)));
    return `${input}.${base64url(sig)}`;
  };
}
