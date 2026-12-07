import { z } from "zod";
import { Slug } from "./ids.js";

export const ADMETOS_ISSUER = "https://accounts.admetos.com";

/** A person's role in an org. */
export const MemberRole = z.enum(["owner", "admin", "member"]);
export type MemberRole = z.infer<typeof MemberRole>;

/**
 * The role of an app's machine token (client credentials, from an
 * installation): never a person's role, so it grants nothing a role check
 * grants. Check roles positively (`role === "admin"`), never by exclusion.
 */
export const APP_ROLE = "app";

/** The org a token acts within. Every token is scoped to exactly one org. */
export const OrgClaim = z.object({
  id: z.string().min(1),
  slug: Slug,
  name: z.string().min(1).max(200),
  role: z.enum([...MemberRole.options, APP_ROLE]),
});
export type OrgClaim = z.infer<typeof OrgClaim>;

/**
 * RFC 8693 actor claim. Present when an agent acts: `sub` stays the
 * accountable principal (the user or org that delegated) and `act.sub` is the
 * agent. Nested `act` records a delegation chain, outermost = most recent.
 */
export type ActClaim = { sub: string; act?: ActClaim };
export const ActClaim: z.ZodType<ActClaim> = z.lazy(() =>
  z.object({ sub: z.string().min(1), act: ActClaim.optional() }),
);

/** Access token claims (RFC 9068 `at+jwt`), as every Admetos resource server reads them. */
export const AccessTokenClaims = z.object({
  iss: z.string().url(),
  sub: z.string().min(1),
  aud: z.union([z.string(), z.array(z.string()).min(1)]),
  exp: z.number().int(),
  iat: z.number().int(),
  jti: z.string().min(8),
  client_id: z.string().min(1),
  /** The app the client belongs to, by manifest id. A web and a native client of one app share it; the event bus knows apps by it. */
  app: z.string().min(1).optional(),
  scope: z.string(),
  org: OrgClaim,
  act: ActClaim.optional(),
  /** Session id; back-channel logout revokes by it. */
  sid: z.string().optional(),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;

/** ID token claims beyond the OIDC core set. */
export const IdTokenClaims = z.object({
  iss: z.string().url(),
  sub: z.string().min(1),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number().int(),
  iat: z.number().int(),
  nonce: z.string().optional(),
  sid: z.string().optional(),
  email: z.string().email().optional(),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
  picture: z.string().url().optional(),
  org: OrgClaim.optional(),
});
export type IdTokenClaims = z.infer<typeof IdTokenClaims>;

/** OIDC Back-Channel Logout 1.0 logout token. */
export const LogoutTokenClaims = z.object({
  iss: z.string().url(),
  aud: z.union([z.string(), z.array(z.string())]),
  iat: z.number().int(),
  jti: z.string(),
  sid: z.string().optional(),
  sub: z.string().optional(),
  events: z.object({ "http://schemas.openid.net/event/backchannel-logout": z.object({}) }),
}).refine((v) => v.sid || v.sub, "logout token needs sid or sub");
export type LogoutTokenClaims = z.infer<typeof LogoutTokenClaims>;

/** Unified API key format: adm_<kind>_<random>. Only a SHA-256 hash is stored. */
export const API_KEY_PATTERN = /^adm_(live|test)_(org|agent|app)_[A-Za-z0-9]{32,64}$/;
