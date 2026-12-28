import { privateJson } from "./private-json.js";
import { deadline, serviceBase } from "./request-base.js";

/**
 * Guard for URLs Admetos fetches on someone else's say-so: the bus's webhook
 * endpoints and the manifests an operator fetches in Accounts. Two parts:
 *   checkWebhookEndpoint   static: https, no credentials, public name or public IP literal.
 *                          Runs at subscription time and again at every delivery.
 *   checkResolvedEndpoint  dynamic: resolves the hostname (A and AAAA) at every delivery
 *                          and refuses if any address is non-public, so a name that
 *                          later rebinds to a private address is caught.
 * A gap remains between our lookup and fetch's own; Workers' fetch does not
 * reach private networks, which is the second line.
 */
export function checkWebhookEndpoint(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  if (typeof raw !== "string" || raw.length > 2048) return { ok: false, reason: "invalid endpoint length" };
  if (/[\s\x00-\x1f\x7f\\#]/.test(raw) || !/^https:\/\/[^/?]/i.test(raw)) {
    return { ok: false, reason: "endpoint must be https without whitespace, backslashes or fragments" };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "endpoint is not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "endpoint must be https" };
  if (url.username || url.password || /^https:\/\/[^/?]*@/i.test(raw)) return { ok: false, reason: "endpoint must not carry credentials" };

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.startsWith("[") && (!host.includes(".") || host.length > 253 || host.split(".").some((part) => !part || part.length > 63))) return { ok: false, reason: "endpoint host must be a public name" };
  if (host === "localhost" || /\.(localhost|local|internal|home\.arpa)$/.test(host)) {
    return { ok: false, reason: "endpoint host is private" };
  }
  if (host.startsWith("[")) {
    if (isPrivateAddress(host.slice(1, -1))) return { ok: false, reason: "endpoint host is private" };
  } else if (/^[0-9.]+$/.test(host) || /^0x/i.test(host)) {
    if (isPrivateAddress(host)) return { ok: false, reason: "endpoint host is private" };
  }
  return { ok: true, url };
}

/** Resolver port: every A and AAAA address of a hostname. Throws when the lookup itself fails. */
export type Resolver = (hostname: string) => Promise<string[]>;

export type ResolvedCheck = { ok: true } | { ok: false; reason: string; retry: boolean };

function dnsFailure(host: string, cause: unknown): string {
  const status = cause instanceof Error && /^DoH (?:HTTP [1-5]\d\d|status \d{1,2})$/.test(cause.message)
    ? ": " + cause.message : "";
  return "dns lookup failed for " + host + status;
}

/** Resolve the endpoint's hostname and refuse unless every address is public. IP literals were already checked. */
export async function checkResolvedEndpoint(url: URL, resolve: Resolver): Promise<ResolvedCheck> {
  const fixed = checkWebhookEndpoint(url.href);
  if (!fixed.ok) return { ok: false, retry: false, reason: fixed.reason };
  const result = await publicAddress(fixed.url, resolve);
  return result.ok ? { ok: true } : result;
}

/** A refusal by `guardedFetch`: the URL, an address it resolves to, or a redirect it answered with. */
export class EndpointRefused extends Error {}

/**
 * The transport `guardedFetch` connects through: fetch `url`, connecting to
 * `address` (the one just checked) rather than resolving the name again.
 * Where the runtime can pin (Node, with a custom lookup), it must; Workers'
 * fetch cannot, and `workersConnect` says so (ADR 0028).
 */
export type PinnedFetch = (url: URL, init: RequestInit, address: string) => Promise<Response>;

/**
 * Workers' fetch, which resolves the name itself and offers no way to pin a
 * connection to an address over TLS (`cf.resolveOverride` takes only names
 * in the same zone). The window between `guardedFetch`'s lookup and this one
 * reaches only what Workers' egress reaches, which is never a private,
 * loopback, link-local or metadata address of Admetos's own network.
 */
export function workersConnect(fetcher: typeof fetch): PinnedFetch {
  return (url, init) => fetcher(url.toString(), init);
}

/**
 * Fetch a URL someone else named, every time as if for the first time: the
 * static check, then every address the name resolves to now (refusing if any
 * is not public), then a connection to the address checked, with redirects
 * never followed (a 3xx is refused, since following it would skip the check
 * and carry credentials elsewhere). Throws `EndpointRefused` on any refusal.
 */
export function guardedFetch(resolve: Resolver, connect: PinnedFetch): (url: string, init?: RequestInit) => Promise<Response> {
  return async (raw, init = {}) => {
    init.signal?.throwIfAborted();
    const fixed = checkWebhookEndpoint(raw);
    if (!fixed.ok) throw new EndpointRefused(fixed.reason);
    const result = await publicAddress(fixed.url, resolve, init.signal ?? undefined);
    if (!result.ok) throw new EndpointRefused(result.reason);
    init.signal?.throwIfAborted();
    const res = await connect(fixed.url, {
      ...init, redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
    } as RequestInit, result.address);
    if (init.signal?.aborted || res.redirected || res.type === "opaqueredirect" ||
        (res.url && res.url !== fixed.url.href)) {
      void res.body?.cancel().catch(() => {});
      throw new EndpointRefused("unexpected endpoint response");
    }
    if (res.status >= 300 && res.status < 400) {
      void res.body?.cancel().catch(() => undefined);
      throw new EndpointRefused(`redirected (${res.status}); not followed`);
    }
    return res;
  };
}

/** The address to connect to: the literal itself, or the first of the name's addresses once all are public. */
async function publicAddress(url: URL, resolve: Resolver, signal?: AbortSignal): Promise<
  { ok: true; address: string } | Extract<ResolvedCheck, { ok: false }>
> {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) return { ok: true, address: host.slice(1, -1) };
  if (parseIPv4(host)) return { ok: true, address: host };
  let addresses: string[];
  try {
    addresses = await deadline(5_000, signal, () => resolve(host));
  } catch (error) {
    return { ok: false, reason: dnsFailure(host, error), retry: true };
  }
  if (!Array.isArray(addresses) || !addresses.length || addresses.length > 512) {
    return { ok: false, reason: `endpoint host ${host} does not resolve`, retry: true };
  }
  // Check every entry, including empty values and holes. Only return the
  // exact primitive we checked. Never include an arbitrary DNS payload in logs.
  let first: string | undefined;
  for (const address of addresses) {
    if (isPrivateAddress(address)) {
      const literal = typeof address === "string" && address.length <= 64 && (parseIPv4(address) || parseIPv6(address));
      const detail = literal ? " " + address : "";
      return { ok: false, reason: `endpoint host ${host} resolves to non-public address${detail}`, retry: false };
    }
    first ??= address;
  }
  if (!first) return { ok: false, reason: dnsFailure(host, undefined), retry: true };
  return { ok: true, address: first };
}

