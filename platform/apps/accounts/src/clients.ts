import { AppManifest, EVENTS_AUDIENCE, EVENTS_SCOPES, manifestProblems, needsEventsAudience, SCOPES, type Scope } from "@admetos/contracts";
import { appAudience, clientAppMetadata, type AppMetadata } from "./apps.js";
import type { Auth } from "./auth.js";

export class ManifestRejected extends Error {
  constructor(readonly problems: string[]) {
    super(`manifest refused: ${problems.join("; ")}`);
  }
}

export interface RegisteredApp {
  appId: string;
  clientId: string;
  /** Only on first registration. Show once; it is stored hashed. */
  clientSecret?: string;
  /** Access-token audience; also the `resource` the app requests. */
  audience: string;
  scopes: Scope[];
  /** `EVENTS_AUDIENCE` when the manifest requests a bus scope: the clients may then ask for a bus token. */
  eventsAudience?: string;
  created: boolean;
  /** The public client for the app's CLI, desktop app or agents, when the manifest declares `auth.native`. */
  native?: { clientId: string; redirectUris: string[] };
}

export const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

/**
 * Create or update the OAuth client for an app from its admetos.app.json.
 * The manifest declares; this decides: scopes outside the closed vocabulary
 * are dropped, PKCE is always required, redirect URIs match exactly, and only
 * first-party apps skip the consent screen.
 *
 * `auth.native` adds a second, public client (no secret) for the app's CLI or
 * desktop app: PKCE with RFC 8252 loopback redirects, where only the port may
 * vary, and the device authorization grant. It shares the app's scopes and
 * audience. Web clients match redirect URIs exactly and cannot use the device
 * grant.
 *
 * A manifest that requests `events:*` or `realtime:subscribe` also links both
 * clients to the event bus's resource (`EVENTS_AUDIENCE`), creating it on
 * first use, so they can exchange a refresh token for a bus token (bus.ts).
 * Dropping those scopes unlinks them, and the bus audience is refused again.
 *
 * `headers` must carry a platform operator's session: the provider plugin
 * ties client management to a signed-in, privileged principal.
 */
