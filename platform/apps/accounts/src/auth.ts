import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import { deleteSessionCookie } from "better-auth/cookies";
import { generateRandomString } from "better-auth/crypto";
import { clientAppMetadata } from "./apps.js";
import { emailOTP, haveIBeenPwned, jwt, organization, signJWT, twoFactor, type JwtOptions } from "better-auth/plugins";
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
import { CODE_ATTEMPTS, CODE_LENGTH, CODE_TTL_SECONDS, INVITATION_TTL_SECONDS, codeMail, type Mailer } from "./mailer.js";
import { machineOrgClaim } from "./installations.js";
import { revokeOrgAccess } from "./members.js";
import { activeOrgId, createPersonalSpace, findOrgClaim, isPersonal, soleOrgId, type Db } from "./org.js";

export interface AuthEnv {
  /** Public issuer URL, e.g. https://accounts.admetos.org. Also the base URL. */
  ISSUER: string;
  /** Cookie/state signing and key encryption secret. Secret binding, never a var. */
  BETTER_AUTH_SECRET: string;
  /** Comma-separated user ids allowed to register and manage OAuth clients. */
  OPERATOR_USER_IDS?: string;
}

/** How long the second step of a sign-in (the authenticator code) may take (seconds). */
export const TWO_FACTOR_STEP_SECONDS = 600;

/** Better Auth's two-factor challenge cookie, named by the plugin. */
const TWO_FACTOR_COOKIE = "two_factor";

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
    hooks: {
      after: [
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
            const expiresAt = new Date(Date.now() + TWO_FACTOR_STEP_SECONDS * 1000);
            const identifier = `2fa-${generateRandomString(20)}`;
            await ctx.context.internalAdapter.createVerificationValue({ value: signedIn!.user.id, identifier, expiresAt });
            await ctx.context.internalAdapter.createVerificationValue({ value: "0", identifier: `2fa-attempts-${identifier}`, expiresAt });
            const cookie = ctx.context.createAuthCookie(TWO_FACTOR_COOKIE, { maxAge: TWO_FACTOR_STEP_SECONDS });
            await ctx.setSignedCookie(cookie.name, identifier, ctx.context.secret, cookie.attributes);
            return ctx.json({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
          }),
        },
      ],
    },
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
          // The event types granted at install (the manifest's subscribes then); null on rows from before grants were recorded.
          subscribes: { type: "string[]", required: false },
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
      },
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
          // A personal space is one person's: nobody joins it (they create a team instead).
          beforeCreateInvitation: async ({ organization: org }) => {
            if (isPersonal(org.metadata)) throw new APIError("BAD_REQUEST", { message: "A personal workspace has no other members" });
          },
          beforeAddMember: async ({ organization: org }) => {
            if (isPersonal(org.metadata)) throw new APIError("BAD_REQUEST", { message: "A personal workspace has no other members" });
          },
          // The slug travels in every token's org claim, so it must be a contract Slug.
          beforeCreateOrganization: async ({ organization: org }) => {
            if (!Slug.safeParse(org.slug).success) {
              throw new APIError("BAD_REQUEST", { message: "A handle is lowercase letters, digits and hyphens" });
            }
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
      oauthProvider({
        scopes: ALL_SCOPES,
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

/** The org a token is for: the session's active org if the user is still in it, else their only org. */
async function chosenOrg(db: Db, session: Record<string, unknown>, userId: string): Promise<string | undefined> {
  const orgId = activeOrgId(session);
  if (orgId && (await findOrgClaim(db, orgId, userId))) return orgId;
  return soleOrgId(db, userId);
}