/** DNS-over-HTTPS (JSON API) resolver for Workers, which have no DNS API. */
export function dohResolver(fetcher: typeof fetch, endpoint = "https://cloudflare-dns.com/dns-query"): Resolver {
  const base = serviceBase(endpoint);
  const query = async (name: string, type: "A" | "AAAA"): Promise<string[]> => {
    const { status, data } = await privateJson(fetcher, `${base}?name=${encodeURIComponent(name)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
    }, 64 * 1024, 5_000);
    if (status !== 200) throw new Error(`DoH HTTP ${status}`);
    if (typeof data.Status !== "number" || !Number.isSafeInteger(data.Status) ||
        data.Status < 0 || data.Status > 99 || (data.TC !== undefined && data.TC !== false)) throw new Error("Incomplete DNS result");
    if (data.Status === 3) return [];
    if (data.Status !== 0) throw new Error("DoH status " + data.Status);
    const want = type === "A" ? 1 : 28;
    const answers = data.Answer ?? [];
    if (!Array.isArray(answers) || answers.length > 256) throw new Error("Invalid DNS result");
    const result: string[] = [];
    for (const record of answers) {
      if (!record || typeof record.type !== "number" || typeof record.data !== "string") throw new Error("Invalid DNS record");
      if (record.type === want) {
        if (record.data.length > 64 || !(want === 1 ? parseIPv4(record.data) : parseIPv6(record.data))) {
          throw new Error("Invalid DNS address");
        }
        result.push(record.data);
      }
    }
    return result;
  };
  return async (host) => {
    const [a, aaaa] = await Promise.all([query(host, "A"), query(host, "AAAA")]);
    return [...a, ...aaaa];
  };
}

/** True for anything but a public unicast address, and for anything unparseable. */
export function isPrivateAddress(addr: string): boolean {
  if (typeof addr !== "string" || addr.length > 64) return true;
  if (addr.includes(":")) {
    const v6 = parseIPv6(addr);
    return !v6 || isPrivateIPv6(v6);
  }
  const v4 = parseIPv4(addr);
  return !v4 || isPrivateIPv4(v4);
}

function parseIPv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const out = parts.map((p) => (/^(0|[1-9]\d{0,2})$/.test(p) ? Number(p) : NaN));
  return out.every((n) => n >= 0 && n <= 255) ? out : null;
}

function isPrivateIPv4([a = 0, b = 0, c = 0]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol assignments, TEST-NET-1
    (a === 192 && b === 88 && c === 99) || // deprecated 6to4 relay prefix
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Eight 16-bit groups, or null. Accepts `::` compression and a trailing dotted quad. */
function parseIPv6(addr: string): number[] | null {
  let a = addr.toLowerCase();
  if (a.includes("%")) return null; // zone ids are link-local by definition
  const quad = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (quad) {
    const v4 = parseIPv4(quad[2]!);
    if (!v4) return null;
    a = `${quad[1]}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = a.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function isPrivateIPv6(g: number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const v4 = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0) {
    if (g5 === 0xffff || g5 === 0) return g5 === 0 && g6 === 0 ? true : isPrivateIPv4(v4(g6, g7)); // ::, ::1, mapped, compatible
    return true;
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7 (includes fd00:ec2::254 metadata)
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // link-local, site-local
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  if (g0 === 0x64 && g1 === 0xff9b) return true; // NAT64
  if (g0 === 0x100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard
  if ((g0 & 0xe000) !== 0x2000) return true; // require global unicast space
  if (g0 === 0x2001 && (g1 < 0x200 || g1 === 0xdb8)) return true; // IETF special uses and documentation
  if (g0 === 0x3fff && g1 < 0x1000) return true; // RFC 9637 documentation
  if (g0 === 0x2002) return isPrivateIPv4(v4(g1, g2)); // 6to4 carries an IPv4
  return false;
}