export async function registerAppFromManifest(auth: Auth, input: unknown, opts: { headers: Headers }): Promise<RegisteredApp> {
  const parsed = AppManifest.safeParse(input);
  if (!parsed.success) throw new ManifestRejected(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  const manifest = parsed.data;
  const problems = manifestProblems(manifest);
  const bcl = manifest.auth.backchannelLogoutUri;
  if (bcl && new URL(bcl).protocol !== "https:") problems.push("backchannelLogoutUri must be https");
  if (problems.length) throw new ManifestRejected(problems);

  const scopes = manifest.auth.scopes.filter((s): s is Scope => s in SCOPES);
  const audience = appAudience(manifest.id);
  const metadata: { admetos: AppMetadata } = {
    admetos: { appId: manifest.id, firstParty: manifest.publisher.firstParty, ...(bcl ? { backchannelLogoutUri: bcl } : {}) },
  };
  const db = (await auth.$context).adapter;

  const headers = opts.headers;
  if (!(await db.findOne({ model: "oauthResource", where: [{ field: "identifier", value: audience }] }))) {
    await auth.api.adminCreateOAuthResource({ headers, body: { identifier: audience, name: manifest.name } });
  }
  const bus = needsEventsAudience(scopes);
  if (bus) await ensureEventsResource(auth, db, headers);
  const resources = bus ? [audience, EVENTS_AUDIENCE] : [audience];

  const fields = {
    client_name: manifest.name,
    client_uri: manifest.homepage,
    redirect_uris: manifest.auth.redirectUris,
    ...(manifest.auth.postLogoutRedirectUris.length ? { post_logout_redirect_uris: manifest.auth.postLogoutRedirectUris } : {}),
    scope: scopes.join(" "),
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code" as const],
    application_type: "web" as const,
    skip_consent: manifest.publisher.firstParty,
    enable_end_session: true,
    metadata,
  };

  const web = await upsertClient(auth, db, headers, manifest.id, resources, "web", {
    ...fields,
    token_endpoint_auth_method: "client_secret_basic",
  });

  let native: RegisteredApp["native"];
  if (manifest.auth.native) {
    const redirectUris = manifest.auth.native.redirectUris;
    const client = await upsertClient(auth, db, headers, manifest.id, resources, "native", {
      client_name: manifest.name,
      client_uri: manifest.homepage,
      redirect_uris: redirectUris,
      scope: scopes.join(" "),
      grant_types: ["authorization_code", "refresh_token", DEVICE_CODE_GRANT],
      response_types: ["code" as const],
      application_type: "native" as const,
      skip_consent: manifest.publisher.firstParty,
      enable_end_session: false,
      // Back-channel logout belongs to the web client; its endpoint only accepts its own client id.
      metadata: { admetos: { appId: manifest.id, firstParty: manifest.publisher.firstParty } },
      token_endpoint_auth_method: "none",
    });
    native = { clientId: client.clientId, redirectUris };
  }

  return {
    appId: manifest.id,
    clientId: web.clientId,
    ...(web.clientSecret ? { clientSecret: web.clientSecret } : {}),
    audience,
    scopes,
    ...(bus ? { eventsAudience: EVENTS_AUDIENCE } : {}),
    created: web.created,
    ...(native ? { native } : {}),
  };
}

interface ClientFields {
  client_name: string;
  client_uri: string;
  redirect_uris: string[];
  post_logout_redirect_uris?: string[];
  scope: string;
  grant_types: string[];
  response_types: "code"[];
  application_type: "web" | "native";
  skip_consent: boolean;
  enable_end_session: boolean;
  metadata: { admetos: AppMetadata };
  token_endpoint_auth_method: "client_secret_basic" | "none";
}

/**
 * Create or update one of an app's clients, found by (software id, application type),
 * and make its resource links exactly `resources`: the app's audience, plus the bus when asked.
 */
async function upsertClient(
  auth: Auth,
  db: Awaited<Auth["$context"]>["adapter"],
  headers: Headers,
  appId: string,
  resources: string[],
  applicationType: "web" | "native",
  fields: ClientFields,
): Promise<{ clientId: string; clientSecret?: string; created: boolean }> {
  const { token_endpoint_auth_method, ...update } = fields;
  const existing = await db.findOne<{ clientId: string }>({
    model: "oauthClient",
    where: [
      { field: "softwareId", value: appId },
      { field: "applicationType", value: applicationType },
    ],
  });
  if (existing) {
    const clientId = existing.clientId;
    await auth.api.adminUpdateOAuthClient({ headers, body: { client_id: clientId, update } });
    const links = await db.findMany<{ resourceId: string }>({ model: "oauthClientResource", where: [{ field: "clientId", value: clientId }] });
    const linked = new Set(links.map((l) => l.resourceId));
    for (const identifier of resources) {
      if (!linked.has(identifier)) await auth.api.adminLinkClientResource({ headers, params: { identifier, client_id: clientId } });
    }
    // Only the bus link is managed here; links an operator added by hand stay.
    if (linked.has(EVENTS_AUDIENCE) && !resources.includes(EVENTS_AUDIENCE)) {
      await auth.api.adminUnlinkClientResource({ headers, params: { identifier: EVENTS_AUDIENCE, client_id: clientId } });
    }
    return { clientId, created: false };
  }
  const client = await auth.api.adminCreateOAuthClient({
    headers,
    body: { ...update, software_id: appId, token_endpoint_auth_method, require_pkce: true, resources },
  });
  return { clientId: client.client_id, ...(client.client_secret ? { clientSecret: client.client_secret } : {}), created: true };
}

/**
 * The bus's resource row. Its allowed scopes are what keeps a bus token to
 * bus scopes: the provider intersects a token's scopes with them at issuance.
 */
async function ensureEventsResource(auth: Auth, db: Awaited<Auth["$context"]>["adapter"], headers: Headers): Promise<void> {
  const allowedScopes = [...EVENTS_SCOPES];
  const row = await db.findOne<{ allowedScopes?: unknown }>({ model: "oauthResource", where: [{ field: "identifier", value: EVENTS_AUDIENCE }] });
  if (!row) {
    await auth.api.adminCreateOAuthResource({ headers, body: { identifier: EVENTS_AUDIENCE, name: "Admetos Events", allowedScopes } });
    return;
  }
  const current = Array.isArray(row.allowedScopes) ? row.allowedScopes : typeof row.allowedScopes === "string" ? safeJsonArray(row.allowedScopes) : [];
  if (current.length !== allowedScopes.length || !allowedScopes.every((s) => current.includes(s))) {
    await auth.api.adminUpdateOAuthResource({ headers, params: { identifier: EVENTS_AUDIENCE }, body: { allowedScopes } });
  }
}

function safeJsonArray(value: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** The app behind a client id, for pages and the default resource. */
export async function appForClient(auth: Auth, clientId: string): Promise<{ name: string; metadata: AppMetadata } | undefined> {
  const db = (await auth.$context).adapter;
  const client = await db.findOne<{ name?: string | null; metadata?: unknown; disabled?: boolean | null }>({
    model: "oauthClient",
    where: [{ field: "clientId", value: clientId }],
  });
  const metadata = client && !client.disabled ? clientAppMetadata(client.metadata) : undefined;
  if (!client || !metadata) return undefined;
  return { name: client.name ?? metadata.appId, metadata };
}
