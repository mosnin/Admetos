import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { deleteSessionCookie, setSessionCookie } from "better-auth/cookies";
import { sql } from "kysely";
import { revokeUnprovenAccountAccess } from "better-auth/db";
import type { GenericEndpointContext } from "better-auth";
import { generateRandomString } from "better-auth/crypto";
import { appAudience, clientAppMetadata } from "./apps.js";
import { emailOTP, haveIBeenPwned, jwt, organization, signJWT, twoFactor, type JwtOptions } from "better-auth/plugins";
import { z } from "zod";
import { oauthProvider, type OAuthClaimExtensionInput } from "@better-auth/oauth-provider";
import type { Dialect } from "kysely";
import { createLocalJWKSet, type JSONWebKeySet, type JWTVerifyGetKey } from "jose";
import {
  AGENT_LAYER_APP,
  AGENT_TOKEN_GRANT,
  DRIVE_APP,
  DRIVE_APP_SCOPE,
  DRIVE_AUDIENCE,
  MCP_AUDIENCE,
  MCP_CLIENT_SCOPES,
  MCP_GATEWAY_APP,
  POLICY_SCOPE,
  SCOPES,
  SPECIALISTS_SCOPE,
  Slug,
  TOKEN_EXCHANGE_GRANT,
  MCP_ACCESS_KEY_GRANT,
  type Scope,
} from "@admetos/contracts";
import { consoleBusClaims } from "./activity.js";
import { messagingLifecycleClaims, messagingManageClaims } from "./messaging.js";
import { agentTokenGrant } from "./agents.js";
import { tokenExchangeGrant } from "./mcp.js";
import { accessKeyCheck, accessKeyGrant } from "./access-keys.js";
import { clientMetadataDiscovery, defaultClientMetadataFetcher, type ClientMetadataFetcher } from "./cimd.js";
import { deliverBackchannelLogout, deliverBackchannelLogouts, recordSessionClient, type LogoutDelivery, defaultLogoutDelivery } from "./backchannel.js";
import { deviceAuthorizationPlugin } from "./device.js";
import { CODE_ATTEMPTS, CODE_LENGTH, CODE_TTL_SECONDS, INVITATION_TTL_SECONDS, codeMail, type Mailer } from "./mailer.js";
import { machineOrgClaim } from "./installations.js";
import { revokeOrgAccess } from "./members.js";
import { activeOrgId, createPersonalSpace, findOrgClaim, isPersonal, soleOrgId, type Db } from "./org.js";
import { platformBusClaims } from "./outbox.js";
import { connectionsLifecycleClaims, connectionsManageClaims } from "./connections.js";
import { ACCOUNTS_EVENT_TYPES, accountsUrn } from "@admetos/contracts";
import { GOOGLE_PROVIDER } from "./google.js";
import { ID_TOKEN_TTL_SECONDS, JWKS_OPTIONS } from "./keys.js";
import { EraseBlocked, eraseAccount } from "./rights.js";
import { countQueries } from "./queries.js";
import { deleteOrgTeams, teamsOfMember } from "./teams.js";
import { bumpMembershipVersion, createSecurity, currentMembershipVersion, memberRoleOf, recordMemberGone, recordRoleChanged, type Security } from "./security.js";

export interface AuthEnv {
  /** Public issuer URL, e.g. https://accounts.admetos.org. Also the base URL. */
  ISSUER: string;
  /** Cookie/state signing and key encryption secret. Secret binding, never a var. */
  BETTER_AUTH_SECRET: string;
  /** Comma-separated user ids allowed to register and manage OAuth clients. */
  OPERATOR_USER_IDS?: string;
  /** Platform owners may administer accounts. This is independent of OAuth registration. */
  PLATFORM_OWNER_IDS?: string;
}

/** How long the second step of a sign-in (the authenticator code) may take (seconds). */
export const TWO_FACTOR_STEP_SECONDS = 600;

/** Better Auth's two-factor challenge cookie, named by the plugin. */
export const TWO_FACTOR_COOKIE = "two_factor";

/** Platform operators: the only principals that may create or change OAuth clients. */
export function isOperator(env: Pick<AuthEnv, "OPERATOR_USER_IDS">, userId: string | undefined): boolean {
  if (!userId) return false;
  return (env.OPERATOR_USER_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .includes(userId);
}

/** All operators share ownership of every client, so any of them can update it. */
const OPERATOR_REFERENCE = "admetos-operators";

export interface AuthDeps {
  /** D1Dialect in the Worker, SqliteDialect over better-sqlite3 in tests. */
  dialect: Dialect;
  /** How logout tokens reach relying parties. Defaults to a timed-out POST. */
  deliverLogout?: LogoutDelivery;
  /** Sign-in, verification and password-reset codes. */
  mailer: Mailer;
  /**
   * Refuse new passwords found in Have I Been Pwned's corpus (only a 5-character
   * SHA-1 prefix leaves the Worker). On unless set to false; tests turn it off
   * because it calls api.pwnedpasswords.com. When the service cannot be reached
   * the password is refused, never accepted unchecked.
   */
  breachedPasswordCheck?: boolean;
  /**
   * How passwords are hashed and checked. Better Auth's scrypt unless set.
   * Only tests set it: the guessing limits take dozens of wrong passwords to
   * reach, each a full scrypt evaluation (one for an unknown address too), so
   * those tests count with a cheap hash instead of racing a CPU-bound one.
   */
  passwordHasher?: {
    hash: (password: string) => Promise<string>;
    verify: (data: { hash: string; password: string }) => Promise<boolean>;
  };
  /** How client ID metadata documents are fetched (cimd.ts). The Worker's fetch over DNS-over-HTTPS unless set; tests pass a fake. */
  clientMetadataFetcher?: ClientMetadataFetcher;
}

export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];

