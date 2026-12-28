import { sql } from "kysely";
import { mcpDigest, type McpClientRules } from "@admetos/contracts";

/** Same public projection for live authorization and the two review
 * screens. Do not fetch client secrets or persist raw URLs in a policy. */
export interface ClientRecord {
  clientId: string | null;
  registrationId: string | null;
  revision: number | null;
  redirects: string | null;
  discovery: string | null;
  publicClient: number;
  dpop?: number;
}

export const publicRegistration = sql`c."tokenEndpointAuthMethod" = 'none' and c."softwareId" is null
  and coalesce(c."skipConsent",0) = 0 and coalesce(c.disabled,0) = 0`;

// 0022 and 0027 advance this revision even if a callback, proof mode
// or enabled state later returns to its initial value.
export const readRegistrationMatches = sql`f."consentId"=a.id and f."clientRow"=c.id
  and f."registrationRevision"=c."mcpRevision" and ${publicRegistration}`;

export const clientFields = sql`c."clientId", c.id as "registrationId", c."mcpRevision" as revision,
  coalesce(c."dpopBoundAccessTokens", 0) as dpop, c."redirectUris" as redirects, c."clientDiscoveryId" as discovery,
  case when ${publicRegistration} then 1 else 0 end as "publicClient"`;

export const recordId = /^[A-Za-z0-9_-]{1,256}$/;
export type ClientPin = McpClientRules["approved"][number];

export async function registration(row: ClientRecord) {
  const { registrationId: id, clientId, revision, redirects, discovery } = row;
  if (!id || !recordId.test(id) || !clientId || !redirects || !row.publicClient ||
      revision === null || !Number.isSafeInteger(revision) || revision < 0 || redirects.length > 128 * 1024) return;
  let uris: unknown;
  try { uris = JSON.parse(redirects); } catch { return; }
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10) return;
  const origins = new Set<string>();
  let native = false;
  for (const value of uris) {
    if (typeof value !== "string" || !value || value.length > 2048 || /[\s\x00-\x1f\x7f]/.test(value)) return;
    let url: URL;
    try { url = new URL(value); } catch { return; }
    if (url.username || url.password || value.includes("#")) return;
    if (url.protocol === "https:") origins.add(url.origin);
    else if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      origins.add(url.origin);
      native = true;
    } else {
      if (["http:", "javascript:", "data:", "file:", "blob:", "ftp:", "ws:", "wss:"].includes(url.protocol)) return;
      origins.add(url.protocol + (url.host ? "//" + url.host : ""));
      native = true;
    }
  }
  // Preserve every existing unbound fingerprint, including on upgrade.
  const dpop = row.dpop === 1;
  const binding = await mcpDigest(["admetos.mcp.client/v1", id, clientId, discovery, revision, [...uris].sort(),
    ...(dpop ? ["dpop"] : [])]);
  return {
    pin: { id, binding } satisfies ClientPin,
    origins: [...origins], callbacks: uris.length, revision, native, dpop,
  };
}
