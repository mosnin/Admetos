import { checkWebhookEndpoint } from "@admetos/sdk/ssrf";
import {
  ACCOUNTS_AUDIENCE,
  ACCOUNTS_SCOPES,
  WEB_APP,
  AGENT_AUTHORITY_APP,
  AGENT_LAYER_APP,
  AGENTS_AUDIENCE,
  AGENTS_SCOPES,
  AGENTS_TOKEN_TTL_SECONDS,
  SPECIALISTS_AUDIENCE,
  SPECIALISTS_SCOPE,
  AGENT_TOKEN_GRANT,
  AppManifest,
  BILLING_AUDIENCE,
  BILLING_SCOPES,
  CONNECTIONS_AUDIENCE,
  CONNECTIONS_SCOPES,
  DRIVE_APP_SCOPE,
  DRIVE_AUDIENCE,
  MCP_AUDIENCE,
  MCP_GATEWAY_APP,
  POLICY_AUDIENCE,
  POLICY_SCOPE,
  needsBillingAudience,
  needsConnectionsAudience,
  needsResearchAudience,
  RESEARCH_AUDIENCE,
  RESEARCH_SCOPES,
  needsMessagingAudience,
  MESSAGING_AUDIENCE,
  MESSAGING_SCOPES,
  TOKEN_EXCHANGE_GRANT,
  MCP_ACCESS_KEY_GRANT,
  EVENTS_AUDIENCE,
  EVENTS_SCOPES,
  manifestProblems,
  needsEventsAudience,
  SCOPES,
  type Scope,
} from "@admetos/contracts";
import { prepareToolReview, registrationRevision, toolReviewId, type RegisteredWebClient } from "./tool-release.js";
import { appAudience, clientAppMetadata, type AppMetadata } from "./apps.js";
import { isOperator, type Auth, type AuthEnv } from "./auth.js";
import { findApp, findOrg, install, machineScopes, type Installation } from "./installations.js";

export class ManifestRejected extends Error {
  constructor(readonly problems: string[]) {
    super(`manifest refused: ${problems.join("; ")}`);
  }
}