/** Machine tokens (client credentials) live this long. Removing an installation does not reach issued ones, so keep it short. */
export const MACHINE_TOKEN_TTL_SECONDS = 300;

export const PAGES = { login: "/login", consent: "/consent", selectOrg: "/select-org", verify: "/verify", name: "/welcome" } as const;

/**
 * Paths where a new password is chosen, checked against breached passwords by
 * the plugin: changing it, and resetting it with an emailed code. Setting a first
 * password (`/set-password`) is a server-only call the plugin cannot see, so the
 * account page checks it itself (`breachedPasswordCheckOn`).
 */
export const PASSWORD_PATHS = ["/change-password", "/email-otp/reset-password"];

export const BREACHED_PASSWORD = "That password has appeared in a data breach. Choose another.";

/** Whether the breached-password check is on for this instance (it is unless a test turns it off). */
export function breachedPasswordCheckOn(auth: Auth): boolean {
  const plugin = auth.options.plugins?.find((p) => p.id === "have-i-been-pwned") as { options?: { enabled?: boolean } } | undefined;
  return Boolean(plugin && plugin.options?.enabled !== false);
}

/**
 * How refresh tokens and codes are stored: SHA-256, base64url without padding,
 * the provider's own "hashed" format. Named here so the token route can find a
 * refresh token's row (see bus.ts); a different function would orphan every
 * stored token.
 */
