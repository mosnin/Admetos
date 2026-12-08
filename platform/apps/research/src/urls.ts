import { isPrivateAddress } from "@admetos/sdk/ssrf";

/**
 * A URL a caller asks to extract is fetched by the provider, never by
 * Admetos (ADR 0033, decision 10). It is still checked here, statically, so
 * a workspace cannot point the provider at an internal name or an address
 * that only means something inside a network: http or https, the default
 * port, no credentials, a public host name or a public address.
 */
export function checkExtractUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not a URL";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "only http and https";
  if (url.username || url.password) return "no credentials in the URL";
  if (url.port && url.port !== "80" && url.port !== "443") return "only the default ports";
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return isPrivateAddress(host) ? "not a public address" : null;
  if (!host.includes(".") || /\.(local|localhost|internal|intranet|lan|home|corp|arpa)$/.test(host) || host === "localhost") return "not a public host";
  return null;
}
