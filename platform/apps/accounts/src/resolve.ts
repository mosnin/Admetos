import { objectUrl, openerUrl, opensMediaType, parseUrn, type UniversalKind } from "@admetos/contracts";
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

/** An app that opens a file, and the page that opens this one. */
export interface Opener {
  action?: string;
  app: string;
  label: string;
  url: string;
}

/**
 * The apps installed in the org whose manifests say they open a file of this type (ADR 0053 decision 25),
 * each with the page for this file. It says where a file opens and nothing about the file: the app reads it
 * through Drive, as the person, when the page opens. Each URL is checked against the app's registered hosts,
 * and an app that is not installed in the org is never offered.
 */
export async function openersFor(db: Db, urn: string, mediaType: string, installed: ReadonlySet<string>, canRun:ReadonlySet<string>=new Set(), manager=false): Promise<Opener[] | null> {
  const parsed = parseUrn(urn);
  if (!parsed || parsed.app !== "drive" || parsed.kind !== "file" || !/^[\w.+-]+\/[\w.+-]+/.test(mediaType)) return null;
  const clients = await db.findMany<{ uri?: string | null; scopes?:unknown; redirectUris?: unknown; metadata?: unknown; disabled?: boolean | null }>({
    model: "oauthClient",
    where: [{ field: "applicationType", value: "web" }],
  });
  const out: Opener[] = [];
  for (const client of clients) {
    const meta = client.disabled ? undefined : clientAppMetadata(client.metadata);
    if (!meta || !installed.has(meta.appId)) continue;
    if(canRun.has(meta.appId)&&list(client.scopes).includes("drive:app")){
      for(const action of meta.fileActions?.run??[]){
        if(action.managersOnly && !manager)continue;
        if(opensMediaType(action.types,mediaType)&&onAppHost(action.url,[client.uri??"",...list(client.redirectUris)]))
          out.push({app:meta.appId,action:action.id,label:action.label,url:action.url});
      }
    }
    for (const o of meta.opens ?? []) {
      if (!opensMediaType(o.types, mediaType)) continue;
      const url = openerUrl(o.url, urn);
      if (onAppHost(url, [client.uri ?? "", ...list(client.redirectUris)])) out.push({ app: meta.appId, label: o.label, url });
    }
  }
  return out.sort((a, b) => a.label.localeCompare(b.label));
}