export async function storedTokenHash(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  let s = "";
  for (const b of digest) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const ID_PREFIX: Record<string, string> = { user: "usr_", organization: "org_", member: "mem_", session: "ses_", invitation: "inv_" };

/** The org paths whose outcome is audited and, for members leaving or changing role, published (security.ts). */
const ORG_AUDITED = new Set([
  "/organization/remove-member",
  "/organization/leave",
  "/organization/update-member-role",
  "/organization/invite-member",
  "/organization/accept-invitation",
  "/organization/create",
  "/organization/delete",
  "/organization/update",
]);

/** The paths that end sessions on purpose (not signing out), and which sessions each ends. */
const SESSION_REVOKES = new Map<string, string>([
  ["/revoke-session", "one"],
  ["/revoke-sessions", "all"],
  ["/revoke-other-sessions", "others"],
]);

export function createAuth(env: AuthEnv, deps: AuthDeps) {
  const deliver = deps.deliverLogout ?? defaultLogoutDelivery;
  // Every statement, Better Auth's and ours, counts against the invocation's D1 queries (queries.ts).
  const dialect = countQueries(deps.dialect);
  const security: Security = createSecurity(dialect);
  // The provider's options, read back by its own client discovery when it registers a client (cimd.ts).
  let providerOptions!: Parameters<typeof oauthProvider>[0];
  const keyCheck = accessKeyCheck(security.db, async () => (await auth.$context).adapter as unknown as Db);
  // A role change's previous role, from the plugin's hook to the after hook that knows who changed it.
  const previousRoles = new Map<string, string>();
  // A deleted workspace, from the plugin's hook (which still sees it) to the after hook.
  const deletedOrgs = new Map<string, { id: string; slug: string; name: string }>();
  const jwtOptions: JwtOptions = {
    // Keys change only through the operator's audited rotation (keys.ts).
    jwks: JWKS_OPTIONS,
    jwt: { issuer: env.ISSUER },
    // Session JWTs are not part of this provider's surface.
    disableSettingJwtHeader: true,
  };

  // Hooks need the auth context, which only exists once betterAuth() returns.
  const adapter = async (): Promise<Db> => (await auth.$context).adapter;
  // This issuer's own keys, for checking a token presented back to it (the MCP gateway's exchange, mcp.ts).
  const localJwks = async (): Promise<JWTVerifyGetKey> => createLocalJWKSet((await auth.api.getJwks()) as unknown as JSONWebKeySet);

  /** org claim for the token's consent reference (the org chosen at authorize). */
  async function orgClaimFor(input: OAuthClaimExtensionInput) {
    if (!input.user) return {};
    // Products link accounts by verified email, so an unverified address never gets a token.
    if (!input.user.emailVerified) {
      throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "email address not verified" });
    }
    if (!input.referenceId) {
      throw new APIError("BAD_REQUEST", { error: "invalid_request", error_description: "no organization selected" });
    }
    const org = await findOrgClaim(input.ctx.context.adapter, input.referenceId, input.user.id);
    if (!org) throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "not a member of the organization" });
    // The membership's version, so a product can tell this token from one minted before a later change.
    const membershipVersion = await currentMembershipVersion(security.db, org.id, input.user.id);
    // Their teams, read after the version (ADR 0042): never older than the version they are stamped with.
    const teams = await teamsOfMember(security.db, org.id, input.user.id);
    return { org: { ...org, ...(membershipVersion === undefined ? {} : { membershipVersion }), ...(teams.length ? { teams } : {}) } };
  }

  // A consent about to be revoked, from the before hook (which still sees it) to the after hook.
  const revokedConsents = new Map<string, { userId: string; clientId: string; referenceId: string | null }>();

  const admetos = {
    id: "admetos",
    hooks: {
      before: [
        {
          // Revoking a consent over JSON: remember which grant it was, for the after hook.
          matcher: (ctx) => ctx.path === "/oauth2/delete-consent",
          handler: createAuthMiddleware(async (ctx) => {
            const id = (ctx.body as { id?: unknown } | undefined)?.id;
            if (typeof id !== "string") return;
            const row = await ctx.context.adapter.findOne<{ id: string; userId: string; clientId: string; referenceId?: string | null }>({
              model: "oauthConsent",
              where: [{ field: "id", value: id }],
            });
            if (row) revokedConsents.set(row.id, { userId: row.userId, clientId: row.clientId, referenceId: row.referenceId ?? null });
          }),
        },
      ],
      after: [
        {
          // A revoked consent ends the app's access, not just the record of it: its refresh tokens for
          // that person in that workspace are revoked (access tokens live out their 15 minutes), and
          // the revocation is audited.
          matcher: (ctx) => ctx.path === "/oauth2/delete-consent",
          handler: createAuthMiddleware(async (ctx) => {
            const id = (ctx.body as { id?: unknown } | undefined)?.id;
            if (typeof id !== "string") return;
            const consent = revokedConsents.get(id);
            revokedConsents.delete(id);
            if (!consent || ctx.context.returned instanceof Error) return;
            const db = ctx.context.adapter;
            // Only once the plugin has actually deleted it (it refuses another person's consent).
            if (await db.findOne({ model: "oauthConsent", where: [{ field: "id", value: id }] })) return;
            const where = [
              { field: "userId", value: consent.userId },
              { field: "clientId", value: consent.clientId },
              ...(consent.referenceId ? [{ field: "referenceId", value: consent.referenceId }] : []),
            ];
            await db.updateMany({ model: "oauthRefreshToken", where: [...where, { field: "revoked", value: null }], update: { revoked: new Date() } });
            await security.audit.record({
              action: "consent.revoked",
              actorType: "user",
              actorId: consent.userId,
              organizationId: consent.referenceId,
              userId: consent.userId,
              target: consent.clientId,
              ip: ctx.request?.headers.get("cf-connecting-ip") ?? ctx.headers?.get("cf-connecting-ip") ?? null,
            });
          }),
        },
        {
          // Ending sessions, from the account page or over JSON, is audited with who did it.
          matcher: (ctx) => SESSION_REVOKES.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned;
            if (!returned || returned instanceof Error || (typeof returned === "object" && "statusCode" in returned && "status" in returned)) return;
            const session = ctx.context.session ?? (await getSessionFromCtx(ctx).catch(() => null));
            if (!session) return;
            await security.audit.record({
              action: "session.revoked",
              actorType: "user",
              actorId: session.user.id,
              userId: session.user.id,
              ip: ctx.request?.headers.get("cf-connecting-ip") ?? ctx.headers?.get("cf-connecting-ip") ?? null,
              detail: { which: SESSION_REVOKES.get(ctx.path!)! },
            });
          }),
        },
        {
          // Better Auth asks for the second factor after a password, not after an email code.
          // The same challenge applies here: no session until the authenticator or backup code.
          matcher: (ctx) => ctx.path === "/sign-in/email-otp",
          handler: createAuthMiddleware(async (ctx) => {
            const signedIn = ctx.context.newSession;
            if (!(signedIn?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled) return;
            deleteSessionCookie(ctx, true);
            await ctx.context.internalAdapter.deleteSession(signedIn!.session.token);
            ctx.context.setNewSession(null);
            return startTwoFactorChallenge(ctx, signedIn!.user.id);
          }),
        },
        {
          // Adding a member directly (the server API: an operator or an admin tool; people join by
          // invitation) is audited too. The endpoint has no HTTP path, so it is matched by its operation.
          matcher: (ctx) => (ctx as { operationId?: string }).operationId === "addOrganizationMember",
          handler: createAuthMiddleware(async (ctx) => {
            const member = ctx.context.returned as { id?: string; userId?: string; role?: string; organizationId?: string } | undefined;
            if (!member?.id || !member.organizationId || member instanceof Error || "statusCode" in member) return;
            // An admin's call carries their session; Accounts' own code carries none.
            const session = ctx.headers ? await getSessionFromCtx(ctx).catch(() => null) : null;
            const ip = ctx.headers?.get("cf-connecting-ip") ?? null;
            await security.audit.record({
              action: "member.added",
              actorType: session ? "user" : "system",
              actorId: session?.user.id ?? "accounts",
              organizationId: member.organizationId,
              userId: member.userId ?? null,
              target: member.id,
              ip,
              detail: { role: memberRoleOf(member.role) },
            });
          }),
        },
        {
          // Every path that changes a workspace or who is in it, console or JSON, is audited here, with the
          // person who did it; a member leaving or removed also loses their sessions there and is published.
          matcher: (ctx) => ORG_AUDITED.has(ctx.path ?? ""),
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned as Record<string, unknown> | undefined;
            if (!returned || returned instanceof Error || ("statusCode" in returned && "status" in returned)) return;
            // The endpoint's session is not on the hook's context; read it again from the request.
            const session = ctx.context.session ?? ctx.context.newSession ?? (await getSessionFromCtx(ctx).catch(() => null));
            const actor = session?.user.id;
            if (!actor) return;
            const ip = ctx.request?.headers.get("cf-connecting-ip") ?? ctx.headers?.get("cf-connecting-ip") ?? null;
            await orgAfter(ctx.path!, returned, actor, ip, session?.session.id);
          }),
        },
      ],
    },
    endpoints: {
      /**
       * Sign in as the account behind an address Google verified (google.ts has
       * checked the ID token; app.ts the state). Server-only: there is no HTTP
       * route, so nobody can claim an address without Google's signature.
       *
       * The account is found by its Google link, else by the address (and linked),
       * else created exactly as a code sign-in creates one: verified, without a
       * name, its personal workspace made by the user hook. An unverified account
       * with that address loses what nobody had proven (its password and sessions),
       * as on a code sign-in. With two-step verification on, the answer is the
       * challenge, not a session.
       */
      googleSignIn: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ sub: z.string().min(1), email: z.email() }) },
        async (ctx) => {
          const internal = ctx.context.internalAdapter;
          const email = ctx.body.email.toLowerCase();
          const key = { providerId: GOOGLE_PROVIDER, accountId: ctx.body.sub };
          const linked = await internal.findAccountByKey(key);
          let user = linked ? await internal.findUserById(linked.userId) : null;
          if (!user) {
            const found = (await internal.findUserByEmail(email))?.user ?? null;
            user = found && !found.emailVerified ? await revokeUnprovenAccountAccess(ctx, found.id) : found;
            if (!user) user = await internal.createUser({ email, emailVerified: true, name: "" }, { method: "oauth", oauth: { providerId: GOOGLE_PROVIDER } });
            if (linked) await internal.deleteAccount(linked.id);
            await internal.linkAccount({ ...key, userId: user.id });
          }
          if ((user as { twoFactorEnabled?: boolean }).twoFactorEnabled) return startTwoFactorChallenge(ctx, user.id);
          const session = await internal.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ user: { id: user.id, email: user.email, emailVerified: Boolean(user.emailVerified), name: user.name } });
        },
      ),
      /**
       * Erase a person (rights.ts, ADR 0020). Server-only: app.ts calls it after a fresh
       * emailed code, so there is no HTTP route that deletes an account. Runs here so that
       * ending their sessions goes through the session hook (back-channel logout). Clears
       * the caller's session cookie; refuses while they are the only owner of a workspace
       * with other members.
       */
      eraseAccount: createAuthEndpoint.serverOnly({ method: "POST", body: z.object({ userId: z.string().min(1) }) }, async (ctx) => {
        try {
          const erased = await eraseAccount(ctx, security, ctx.body.userId);
          deleteSessionCookie(ctx, true);
          return ctx.json({ erased });
        } catch (err) {
          if (err instanceof EraseBlocked) throw new APIError("CONFLICT", { message: "ERASE_BLOCKED", blockers: err.blockers });
          throw err;
        }
      }),
      /**
       * Accounts' own bus token for one workspace (outbox.ts): publish only,
       * as app `accounts`, a platform publisher. Server-only: no HTTP route.
       */
      platformBusToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ org: z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) }) }) },
        async (ctx) => {
          const payload = platformBusClaims(env.ISSUER, ctx.body.org, generateRandomString(32, "a-z", "A-Z", "0-9"));
          return ctx.json({ token: await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload }) });
        },
      ),
      /** Scoped as the signed-in person. Only the opt-in console calls this after checking membership and installation. */
      consoleAgentsToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({
          org: z.object({ id:z.string().min(1), slug:Slug, name:z.string().min(1) }),
          person: z.object({ id:z.string().min(1), role:z.enum(["owner","admin","member"]) }),
        }) },
        async (ctx) => {
          const {org,person}=ctx.body, iat=Math.floor(Date.now()/1000);
          const payload={iss:env.ISSUER,aud:appAudience(AGENT_LAYER_APP),sub:person.id,client_id:"accounts",app:"accounts",
            scope:"",org:{...org,role:person.role},iat,exp:iat+60,jti:generateRandomString(32,"a-z","A-Z","0-9")};
          return ctx.json({token:await signJWT(ctx,{options:jwtOptions,header:{typ:"at+jwt"},payload})});
        },
      ),
      /**
       * The console's own bus token (activity.ts): server-only, so there is no
       * HTTP route to it. The caller has already checked the viewer's membership.
       */
      consoleBusToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ org: z.object({ id: z.string().min(1), slug: Slug, name: z.string().min(1) }) }) },
        async (ctx) => {
          const payload = consoleBusClaims(env.ISSUER, ctx.body.org, generateRandomString(32, "a-z", "A-Z", "0-9"));
          return ctx.json({ token: await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload }) });
        },
      ),
      /**
       * The Messaging page's token for the messaging service (messaging.ts,
       * ADR 0037): the person at the page in one workspace they belong to,
       * with the internal manage scope. Server-only; the caller has already
       * checked the membership.
       */
      messagingToken: createAuthEndpoint.serverOnly(
        {
          method: "POST",
          body: z.object({
            org: z.object({ id: z.string().min(1), slug: Slug, name: z.string().min(1) }),
            person: z.object({ id: z.string().min(1), role: z.enum(["owner", "admin", "member"]) }),
          }),
        },
        async (ctx) => {
          const payload = messagingManageClaims(env.ISSUER, ctx.body.org, ctx.body.person, generateRandomString(32, "a-z", "A-Z", "0-9"));
          return ctx.json({ token: await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload }) });
        },
      ),
      /** Accounts' token for delivering lifecycle events to the messaging service. Server-only. */
      messagingLifecycleToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ org: z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) }) }) },
        async (ctx) => {
          const payload = messagingLifecycleClaims(env.ISSUER, ctx.body.org, generateRandomString(32, "a-z", "A-Z", "0-9"));
          return ctx.json({ token: await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload }) });
        },
      ),
      /**
       * The connect screen's token for the connections service (connections.ts,
       * ADR 0035): the person at the screen and their role, with the internal
       * manage scope. Server-only; the caller has already checked the membership.
       */
      connectionsToken: createAuthEndpoint.serverOnly(
        {
          method: "POST",
          body: z.object({
            org: z.object({ id: z.string().min(1), slug: Slug, name: z.string().min(1) }),
            person: z.object({ id: z.string().min(1), role: z.enum(["owner", "admin", "member"]) }),
          }),
        },
        async (ctx) => {
          const payload = connectionsManageClaims(env.ISSUER, ctx.body.org, ctx.body.person, generateRandomString(32, "a-z", "A-Z", "0-9"));
          return ctx.json({ token: await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload }) });
        },
      ),
      /** Accounts' token for delivering lifecycle events to the connections service. Server-only. */
      connectionsLifecycleToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ org: z.object({ id: z.string().min(1), slug: z.string().min(1), name: z.string().min(1) }) }) },
        async (ctx) => {
          const payload = connectionsLifecycleClaims(env.ISSUER, ctx.body.org, generateRandomString(32, "a-z", "A-Z", "0-9"));
          return ctx.json({ token: await signJWT(ctx, { options: jwtOptions, header: { typ: "at+jwt" }, payload }) });
        },
      ),
    },
    schema: {
      oauthSessionClient: {
        fields: {
          sessionId: { type: "string", required: true, index: true },
          clientId: { type: "string", required: true },
          userId: { type: "string", required: true },
          createdAt: { type: "date", required: true },
        },
      },
      // An org's grant of an app's declared scopes (installations.ts). One row per (org, app).
      appInstallation: {
        fields: {
          organizationId: { type: "string", required: true, references: { model: "organization", field: "id", onDelete: "cascade" }, index: true },
          appId: { type: "string", required: true },
          scopes: { type: "string[]", required: true },
          status: { type: "string", required: true },
          installedBy: { type: "string", required: true },
          createdAt: { type: "date", required: true },
          updatedAt: { type: "date", required: true },
          removedAt: { type: "date", required: false },
          removedBy: { type: "string", required: false },
          // Stored by the installation generation migration, including on existing rows.
          generation: { type: "number", required: false },
          // The event types granted at install (the manifest's subscribes then); null on rows from before grants were recorded.
          subscribes: { type: "string[]", required: false },
          // The manifest's tool declarations granted at install, as JSON (ADR 0026); null on rows from before pins were recorded.
          tools: { type: "string", required: false },
        },
        indexes: [{ fields: ["organizationId", "appId"], unique: true }],
      },
      // An agent Govern vouched for, bound to one org by its first agent token (agents.ts).
      agentPrincipal: {
        fields: {
          agentId: { type: "string", required: true, unique: true },
          organizationId: { type: "string", required: true, references: { model: "organization", field: "id", onDelete: "cascade" }, index: true },
          name: { type: "string", required: true },
          status: { type: "string", required: true },
          appId: { type: "string", required: true },
          createdAt: { type: "date", required: true },
          updatedAt: { type: "date", required: true },
        },
      },
    },
  } satisfies BetterAuthPlugin;

  const auth = betterAuth({
    appName: "Admetos",
    baseURL: env.ISSUER,
    basePath: "/",
    secret: env.BETTER_AUTH_SECRET,
    database: { dialect, type: "sqlite" },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      ...(deps.passwordHasher ? { password: deps.passwordHasher } : {}),
      // People sign up with an emailed code (emailOTP below); a password is something they add later.
      // A reset is by emailed code too (emailOTP's /email-otp/reset-password); there is no reset link.
      // Ending every session fires back-channel logout through the session hook.
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => {
        const context = await auth.$context;
        // Refresh tokens with offline_access outlive sessions; a reset ends them too.
        await context.adapter.updateMany({
          model: "oauthRefreshToken",
          where: [
            { field: "userId", value: user.id },
            { field: "revoked", value: null },
          ],
          update: { revoked: new Date() },
        });
        // The emailed code proves the mailbox; the plugin marks the address verified after this.
      },
    },
    // Verification is by code (emailOTP's overrideDefaultEmailVerification). Confirming an
    // address never signs anyone in: that would skip two-step verification.
    emailVerification: { sendOnSignUp: false, autoSignInAfterVerification: false },
    session: { storeSessionInDatabase: true },
    advanced: {
      // Cloudflare sets this; rate limits key on it.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      database: {
        generateId: ({ model }) => (ID_PREFIX[model] ?? "") + generateRandomString(32, "a-z", "A-Z", "0-9"),
      },
    },
    databaseHooks: {
      // Every account has a personal space, so nobody has to start a company to use an app.
      user: {
        create: {
          async after(user) {
            await createPersonalSpace((await auth.$context).adapter, user);
          },
        },
        // No picture is ever set: there is no upload, and an ID token's `picture` reaches every app.
        update: {
          async before(data) {
            if (data.image != null) throw new APIError("BAD_REQUEST", { message: "A picture cannot be set here" });
          },
        },
      },
      session: {
        create: {
          async before(session) {
            const suspended = await sql`select 1 from "platformControl" where "userId" = ${session.userId} and "action" = 'account.suspended'`.execute(security.db);
            if (suspended.rows.length) throw new APIError("FORBIDDEN", { message: "This account is unavailable" });
          },
        },
        delete: {
          async after(session, ctx) {
            if (ctx) await deliverBackchannelLogout(ctx, jwtOptions, session, deliver);
          },
        },
      },
    },
    plugins: [
      admetos,
      organization({
        creatorRole: "owner",
        // The console sends invitation mail itself (app.ts), so a failed send is reported, not swallowed.
        invitationExpiresIn: INVITATION_TTL_SECONDS,
        // An invitation is accepted by the address it was sent to, proven by verification.
        requireEmailVerificationOnInvitation: true,
        // Owners only (the plugin's default); a personal workspace is never deleted, and deleting one
        // ends every token, consent, session and installation in it first (beforeDeleteOrganization).
        disableOrganizationDeletion: false,
        organizationHooks: {
          beforeDeleteOrganization: async ({ organization: org, user }) => {
            if (isPersonal(org.metadata)) throw new APIError("BAD_REQUEST", { message: "A personal workspace cannot be deleted" });
            await endOrgAccess(org.id, user.id);
            deletedOrgs.set(org.id, { id: org.id, slug: org.slug, name: org.name });
          },
          // Joining moves the membership's version too, so a token minted after someone is invited back
          // is newer than the member.removed that ended their earlier membership.
          afterAddMember: async ({ member, organization: org }) => {
            await bumpMembershipVersion(security.db, org.id, member.userId);
          },
          afterAcceptInvitation: async ({ member, organization: org }) => {
            await bumpMembershipVersion(security.db, org.id, member.userId);
          },
          afterUpdateMemberRole: async ({ member, previousRole }) => {
            previousRoles.set(member.id, previousRole);
          },
          // Every removal path (console and JSON) ends the removed person's app access in the org, even
          // before the after hook (orgAfter) ends their sessions and publishes. Leaving has no plugin
          // hook; orgAfter handles it for both paths.
          afterRemoveMember: async ({ member, organization: org }) => {
            const context = await auth.$context;
            await revokeOrgAccess(context.adapter, org.id, member.userId);
          },
          // A personal space is one person's: nobody joins it (they create a team instead).
          beforeCreateInvitation: async ({ organization: org }) => {
            if (isPersonal(org.metadata)) throw new APIError("BAD_REQUEST", { message: "A personal workspace has no other members" });
          },
          beforeAddMember: async ({ organization: org }) => {
            if (isPersonal(org.metadata)) throw new APIError("BAD_REQUEST", { message: "A personal workspace has no other members" });
          },
          // The slug travels in every token's org claim, so it must be a contract Slug. The metadata says
          // whether a workspace is someone's personal space, which only createPersonalSpace sets.
          beforeCreateOrganization: async ({ organization: org }) => {
            if (!Slug.safeParse(org.slug).success) {
              throw new APIError("BAD_REQUEST", { message: "A handle is lowercase letters, digits and hyphens" });
            }
            if (org.metadata != null || org.logo != null) throw new APIError("BAD_REQUEST", { message: "A workspace has a name and a handle" });
          },
          // A workspace is renamed, nothing more: its handle is in every token and link already issued, and
          // its metadata is what keeps a personal space closed to other members (org.ts isPersonal).
          beforeUpdateOrganization: async ({ organization: data }) => {
            if (Object.keys(data).some((k) => k !== "name")) throw new APIError("BAD_REQUEST", { message: "Only a workspace's name can be changed" });
          },
        },
      }),
      jwt(jwtOptions),
      // Email first: one field, then a 6-digit code. A code for an unknown address
      // creates the account, verified, so the answer never says whether one existed.
      emailOTP({
        otpLength: CODE_LENGTH,
        expiresIn: CODE_TTL_SECONDS,
        allowedAttempts: CODE_ATTEMPTS,
        // Only a hash is stored; a database read does not reveal a live code.
        storeOTP: "hashed",
        overrideDefaultEmailVerification: true,
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== "sign-in" && type !== "email-verification" && type !== "forget-password") throw new APIError("BAD_REQUEST", { message: "unsupported code" });
          await deps.mailer.send(codeMail(email, otp, type));
        },
      }),
      // Optional second step: an authenticator app, with backup codes. Trust-this-device is not offered.
      twoFactor({
        issuer: "Admetos",
        // People without a password (email codes only) can still turn it on; with a password, it is asked.
        allowPasswordless: true,
        twoFactorCookieMaxAge: TWO_FACTOR_STEP_SECONDS,
      }),
      haveIBeenPwned({ enabled: deps.breachedPasswordCheck !== false, paths: PASSWORD_PATHS, customPasswordCompromisedMessage: BREACHED_PASSWORD }),
      oauthProvider((providerOptions = {
        // Plus the service scopes no manifest can request (they are not in SCOPES): the gateway's at the
        // decision point (ADR 0026) and the agent layer's at Govern (ADR 0027).
        scopes: [...ALL_SCOPES, POLICY_SCOPE, SPECIALISTS_SCOPE],
        requireOpenId: true,
        loginPage: PAGES.login,
        consentPage: PAGES.consent,
        // Unverified users stop at the code page, and new ones give their name, before any org or consent step.
        signup: {
          page: PAGES.verify,
          shouldRedirect: ({ user }) => (!user.emailVerified ? PAGES.verify : !user.name?.trim() ? PAGES.name : false),
        },
        storeTokens: { hash: (token) => storedTokenHash(token) },
        codeExpiresIn: 300,
        accessTokenExpiresIn: 900,
        // The longest-lived signed token; a rotated-out key stays published this long (keys.ts).
        idTokenExpiresIn: ID_TOKEN_TTL_SECONDS,
        m2mAccessTokenExpiresIn: MACHINE_TOKEN_TTL_SECONDS,
        // The MCP gateway's audience (ADR 0012): sign-in and a refresh token (without offline_access a
        // refresh would issue no new one) plus the scopes an installation can grant; never profile,
        // email or org:admin. The exchange narrows to one app's grant (mcp.ts).
        resources: [{ identifier: MCP_AUDIENCE, name: "Admetos MCP", allowedScopes: [...MCP_CLIENT_SCOPES] }],
        // MCP clients register themselves (RFC 7591), through app.ts, which keeps only a name and
        // redirect URIs. Whatever they ask, such a client is public, holds MCP_CLIENT_SCOPES, and is
        // linked to the gateway's audience alone; it is never first party, so consent is always shown.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultScopes: [...MCP_CLIENT_SCOPES],
        clientRegistrationDefaultResources: [MCP_AUDIENCE],
        // Products link existing accounts by verified email, and many relying
        // parties read only the ID token, so it carries the address too.
        customIdTokenClaims: ({ user, scopes }) =>
          scopes.includes("email") ? { email: user.email, email_verified: Boolean(user.emailVerified) } : {},
        // Client and resource management is operator-only. Without these the
        // plugin lets any signed-in user create clients over HTTP.
        clientPrivileges: ({ user }) => isOperator(env, user?.id),
        resourcePrivileges: ({ user }) => isOperator(env, user?.id),
        clientReference: ({ user }) => (isOperator(env, user?.id) ? OPERATOR_REFERENCE : undefined),
        // Every token names exactly one org. The selected org is the consent
        // reference, so consent is per (user, app, org) and survives refresh.
        // Someone with only their personal space is never asked.
        // Moving to another workspace in the same session: an app sends
        // `prompt=select_account` (its workspace switcher) and the person picks
        // on the same page, personal first. Nothing else asks for it.
        selectAccount: { page: PAGES.selectOrg, shouldRedirect: async () => false },
        postLogin: {
          page: PAGES.selectOrg,
          shouldRedirect: async ({ user, session }) => !(await chosenOrg(await adapter(), session, user.id)),
          consentReferenceId: async ({ user, session }) => {
            const orgId = await chosenOrg(await adapter(), session, user.id);
            if (!orgId) throw new APIError("BAD_REQUEST", { error: "invalid_request", error_description: "no organization selected" });
            return orgId;
          },
        },
        extensions: [
          // MCP clients that name themselves by a metadata document's URL (cimd.ts, ADR 0058).
          { clientDiscovery: clientMetadataDiscovery(security.db, deps.clientMetadataFetcher ?? defaultClientMetadataFetcher(), () => providerOptions) },
          {
            // Agent tokens: Govern asks, Accounts signs (agents.ts, ADR 0011).
            grants: {
              [AGENT_TOKEN_GRANT]: agentTokenGrant(jwtOptions),
              // The MCP gateway trades a gateway token for one app's (mcp.ts, ADR 0012).
              [TOKEN_EXCHANGE_GRANT]: tokenExchangeGrant(jwtOptions, localJwks, security.audit, async (orgId, userId) => {
                const membershipVersion = await currentMembershipVersion(security.db, orgId, userId);
                const teams = await teamsOfMember(security.db, orgId, userId);
                return { ...(membershipVersion === undefined ? {} : { membershipVersion }), teams };
              }, keyCheck),
              // ...and trades a person's MCP access key for a gateway token (access-keys.ts, ADR 0059).
              [MCP_ACCESS_KEY_GRANT]: accessKeyGrant(jwtOptions, security.db, security.audit),
            },
            claims: {
              accessToken: async (input) => {
                await recordSessionClient(input);
                // The app the token was issued to, by manifest id: resource servers
                // shared across apps (the event bus) know apps by it, not by client id.
                const app = clientAppMetadata(input.client.metadata)?.appId;
                // A product link for attachments grants no access as a person or at a second audience.
                // Drive's own clients and the independent gateway exchange retain their usual grants.
                if (app !== DRIVE_APP && input.resources?.includes(DRIVE_AUDIENCE)) {
                  if (!app || input.grantType !== "client_credentials" || input.resources.length !== 1) {
                    throw new APIError("BAD_REQUEST", { error: "invalid_target", error_description: "attachment space requires one machine audience" });
                  }
                  if (input.scopes.length !== 1 || input.scopes[0] !== DRIVE_APP_SCOPE) {
                    throw new APIError("BAD_REQUEST", { error: "invalid_scope", error_description: "request drive:app alone" });
                  }
                }
                // A machine token: no user; the org is the installation's (checked after client authentication).
                if (input.grantType === "client_credentials") {
                  // The gateway's service token at the policy decision point names no org (bus.ts machineGrant, ADR 0026).
                  if (app === MCP_GATEWAY_APP && input.scopes.length === 1 && input.scopes[0] === POLICY_SCOPE) return { app };
                  // So does the agent layer's at Govern (bus.ts machineGrant, ADR 0027).
                  if (app === AGENT_LAYER_APP && input.scopes.length === 1 && input.scopes[0] === SPECIALISTS_SCOPE) return { app };
                  const org = await machineOrgClaim(input.ctx.context.adapter, input.ctx.body, input.client, input.scopes);
                  return { org, app };
                }
                return { ...(await orgClaimFor(input)), ...(app ? { app } : {}) };
              },
              idToken: async (input) => {
                await recordSessionClient(input);
                return orgClaimFor(input);
              },
            },
          },
        ],
        advertisedMetadata: {
          claims_supported: ["sub", "iss", "aud", "exp", "iat", "sid", "scope", "azp", "nonce", "email", "email_verified", "name", "picture", "org", "app", "agent"],
        },
      })),
      deviceAuthorizationPlugin(),
    ],
  });

  /** End a member's sessions that are in the org, through the session hook (back-channel logout). `keep` stays. */
  async function endSessionsIn(orgId: string, userId: string | undefined, keep?: string): Promise<void> {
    const context = await auth.$context;
    const where = [{ field: "activeOrganizationId", value: orgId }, ...(userId ? [{ field: "userId", value: userId }] : [])];
    const sessions = await context.adapter.findMany<{ id: string; token: string }>({ model: "session", where });
    for (const s of sessions) if (s.id !== keep) await context.internalAdapter.deleteSession(s.token);
  }

  /**
   * Before a workspace is deleted: every refresh token, consent and installation in it ends, and so
   * does every session in it but the deleting owner's (the plugin moves theirs out of it).
   * Installations and agent principals are deleted here rather than left to the foreign keys'
   * cascade, so the same happens wherever foreign keys are not enforced.
   */
  async function endOrgAccess(orgId: string, owner: string): Promise<void> {
    const db = (await auth.$context).adapter;
    await db.updateMany({ model: "oauthRefreshToken", where: [{ field: "referenceId", value: orgId }, { field: "revoked", value: null }], update: { revoked: new Date() } });
    await db.deleteMany({ model: "oauthConsent", where: [{ field: "referenceId", value: orgId }] });
    await db.deleteMany({ model: "appInstallation", where: [{ field: "organizationId", value: orgId }] });
    await db.deleteMany({ model: "agentPrincipal", where: [{ field: "organizationId", value: orgId }] });
    await deleteOrgTeams(security.db, orgId);
    const sessions = await db.findMany<{ token: string; userId: string }>({ model: "session", where: [{ field: "activeOrganizationId", value: orgId }] });
    const internal = (await auth.$context).internalAdapter;
    for (const s of sessions) if (s.userId !== owner) await internal.deleteSession(s.token);
  }

  async function orgOf(orgId: string): Promise<{ id: string; slug: string; name: string } | undefined> {
    const db = (await auth.$context).adapter;
    return (await db.findOne<{ id: string; slug: string; name: string }>({ model: "organization", where: [{ field: "id", value: orgId }] })) ?? undefined;
  }

  async function orgAfter(path: string, returned: Record<string, unknown>, actor: string, ip: string | null, currentSession?: string): Promise<void> {
    if (path === "/organization/remove-member" || path === "/organization/leave") {
      const member = (path === "/organization/remove-member" ? returned.member : returned) as { id: string; userId: string; role: string; organizationId: string } | undefined;
      if (!member?.organizationId) return;
      const org = await orgOf(member.organizationId);
      if (!org) return;
      const left = path === "/organization/leave";
      await revokeOrgAccess((await auth.$context).adapter, org.id, member.userId);
      await endSessionsIn(org.id, member.userId, left ? currentSession : undefined);
      await recordMemberGone(security, org, member, left ? "left" : "removed", actor, ip);
      return;
    }
    if (path === "/organization/update-member-role") {
      const member = returned as { id: string; userId: string; role: string; organizationId: string };
      const previous = previousRoles.get(member.id);
      previousRoles.delete(member.id);
      const org = member.organizationId ? await orgOf(member.organizationId) : undefined;
      if (org && previous !== undefined) await recordRoleChanged(security, org, member, previous, actor, ip);
      return;
    }
    if (path === "/organization/delete") {
      const id = typeof returned.id === "string" ? returned.id : undefined;
      const org = id ? deletedOrgs.get(id) : undefined;
      if (!org) return;
      deletedOrgs.delete(org.id);
      await security.outbox.enqueue(org, ACCOUNTS_EVENT_TYPES.organizationDeleted, accountsUrn("organization", org.id), { org: org.id, by: actor });
      await security.audit.record({ action: "organization.deleted", actorType: "user", actorId: actor, organizationId: org.id, target: org.id, ip, detail: { slug: org.slug } });
      return;
    }
    if (path === "/organization/invite-member") {
      const inv = returned as { id?: string; organizationId?: string; role?: string };
      if (inv.organizationId) await security.audit.record({ action: "member.invited", actorType: "user", actorId: actor, organizationId: inv.organizationId, target: inv.id ?? null, ip, detail: { role: inv.role ?? "member" } });
      return;
    }
    if (path === "/organization/accept-invitation") {
      const member = returned.member as { id: string; userId: string; role: string; organizationId: string } | undefined;
      if (member) await security.audit.record({ action: "member.joined", actorType: "user", actorId: actor, organizationId: member.organizationId, userId: member.userId, target: member.id, ip, detail: { role: member.role } });
      return;
    }
    if (path === "/organization/create") {
      const id = typeof returned.id === "string" ? returned.id : undefined;
      if (id) await security.audit.record({ action: "organization.created", actorType: "user", actorId: actor, organizationId: id, target: id, ip });
      return;
    }
    if (path === "/organization/update") {
      const id = typeof returned.id === "string" ? returned.id : undefined;
      if (id) await security.audit.record({ action: "organization.renamed", actorType: "user", actorId: actor, organizationId: id, target: id, ip });
    }
  }

  /**
   * Send the back-channel logouts for sessions ended outside a request to
   * Better Auth (its delete hook only fires with one): retiring a signing key.
   * A few queries for the whole set, whatever its size (backchannel.ts).
   */
  async function endSessions(sessions: { id: string; userId: string }[]): Promise<void> {
    const context = await auth.$context;
    await deliverBackchannelLogouts({ context } as unknown as GenericEndpointContext, jwtOptions, sessions, deliver);
  }

  return Object.assign(auth, { security, endSessions, accessKeyCheck: keyCheck });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * The second step instead of a session: a challenge Better Auth's two-factor
 * routes accept (its identifier in the signed `two_factor` cookie), for the
 * authenticator or a backup code. Every first factor that can sign in ends
 * here when two-step verification is on.
 */
async function startTwoFactorChallenge(ctx: GenericEndpointContext, userId: string) {
  const expiresAt = new Date(Date.now() + TWO_FACTOR_STEP_SECONDS * 1000);
  const identifier = `2fa-${generateRandomString(20)}`;
  await ctx.context.internalAdapter.createVerificationValue({ value: userId, identifier, expiresAt });
  await ctx.context.internalAdapter.createVerificationValue({ value: "0", identifier: `2fa-attempts-${identifier}`, expiresAt });
  const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE, { maxAge: TWO_FACTOR_STEP_SECONDS });
  await ctx.setSignedCookie(cookie.name, identifier, ctx.context.secret, cookie.attributes);
  return ctx.json({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
}

/** The org a token is for: the session's active org if the user is still in it, else their only org. */
async function chosenOrg(db: Db, session: Record<string, unknown>, userId: string): Promise<string | undefined> {
  const orgId = activeOrgId(session);
  if (orgId && (await findOrgClaim(db, orgId, userId))) return orgId;
  return soleOrgId(db, userId);
}