export interface RegisteredApp {
  appId: string;
  clientId: string;
  /** On first registration, and when `rotateSecret` is asked. Show once; it is stored hashed. */
  clientSecret?: string;
  /** Access-token audience; also the `resource` the app requests. */
  audience: string;
  scopes: Scope[];
  /** `EVENTS_AUDIENCE` when the manifest requests a bus scope: the clients may then ask for a bus token. */
  eventsAudience?: string;
  /** `BILLING_AUDIENCE` when the manifest requests a wallet scope: the clients may then ask for a billing token. */
  billingAudience?: string;
  /** `CONNECTIONS_AUDIENCE` when the manifest requests a connections scope (ADR 0035). */
  connectionsAudience?: string;
  /** `RESEARCH_AUDIENCE` when the manifest requests a research scope: the clients may then ask for a research token (ADR 0033). */
  researchAudience?: string;
  /** `MESSAGING_AUDIENCE` when the manifest requests a messaging scope: the clients may then ask for a messaging token (ADR 0037). */
  messagingAudience?: string;
  /** An installed product's confidential backend may request only its attachment space at Drive. */
  driveAudience?: string;
  /** `ACCOUNTS_AUDIENCE` for the Admetos app's web client: setup as JSON for a person (ADR 0051). */
  accountsAudience?: string;
  created: boolean;
  /** An existing app's web client got a new secret; the old one no longer authenticates. */
  rotated?: boolean;
  /** The public client for the app's CLI, desktop app or agents, when the manifest declares `auth.native`. */
  native?: { clientId: string; redirectUris: string[] };
  /** An actual web policy change was captured with its workspace audience (ADR 0026). */
  toolsPublished?: true;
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
 * A manifest that requests a wallet scope (`wallet:read`, `wallet:charge`,
 * `wallet:govern`) is linked the same way to the billing service's resource
 * (`BILLING_AUDIENCE`), whose tokens carry only `BILLING_SCOPES`.
 *
 * The web client may also use client credentials (machine tokens for the
 * app's backend), but only in an org with an active installation of the app
 * (installations.ts).
 *
 * Updating an app keeps its client id and secret. `rotateSecret` replaces the
 * web client's secret as well; a new app gets one either way.
 *
 * Ids that name a platform service (`RESERVED_APP_IDS`) are refused, through
 * `manifestProblems`, so the conformance check refuses them too.
 *
 * `headers` must carry a platform operator's session: the provider plugin
 * ties client management to a signed-in, privileged principal.
 */
export async function registerAppFromManifest(auth: Auth, input: unknown, opts: { headers: Headers; rotateSecret?: boolean; signInOnly?: boolean; operator?: { actorId: string; ip: string; reviewed?: string } }): Promise<RegisteredApp> {
  const parsed = AppManifest.safeParse(input);
  if (!parsed.success) throw new ManifestRejected(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  const manifest = parsed.data;
  const problems = manifestProblems(manifest);
  if (opts.signInOnly && (opts.rotateSecret || manifest.publisher.firstParty || manifest.mcp || manifest.auth.native ||
      manifest.auth.agents || manifest.auth.scopes.some(s => !["openid", "profile", "email", "org:read", "offline_access"].includes(s)))) {
    problems.push("This registration is limited to user sign in.");
  }
  const bcl = manifest.auth.backchannelLogoutUri;
  // Both are fetched by Admetos itself (logout tokens from Accounts, tool calls from the gateway), so
  // neither may name a private, loopback or link-local host (ADR 0028). Deliveries check again, resolved.
  if (bcl) {
    const fixed = checkWebhookEndpoint(bcl);
    if (!fixed.ok) problems.push(`backchannelLogoutUri: ${fixed.reason}`);
  }
  if (manifest.mcp) {
    const fixed = checkWebhookEndpoint(manifest.mcp.url);
    if (!fixed.ok) problems.push(`mcp.url: ${fixed.reason}`);
  }
  if (problems.length) throw new ManifestRejected(problems);

  const scopes = manifest.auth.scopes.filter((s): s is Scope => Object.hasOwn(SCOPES, s));
  const audience = appAudience(manifest.id);
  const agentScopes = manifest.auth.agents ? machineScopes(manifest.auth.agents.scopes) : undefined;
  const metadata: { admetos: AppMetadata } = {
    admetos: {
      appId: manifest.id,
      firstParty: manifest.publisher.firstParty,
      ...(bcl ? { backchannelLogoutUri: bcl } : {}),
      ...(agentScopes?.length ? { agentScopes } : {}),
      ...(manifest.mcp ? { mcpUrl: manifest.mcp.url } : {}),
      ...(manifest.mcp?.tools.length ? { mcpTools: manifest.mcp.tools } : {}),
      ...(manifest.objects.length ? { objects: manifest.objects } : {}),
      ...(manifest.fileActions ? { fileActions: manifest.fileActions } : {}),
      ...(manifest.opens.length ? { opens: manifest.opens } : {}),
      ...(manifest.events.consumes?.length ? { consumes: [...new Set(manifest.events.consumes)] } : {}),
      ...(manifest.events.subscribes.length ? { subscribes: [...new Set(manifest.events.subscribes.map((s) => s.filter))] } : {}),
    },
  };
  // Govern, first-party, is the one client that may ask for agent tokens (agents.ts).
  const agentAuthority = manifest.id === AGENT_AUTHORITY_APP && manifest.publisher.firstParty;
  // The MCP gateway, first-party, is the one client that may exchange a gateway token for an app's (mcp.ts, ADR 0012).
  const mcpGateway = manifest.id === MCP_GATEWAY_APP && manifest.publisher.firstParty;
  // The agent layer, first-party (ADR 0027): the one client linked to the agents audience (A3) and to the specialists service audience (A1, A2).
  const agentLayer = manifest.id === AGENT_LAYER_APP && manifest.publisher.firstParty;
  const db = (await auth.$context).adapter;

  const headers = opts.headers;
  // Drive is itself an installed product. Its OAuth resource must also serve Drive's own
  // sign-in. Never replace that resource's allowed scopes with an attachment-only ceiling.
  const attachments = audience !== DRIVE_AUDIENCE && scopes.includes(DRIVE_APP_SCOPE);
  const products = [{ identifier: audience, name: manifest.name }];
  if (attachments) products.push({ identifier: DRIVE_AUDIENCE, name: "Admetos Files" });
  for (const product of products) {
    if (!(await db.findOne({ model: "oauthResource", where: [{ field: "identifier", value: product.identifier }] }))) {
      await auth.api.adminCreateOAuthResource({ headers, body: product });
    }
  }
  const bus = needsEventsAudience(scopes);
  if (bus) await ensureEventsResource(auth, db, headers);
  const billing = needsBillingAudience(scopes);
  if (billing) await ensureSharedResource(auth, db, headers, BILLING_AUDIENCE, "Admetos Billing", BILLING_SCOPES);
  const connections = needsConnectionsAudience(scopes);
  if (connections) await ensureSharedResource(auth, db, headers, CONNECTIONS_AUDIENCE, "Admetos Connections", CONNECTIONS_SCOPES);
  const research = needsResearchAudience(scopes);
  if (research) await ensureSharedResource(auth, db, headers, RESEARCH_AUDIENCE, "Admetos Research", RESEARCH_SCOPES);
  const messaging = needsMessagingAudience(scopes);
  if (messaging) await ensureSharedResource(auth, db, headers, MESSAGING_AUDIENCE, "Admetos Messaging", MESSAGING_SCOPES);
  if (mcpGateway) await ensureSharedResource(auth, db, headers, POLICY_AUDIENCE, "Admetos policy decision point", [POLICY_SCOPE]);
  // The Admetos app, first-party (ADR 0051): the one client linked to Accounts' own JSON for a person (setup.ts).
  const webApp = manifest.id === WEB_APP && manifest.publisher.firstParty && scopes.some((s) => (ACCOUNTS_SCOPES as readonly string[]).includes(s));
  if (webApp) await ensureSharedResource(auth, db, headers, ACCOUNTS_AUDIENCE, "Admetos Accounts", ACCOUNTS_SCOPES);
  if (agentLayer) {
    await ensureSharedResource(auth, db, headers, AGENTS_AUDIENCE, "Admetos agents", AGENTS_SCOPES, AGENTS_TOKEN_TTL_SECONDS);
    await ensureSharedResource(auth, db, headers, SPECIALISTS_AUDIENCE, "Admetos specialists at Govern", [SPECIALISTS_SCOPE]);
    // ...and to Accounts' own, where its machine token reads a member's role (member-role.ts, ADR 0076).
    await ensureSharedResource(auth, db, headers, ACCOUNTS_AUDIENCE, "Admetos Accounts", ACCOUNTS_SCOPES);
  }
  const resources = [audience, ...(bus ? [EVENTS_AUDIENCE] : []), ...(billing ? [BILLING_AUDIENCE] : []), ...(research ? [RESEARCH_AUDIENCE] : []), ...(connections ? [CONNECTIONS_AUDIENCE] : []), ...(messaging ? [MESSAGING_AUDIENCE] : [])];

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

  // The web client is confidential, so the app's backend may also use client
  // credentials, within the scopes an installation can grant; each token still
  // needs an active installation in the org it names (bus.ts, installations.ts).
  // The gateway asks the policy decision point with a service token of its own (ADR 0026): its web client is linked to that audience.
  // The agent layer's web client is linked to the agents audience, to Govern's specialists audience and to the
  // gateway's, where it reads as the person who summoned a specialist (ADR 0027, bus.ts agentsGatewayRefresh); its native client to none.
  const webResources = [...resources, ...(attachments ? [DRIVE_AUDIENCE] : []), ...(webApp || agentLayer ? [ACCOUNTS_AUDIENCE] : []), ...(mcpGateway ? [POLICY_AUDIENCE] : []), ...(agentLayer ? [AGENTS_AUDIENCE, SPECIALISTS_AUDIENCE, MCP_AUDIENCE] : [])];
  const web = await upsertClient(auth, db, headers, manifest.id, webResources, "web", {
    ...fields,
    grant_types: opts.signInOnly ? (scopes.includes("offline_access") ? fields.grant_types : ["authorization_code"]) : [
      ...fields.grant_types,
      "client_credentials",
      ...(agentAuthority ? [AGENT_TOKEN_GRANT] : []),
      ...(mcpGateway ? [TOKEN_EXCHANGE_GRANT, MCP_ACCESS_KEY_GRANT] : []),
    ],
    client_credentials_scopes: opts.signInOnly ? [] : [...machineScopes(scopes), ...(mcpGateway ? [POLICY_SCOPE] : []), ...(agentLayer ? [SPECIALISTS_SCOPE] : [])],
    token_endpoint_auth_method: "client_secret_basic",
  }, opts.signInOnly, opts.operator);

  let rotated: string | undefined;
  if (!web.created && opts.rotateSecret) {
    const client = await auth.api.rotateClientSecret({ headers, body: { client_id: web.clientId } });
    rotated = client.client_secret;
    if (!rotated) throw new Error("secret rotation returned no secret");
  }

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
    ...(web.clientSecret ? { clientSecret: web.clientSecret } : rotated ? { clientSecret: rotated } : {}),
    audience,
    scopes,
    ...(bus ? { eventsAudience: EVENTS_AUDIENCE } : {}),
    ...(billing ? { billingAudience: BILLING_AUDIENCE } : {}),
    ...(connections ? { connectionsAudience: CONNECTIONS_AUDIENCE } : {}),
    ...(research ? { researchAudience: RESEARCH_AUDIENCE } : {}),
    ...(messaging ? { messagingAudience: MESSAGING_AUDIENCE } : {}),
    ...(attachments ? { driveAudience: DRIVE_AUDIENCE } : {}),
    ...(webApp ? { accountsAudience: ACCOUNTS_AUDIENCE } : {}),
    created: web.created,
    ...(rotated ? { rotated: true } : {}),
    ...(native ? { native } : {}),
    ...(web.toolsPublished ? { toolsPublished: true } : {}),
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
  metadata: { admetos: AppMetadata; admetosReview?: string };
  /** The ceiling for client-credentials tokens; confidential clients only. */
  client_credentials_scopes?: string[];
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
  createOnly = false,
  operator?: { actorId: string; ip: string; reviewed?: string },
): Promise<{ clientId: string; clientSecret?: string; created: boolean; toolsPublished?: true }> {
  const { token_endpoint_auth_method, ...update } = fields;
  const existing = await db.findOne<RegisteredWebClient>({
    model: "oauthClient", select: ["clientId", "uri", "metadata"],
    where: [
      { field: "softwareId", value: appId },
      { field: "applicationType", value: applicationType },
    ],
  });
  if (applicationType === "web" && operator?.reviewed !== undefined && operator.reviewed !== await registrationRevision(existing)) {
    throw new ManifestRejected(["The registration changed since review. Review the current application before submitting again."]);
  }
  if (existing) {
    if (createOnly) throw new ManifestRejected(["This app is already registered. Its settings are unchanged."]);
    const clientId = existing.clientId;
    let toolsPublished = false;
    if (applicationType === "web") {
      const actorId = operator?.actorId ?? (await auth.api.getSession({ headers }))?.user.id;
      if (!actorId) throw new ManifestRejected(["operator required"]);
      const before = clientAppMetadata(existing.metadata);
      if (!before || before.appId !== appId) throw new ManifestRejected(["cannot verify the existing web registration"]);
      const revision = toolReviewId(existing.metadata);
      const review = await prepareToolReview(auth.security.db, {
        actorId, ip: operator?.ip ?? null, appId, clientId, revision,
        previous: before.mcpTools ?? [], declarations: fields.metadata.admetos.mcpTools ?? [],
      });
      // No private comparison, operator information or IP travels in client metadata.
      update.metadata = { ...update.metadata, admetosReview: review.id };
      toolsPublished = review.changed;
    }
    await auth.api.adminUpdateOAuthClient({ headers, body: { client_id: clientId, update } });
    const links = await db.findMany<{ resourceId: string }>({ model: "oauthClientResource", where: [{ field: "clientId", value: clientId }] });
    const linked = new Set(links.map((l) => l.resourceId));
    for (const identifier of resources) {
      if (!linked.has(identifier)) await auth.api.adminLinkClientResource({ headers, params: { identifier, client_id: clientId } });
    }
    // Drive's own client always keeps its product audience. Manage a contributor's
    // attachment link only on its confidential client. Other manual links stay.
    const managed = applicationType === "web" ? [...SHARED_AUDIENCES, DRIVE_AUDIENCE] : SHARED_AUDIENCES;
    for (const identifier of managed) {
      if (linked.has(identifier) && !resources.includes(identifier)) {
        await auth.api.adminUnlinkClientResource({ headers, params: { identifier, client_id: clientId } });
      }
    }
    return { clientId, created: false, ...(toolsPublished ? { toolsPublished: true } : {}) };
  }
  const client = await auth.api.adminCreateOAuthClient({
    headers,
    body: { ...update, software_id: appId, token_endpoint_auth_method, require_pkce: true, resources },
  });
  return { clientId: client.client_id, ...(client.client_secret ? { clientSecret: client.client_secret } : {}), created: true };
}

/** Platform audiences every app may be linked to, each requested alone (bus.ts). */
export const SHARED_AUDIENCES = [EVENTS_AUDIENCE, BILLING_AUDIENCE, RESEARCH_AUDIENCE, CONNECTIONS_AUDIENCE, MESSAGING_AUDIENCE, ACCOUNTS_AUDIENCE] as const;

/** The scopes a token at a shared audience may carry. */
export function sharedAudienceScopes(audience: string): readonly string[] {
  if (audience === BILLING_AUDIENCE) return BILLING_SCOPES;
  if (audience === RESEARCH_AUDIENCE) return RESEARCH_SCOPES;
  if (audience === CONNECTIONS_AUDIENCE) return CONNECTIONS_SCOPES;
  if (audience === MESSAGING_AUDIENCE) return MESSAGING_SCOPES;
  if (audience === ACCOUNTS_AUDIENCE) return ACCOUNTS_SCOPES;
  return EVENTS_SCOPES;
}

/** A shared audience's name in a refusal. */
export function sharedAudienceName(audience: string): string {
  if (audience === BILLING_AUDIENCE) return "billing";
  if (audience === RESEARCH_AUDIENCE) return "research";
  if (audience === CONNECTIONS_AUDIENCE) return "connections";
  if (audience === MESSAGING_AUDIENCE) return "messaging";
  if (audience === ACCOUNTS_AUDIENCE) return "accounts";
  return "events";
}

async function ensureEventsResource(auth: Auth, db: Awaited<Auth["$context"]>["adapter"], headers: Headers): Promise<void> {
  await ensureSharedResource(auth, db, headers, EVENTS_AUDIENCE, "Admetos Events", EVENTS_SCOPES);
}

/**
 * A shared audience's resource row. Its allowed scopes are what keeps a bus or
 * billing token to its own scopes: the provider intersects a token's scopes
 * with them at issuance.
 */
async function ensureSharedResource(
  auth: Auth,
  db: Awaited<Auth["$context"]>["adapter"],
  headers: Headers,
  identifier: string,
  name: string,
  scopes: readonly string[],
  /** A shorter access-token lifetime for this audience (seconds); unset inherits the provider's. */
  accessTokenTtl?: number,
): Promise<void> {
  const allowedScopes = [...scopes];
  const row = await db.findOne<{ allowedScopes?: unknown; accessTokenTtl?: number | null }>({ model: "oauthResource", where: [{ field: "identifier", value: identifier }] });
  if (!row) {
    await auth.api.adminCreateOAuthResource({ headers, body: { identifier, name, allowedScopes, ...(accessTokenTtl ? { accessTokenTtl } : {}) } });
    return;
  }
  const current = Array.isArray(row.allowedScopes) ? row.allowedScopes : typeof row.allowedScopes === "string" ? safeJsonArray(row.allowedScopes) : [];
  const ttlDrift = accessTokenTtl !== undefined && row.accessTokenTtl !== accessTokenTtl;
  if (current.length !== allowedScopes.length || !allowedScopes.every((s) => current.includes(s)) || ttlDrift) {
    await auth.api.adminUpdateOAuthResource({ headers, params: { identifier }, body: { allowedScopes, ...(accessTokenTtl !== undefined ? { accessTokenTtl } : {}) } });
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

export class InstallRefused extends Error {}

/**
 * Seed a first-party app's installation in one org, without an org admin:
 * operators only, first-party apps only, still one org at a time. Every other
 * installation is an org owner's or admin's, on `/install`.
 */
export async function installFirstPartyApp(
  auth: Auth,
  env: Pick<AuthEnv, "OPERATOR_USER_IDS">,
  input: { org: string; appId: string },
  opts: { headers: Headers },
): Promise<Installation> {
  const session = await auth.api.getSession({ headers: opts.headers });
  if (!isOperator(env, session?.user.id)) throw new InstallRefused("operators only");
  const db = (await auth.$context).adapter;
  const app = await findApp(db, input.appId);
  if (!app) throw new InstallRefused(`unknown app ${input.appId}`);
  if (!app.firstParty) throw new InstallRefused("only first-party apps are installed by an operator; an org admin installs the rest");
  const org = await findOrg(db, input.org);
  if (!org) throw new InstallRefused(`unknown organization ${input.org}`);
  return install(db, { orgId: org.id, appId: app.appId, declared: app.scopes, subscribes: app.subscribes, tools: app.mcpTools ?? [], by: session!.user.id });
}
