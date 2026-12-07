import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import { generateRandomString } from "better-auth/crypto";
import { jwt, organization, type JwtOptions } from "better-auth/plugins";
import { oauthProvider, type OAuthClaimExtensionInput } from "@better-auth/oauth-provider";
import type { Dialect } from "kysely";
import { SCOPES, Slug, type Scope } from "@admetos/contracts";
import { deliverBackchannelLogout, recordSessionClient, type LogoutDelivery, defaultLogoutDelivery } from "./backchannel.js";
import { activeOrgId, findOrgClaim, type Db } from "./org.js";

export interface AuthEnv {
  /** Public issuer URL, e.g. https://accounts.admetos.com. Also the base URL. */
  ISSUER: string;
  /** Cookie/state signing and key encryption secret. Secret binding, never a var. */
  BETTER_AUTH_SECRET: string;
  /** Comma-separated user ids allowed to register and manage OAuth clients. */
  OPERATOR_USER_IDS?: string;
}

/** Platform operators: the only principals that may create or change OAuth clients. */
export function isOperator(env: AuthEnv, userId: string | undefined): boolean {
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
}

export const ALL_SCOPES = Object.keys(SCOPES) as Scope[];

export const PAGES = { login: "/login", consent: "/consent", selectOrg: "/select-org" } as const;

const ID_PREFIX: Record<string, string> = { user: "usr_", organization: "org_", member: "mem_", session: "ses_" };

export function createAuth(env: AuthEnv, deps: AuthDeps) {
  const deliver = deps.deliverLogout ?? defaultLogoutDelivery;
  const jwtOptions: JwtOptions = {
    jwks: { keyPairConfig: { alg: "EdDSA", crv: "Ed25519" }, jwksPath: "/.well-known/jwks.json" },
    jwt: { issuer: env.ISSUER },
    // Session JWTs are not part of this provider's surface.
    disableSettingJwtHeader: true,
  };

  // Hooks need the auth context, which only exists once betterAuth() returns.
  const adapter = async (): Promise<Db> => (await auth.$context).adapter;

  /** org claim for the token's consent reference (the org chosen at authorize). */
  async function orgClaimFor(input: OAuthClaimExtensionInput) {
    if (!input.user) return {};
    if (!input.referenceId) {
      throw new APIError("BAD_REQUEST", { error: "invalid_request", error_description: "no organization selected" });
    }
    const org = await findOrgClaim(input.ctx.context.adapter, input.referenceId, input.user.id);
    if (!org) throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "not a member of the organization" });
    return { org };
  }

  const admetos = {
    id: "admetos",
    schema: {
      oauthSessionClient: {
        fields: {
          sessionId: { type: "string", required: true, index: true },
          clientId: { type: "string", required: true },
          userId: { type: "string", required: true },
          createdAt: { type: "date", required: true },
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
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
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
        organizationHooks: {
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
        codeExpiresIn: 300,
        accessTokenExpiresIn: 900,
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
            claims: {
              accessToken: async (input) => {
                await recordSessionClient(input);
                return orgClaimFor(input);
              },
              idToken: async (input) => {
                await recordSessionClient(input);
                return orgClaimFor(input);
              },
            },
          },
        ],
        advertisedMetadata: {
          claims_supported: ["sub", "iss", "aud", "exp", "iat", "sid", "scope", "azp", "email", "email_verified", "name", "picture", "org"],
        },
      }),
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
