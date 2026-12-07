import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { generateRandomString } from "better-auth/crypto";
import { clientAppMetadata } from "./apps.js";
import { jwt, organization, signJWT, type JwtOptions } from "better-auth/plugins";
import { z } from "zod";
import { oauthProvider, type OAuthClaimExtensionInput } from "@better-auth/oauth-provider";
import type { Dialect } from "kysely";
import { createLocalJWKSet, type JSONWebKeySet, type JWTVerifyGetKey } from "jose";
import { AGENT_TOKEN_GRANT, MCP_AUDIENCE, MCP_CLIENT_SCOPES, SCOPES, Slug, TOKEN_EXCHANGE_GRANT, type Scope } from "@admetos/contracts";
import { consoleBusClaims } from "./activity.js";
import { agentTokenGrant } from "./agents.js";
import { tokenExchangeGrant } from "./mcp.js";
import { deliverBackchannelLogout, recordSessionClient, type LogoutDelivery, defaultLogoutDelivery } from "./backchannel.js";
import { deviceAuthorizationPlugin } from "./device.js";
import { INVITATION_TTL_SECONDS, resetPasswordMail, verificationMail, type Mailer } from "./mailer.js";
import { machineOrgClaim } from "./installations.js";
import { revokeOrgAccess } from "./members.js";
import { activeOrgId, findOrgClaim, type Db } from "./org.js";

export interface AuthEnv {
  /** Public issuer URL, e.g. https://accounts.admetos.com. Also the base URL. */
  ISSUER: string;
  /** Cookie/state signing and key encryption secret. Secret binding, never a var. */
  BETTER_AUTH_SECRET: string;
  /** Comma-separated user ids allowed to register and manage OAuth clients. */
  OPERATOR_USER_IDS?: string;
}

/** Email verification and password reset links stay valid this long (seconds). */
export const EMAIL_LINK_TTL_SECONDS = 3600;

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
  /** Verification and password-reset mail. */
  mailer: Mailer;
}

export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];

/** Machine tokens (client credentials) live this long. Removing an installation does not reach issued ones, so keep it short. */
export const MACHINE_TOKEN_TTL_SECONDS = 300;

export const PAGES = { login: "/login", consent: "/consent", selectOrg: "/select-org", verify: "/verify" } as const;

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

export function createAuth(env: AuthEnv, deps: AuthDeps) {
  const deliver = deps.deliverLogout ?? defaultLogoutDelivery;
  const jwtOptions: JwtOptions = {
    jwks: { keyPairConfig: { alg: "ES256" }, jwksPath: "/.well-known/jwks.json" },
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
    return { org };
  }

  const admetos = {
    id: "admetos",
    endpoints: {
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
    database: { dialect: deps.dialect, type: "sqlite" },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      resetPasswordTokenExpiresIn: EMAIL_LINK_TTL_SECONDS,
      // Ending every session fires back-channel logout through the session hook.
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => deps.mailer.send(resetPasswordMail(user.email, url)),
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
        // Following the emailed link proves the mailbox, same as verification.
        if (!user.emailVerified) await context.internalAdapter.updateUser(user.id, { emailVerified: true });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      expiresIn: EMAIL_LINK_TTL_SECONDS,
      sendVerificationEmail: async ({ user, url }) => deps.mailer.send(verificationMail(user.email, url)),
    },
    session: { storeSessionInDatabase: true },
    advanced: {
      // Cloudflare sets this; rate limits key on it.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      database: {
        generateId: ({ model }) => (ID_PREFIX[model] ?? "") + generateRandomString(32, "a-z", "A-Z", "0-9"),
      },
    },
    databaseHooks: {
      session: {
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
        // Deleting an org would leave installations, consents and refresh tokens behind. Off until a real delete exists.
        disableOrganizationDeletion: true,
        organizationHooks: {
          // Every removal path (console and JSON) ends the removed person's app access in the org.
          // Leaving has no hook in the plugin; app.ts handles both leave paths.
          afterRemoveMember: async ({ member, organization: org }) => {
            const context = await auth.$context;
            await revokeOrgAccess(context.adapter, org.id, member.userId);
          },
          // The slug travels in every token's org claim, so it must be a contract Slug.
          beforeCreateOrganization: async ({ organization: org }) => {
            if (!Slug.safeParse(org.slug).success) {
              throw new APIError("BAD_REQUEST", { message: "slug must be lowercase letters, digits and hyphens" });
            }
          },
        },
      }),
      jwt(jwtOptions),
      oauthProvider({
        scopes: ALL_SCOPES,
        requireOpenId: true,
        loginPage: PAGES.login,
        consentPage: PAGES.consent,
        // Unverified users stop at "check your email" before any org or consent step.
        signup: {
          page: PAGES.verify,
          shouldRedirect: ({ user }) => (user.emailVerified ? false : PAGES.verify),
        },
        storeTokens: { hash: (token) => storedTokenHash(token) },
        codeExpiresIn: 300,
        accessTokenExpiresIn: 900,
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
        postLogin: {
          page: PAGES.selectOrg,
          shouldRedirect: async ({ user, session }) => !(await activeMembership(await adapter(), session, user.id)),
          consentReferenceId: async ({ user, session }) => {
            const orgId = await activeMembership(await adapter(), session, user.id);
            if (!orgId) throw new APIError("BAD_REQUEST", { error: "invalid_request", error_description: "no organization selected" });
            return orgId;
          },
        },
        extensions: [
          {
            // Agent tokens: Govern asks, Accounts signs (agents.ts, ADR 0011).
            grants: {
              [AGENT_TOKEN_GRANT]: agentTokenGrant(jwtOptions),
              // The MCP gateway trades a gateway token for one app's (mcp.ts, ADR 0012).
              [TOKEN_EXCHANGE_GRANT]: tokenExchangeGrant(jwtOptions, localJwks),
            },
            claims: {
              accessToken: async (input) => {
                await recordSessionClient(input);
                // The app the token was issued to, by manifest id: resource servers
                // shared across apps (the event bus) know apps by it, not by client id.
                const app = clientAppMetadata(input.client.metadata)?.appId;
                // A machine token: no user; the org is the installation's (checked after client authentication).
                if (input.grantType === "client_credentials") {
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
      }),
      deviceAuthorizationPlugin(),
    ],
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;

/** The session's active org id, if the user is still a member of it. */
async function activeMembership(db: Db, session: Record<string, unknown>, userId: string): Promise<string | undefined> {
  const orgId = activeOrgId(session);
  if (!orgId) return undefined;
  return (await findOrgClaim(db, orgId, userId)) ? orgId : undefined;
}
