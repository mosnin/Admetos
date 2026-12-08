import type { GenericEndpointContext } from "better-auth";
import { generateRandomString } from "better-auth/crypto";
import { signJWT, type JwtOptions } from "better-auth/plugins";
import type { OAuthClaimExtensionInput } from "@better-auth/oauth-provider";
import { checkResolvedEndpoint, checkWebhookEndpoint, dohResolver, type Resolver } from "@admetos/sdk/ssrf";
import { clientAppMetadata } from "./apps.js";

/**
 * OIDC Back-Channel Logout 1.0, owned here rather than by the provider plugin:
 * the plugin only notifies clients holding stored (opaque or refresh) tokens,
 * and this provider issues JWT access tokens, which are never stored. So every
 * token issuance records (session, client), and ending the session notifies
 * each recorded client that registered a back-channel logout URI.
 */

export const BACKCHANNEL_LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout";
const LOGOUT_TOKEN_TTL_SECONDS = 120;
const DELIVERY_TIMEOUT_MS = 5000;

/** Delivers one logout token. Best-effort: must not throw for an unreachable RP. */
export type LogoutDelivery = (uri: string, logoutToken: string) => Promise<void>;

/**
 * Delivery that only ever reaches a public address. The URI is the app's own
 * (from its manifest), but it is fetched by Accounts on its own network, so it
 * is checked as the bus checks a webhook endpoint (ADR 0028): https, no
 * credentials, a public name or address, and every address the name resolves
 * to public, at every delivery, so a name that later rebinds is caught. No
 * redirects are followed. A refused URI is skipped silently: logout is
 * best-effort, and the session has ended here either way.
 */
export function guardedLogoutDelivery(resolve: Resolver, post: LogoutDelivery = postLogoutToken): LogoutDelivery {
  return async (uri, logoutToken) => {
    try {
      const fixed = checkWebhookEndpoint(uri);
      if (!fixed.ok) return;
      if (!(await checkResolvedEndpoint(fixed.url, resolve)).ok) return;
      await post(fixed.url.toString(), logoutToken);
    } catch {
      // Never let one app's endpoint break ending a session.
    }
  };
}

const postLogoutToken: LogoutDelivery = async (uri, logoutToken) => {
  try {
    await fetch(uri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ logout_token: logoutToken }),
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      redirect: "manual",
    });
  } catch {
    // The spec says not to retransmit; an RP that missed it sees the session expire.
  }
};

const workerFetch: typeof fetch = (input, init) => fetch(input, init);
export const defaultLogoutDelivery: LogoutDelivery = guardedLogoutDelivery(dohResolver(workerFetch));

interface SessionClientRow {
  id: string;
  sessionId: string;
  clientId: string;
  userId: string;
}

/** Remember that `client` received tokens in this session. Idempotent. */
export async function recordSessionClient(input: OAuthClaimExtensionInput): Promise<void> {
  if (!input.sessionId || !input.user || !input.grantType) return;
  const db = input.ctx.context.adapter;
  const where = [
    { field: "sessionId", value: input.sessionId },
    { field: "clientId", value: input.client.clientId },
  ];
  if (await db.findOne<SessionClientRow>({ model: "oauthSessionClient", where })) return;
  await db.create({
    model: "oauthSessionClient",
    data: { sessionId: input.sessionId, clientId: input.client.clientId, userId: input.user.id, createdAt: new Date() },
  });
}

/** Sign and send a logout token to every client that had tokens in the ended session. */
export async function deliverBackchannelLogout(
  ctx: GenericEndpointContext,
  jwtOptions: JwtOptions,
  session: { id: string; userId: string },
  deliver: LogoutDelivery,
): Promise<void> {
  const db = ctx.context.adapter;
  const where = [{ field: "sessionId", value: session.id }];
  const rows = await db.findMany<SessionClientRow>({ model: "oauthSessionClient", where });
  if (!rows.length) return;
  await db.deleteMany({ model: "oauthSessionClient", where });

  const clients = await db.findMany<{ clientId: string; disabled?: boolean | null; metadata?: unknown }>({
    model: "oauthClient",
    where: [{ field: "clientId", operator: "in", value: [...new Set(rows.map((r) => r.clientId))] }],
  });
  const iat = Math.floor(Date.now() / 1000);
  await Promise.allSettled(
    clients.map(async (client) => {
      const uri = clientAppMetadata(client.metadata)?.backchannelLogoutUri;
      if (!uri || client.disabled) return;
      const token = await signJWT(ctx, {
        options: jwtOptions,
        header: { typ: "logout+jwt" },
        payload: {
          iss: jwtOptions.jwt?.issuer,
          aud: client.clientId,
          sub: session.userId,
          sid: session.id,
          iat,
          exp: iat + LOGOUT_TOKEN_TTL_SECONDS,
          jti: generateRandomString(32, "a-z", "A-Z", "0-9"),
          events: { [BACKCHANNEL_LOGOUT_EVENT]: {} },
        },
      });
      await deliver(uri, token);
    }),
  );
}
