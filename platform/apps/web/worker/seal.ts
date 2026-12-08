// Sealed cookies: AES-256-GCM with a Worker secret, the cookie's name as additional data (a value sealed for
// one cookie never opens as another), and an expiry inside the ciphertext. Cookies carry no token: the
// session cookie seals only the vault's name, the flow cookie the PKCE verifier, state and nonce.
const enc = new TextEncoder();
const dec = new TextDecoder();

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256url(text: string): Promise<string> {
  return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text))));
}

/** The 32-byte key from the SESSION_KEY secret (base64). Anything shorter is refused, never padded. */
export async function sealKey(secret: string): Promise<CryptoKey> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = unb64url(secret.trim());
  } catch {
    throw new Error("SESSION_KEY is not base64");
  }
  if (raw.length !== 32) throw new Error("SESSION_KEY must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, name: string, value: unknown, ttlSeconds: number, now = Date.now()): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = enc.encode(JSON.stringify({ v: value, exp: now + ttlSeconds * 1000 }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(name) }, key, body));
  return `${b64url(iv)}.${b64url(ct)}`;
}

export async function open<T>(key: CryptoKey, name: string, sealed: string | undefined, now = Date.now()): Promise<T | null> {
  if (!sealed) return null;
  const [iv, ct] = sealed.split(".");
  if (!iv || !ct) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(iv), additionalData: enc.encode(name) }, key, unb64url(ct));
    const { v, exp } = JSON.parse(dec.decode(plain)) as { v: T; exp: number };
    return exp > now ? v : null;
  } catch {
    return null;
  }
}

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** `__Host-` cookies: Secure, Path=/, no Domain, so no subdomain can set or read them. */
export function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;
}
