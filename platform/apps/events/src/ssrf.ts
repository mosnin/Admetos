/**
 * Webhook endpoint guard. Refuses anything but https to a public hostname or
 * public IP literal. Hostnames that resolve to private addresses (DNS
 * rebinding) cannot be caught here; Workers' fetch does not reach private
 * networks, which is the second line.
 */
export function checkWebhookEndpoint(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "endpoint is not a URL" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "endpoint must be https" };
  if (url.username || url.password) return { ok: false, reason: "endpoint must not carry credentials" };
  if (raw.length > 2048) return { ok: false, reason: "endpoint is too long" };

  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") && !host.startsWith("[")) return { ok: false, reason: "endpoint host must be a public name" };
  if (host === "localhost" || /\.(localhost|local|internal|home\.arpa)$/.test(host)) {
    return { ok: false, reason: "endpoint host is private" };
  }
  if (host.startsWith("[")) {
    if (isPrivateIPv6(host.slice(1, -1))) return { ok: false, reason: "endpoint host is private" };
  } else if (/^[0-9.]+$/.test(host) || /^0x/i.test(host)) {
    const v4 = parseIPv4(host);
    if (!v4 || isPrivateIPv4(v4)) return { ok: false, reason: "endpoint host is private" };
  }
  return { ok: true, url };
}

function parseIPv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const out = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return out.every((n) => n >= 0 && n <= 255) ? out : null;
}

function isPrivateIPv4([a = 0, b = 0]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224 // multicast, reserved, broadcast
  );
}

function isPrivateIPv6(addr: string): boolean {
  const a = addr.toLowerCase();
  if (a === "::" || a === "::1") return true;
  if (/^f[cd]/.test(a)) return true; // unique local fc00::/7
  if (/^fe[89ab]/.test(a)) return true; // link-local fe80::/10
  if (/^ff/.test(a)) return true; // multicast
  // IPv4-mapped / compatible (::ffff:a.b.c.d is normalized by URL to hex groups).
  const mapped = /^::(ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (mapped) {
    const hi = parseInt(mapped[2]!, 16);
    const lo = parseInt(mapped[3]!, 16);
    return isPrivateIPv4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  }
  if (a.startsWith("::ffff:") || a.startsWith("64:ff9b:")) return true; // anything else mapped: refuse
  return false;
}
