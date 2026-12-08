import { objectUrl, parseUrn, type UniversalKind } from "@admetos/contracts";
import { clientAppMetadata } from "./apps.js";
import { list } from "./installations.js";
import type { Db } from "./org.js";

/**
 * The link resolver (ADR 0015): an object URN to the page that opens it, on
 * the app that owns it. `GET /l/<urn>` redirects a person there; `GET
 * /v1/resolve?urn=` answers the same question as JSON for apps and agents.
 *
 * It says where a record opens, never whether it exists or who may see it:
 * Accounts holds no records. The owning app checks the reader's workspace and
 * access when the page opens, as it does for any other link to it.
 *
 * The URL comes from the app's registered manifest (`objects`), and its host
 * is checked again here against the hosts the app registered (homepage and
 * redirect URIs), so a row edited by hand or written by an older rule cannot
 * send a person somewhere else under the app's name.
 */
export interface Resolved {
  urn: string;
  app: string;
  kind: string;
  is: UniversalKind;
  url: string;
}

export type Resolution = { ok: true; resolved: Resolved } | { ok: false; status: 400 | 404; error: string };

export async function resolveUrn(db: Db, urn: string): Promise<Resolution> {
  const parsed = parseUrn(urn);
  if (!parsed) return { ok: false, status: 400, error: "not an object urn: urn:admetos:<app>:<kind>:<id>" };
  const client = await db.findOne<{ uri?: string | null; redirectUris?: unknown; metadata?: unknown; disabled?: boolean | null }>({
    model: "oauthClient",
    where: [
      { field: "softwareId", value: parsed.app },
      { field: "applicationType", value: "web" },
    ],
  });
  const meta = client && !client.disabled ? clientAppMetadata(client.metadata) : undefined;
  const objects = meta?.appId === parsed.app ? (meta.objects ?? []) : [];
  const decl = objects.find((o) => o.kind === parsed.kind);
  const url = decl ? objectUrl(urn, objects) : null;
  if (!client || !decl || !url || !onAppHost(url, [client.uri ?? "", ...list(client.redirectUris)])) {
    return { ok: false, status: 404, error: "no app opens this urn" };
  }
  return { ok: true, resolved: { urn, app: parsed.app, kind: parsed.kind, is: decl.is, url } };
}

/** An https URL on one of the app's registered hosts. */
export function onAppHost(url: string, registered: readonly string[]): boolean {
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    return false;
  }
  if (target.protocol !== "https:" || target.username || target.password) return false;
  const hosts = new Set(registered.filter((u) => URL.canParse(u)).map((u) => new URL(u).host));
  return hosts.has(target.host);
}
