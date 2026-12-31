import type { AppManifest, IdTokenClaims, AccessTokenClaims, Scope } from "@admetos/contracts";
import type { AdmetosAuthOptions } from "./auth.js";
import type { AtomicStore, StoreReader } from "./storage.js";
import type { ClientOptions } from "./transport.js";
import { authorization } from "./signin-flow.js";

export interface SignInOptions extends Pick<AdmetosAuthOptions, "issuer" | "jwks">,
    Pick<ClientOptions, "fetch" | "timeoutMs" | "onRequest"> {
  manifest: AppManifest;
  clientId: string;
  clientSecret: string;
  /** An exact, registered HTTPS callback without query or fragment. */
  redirectUri: string;
  /** Defaults to openid alone. Ask for offline_access only with secure refresh token storage. */
  scopes?: readonly Scope[];
  /** Server-side pending logins, including the single-use PKCE verifier. */
  store: AtomicStore;
  ttlMs?: number;
}

export interface SignInStart {
  prompt?: "login" | "consent" | "select_account" | "none";
  /** An authorization hint alone does not constrain which workspace returns. */
  orgHint?: string;
  /** If set, require this exact workspace on return. */
  expectedOrgId?: string;
}

export interface SignedIn {
  readonly identity: IdTokenClaims;
  readonly access: AccessTokenClaims;
  /** Keep these on the server. They are excluded from object spreads and JSON. */
  credentials(): { accessToken: string; refreshToken?: string };
}

/**
 * Confidential server-side authorization code flow with PKCE, OIDC nonce,
 * issuer, audience, workspace and browser binding. The app owns the subsequent
 * session and its revocation. Do not serve pending logins from an eventual cache.
 */
export function signIn(options: SignInOptions) {
  const { store } = options;
  const { clearExpired, ...flow } = authorization(options, () => store);
  return {
    begin: flow.begin, finish: flow.finish,
    nextExpiry: (tx: StoreReader) => flow.nextExpiry(tx),
    clearExpired: (limit = 100) => store.transaction(tx => clearExpired(tx, limit)),
    clearCookie: flow.clearCookie, forget: flow.forget, verifyLogoutToken: flow.verifyLogoutToken,
  };
}
