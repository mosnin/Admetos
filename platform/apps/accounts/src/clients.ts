import { AppManifest, manifestProblems, SCOPES, type Scope } from "@admetos/contracts";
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
  created: boolean;
}

/**
 * Create or update the OAuth client for an app from its admetos.app.json.
 * The manifest declares; this decides: scopes outside the closed vocabulary
 * are dropped, PKCE is always required, redirect URIs match exactly, and only
 * first-party apps skip the consent screen.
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

  const existing = await db.findOne<{ clientId: string }>({
    model: "oauthClient",
    where: [{ field: "softwareId", value: manifest.id }],
  });
  if (existing) {
    await auth.api.adminUpdateOAuthClient({ headers, body: { client_id: existing.clientId, update: fields } });
    const linked = await db.findOne({
      model: "oauthClientResource",
      where: [
        { field: "clientId", value: existing.clientId },
        { field: "resourceId", value: audience },
      ],
    });
    if (!linked) await auth.api.adminLinkClientResource({ headers, params: { identifier: audience, client_id: existing.clientId } });
    return { appId: manifest.id, clientId: existing.clientId, audience, scopes, created: false };
  }

  const client = await auth.api.adminCreateOAuthClient({
    headers,
    body: {
      ...fields,
      software_id: manifest.id,
      token_endpoint_auth_method: "client_secret_basic",
      require_pkce: true,
      resources: [audience],
    },
  });
  return {
    appId: manifest.id,
    clientId: client.client_id,
    ...(client.client_secret ? { clientSecret: client.client_secret } : {}),
    audience,
    scopes,
    created: true,
  };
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
