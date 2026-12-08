import type { GenericEndpointContext } from "better-auth";
import { generateRandomString } from "better-auth/crypto";
import { resolveSigningKey, signJWT, type JwtOptions } from "better-auth/plugins";
import type { OAuthClaimExtensionInput } from "@better-auth/oauth-provider";
import { dohResolver, guardedFetch, workersConnect, type PinnedFetch, type Resolver } from "@admetos/sdk/ssrf";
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
 * goes through the platform's one guard (`guardedFetch`, ADR 0028): https, no
 * credentials, every address the name resolves to public at every delivery,
 * a connection to the address checked, and no redirects. A refused URI is
 * skipped silently: logout is best-effort, and the session has ended here
 * either way. The spec says not to retransmit.
 */
export function guardedLogoutDelivery(resolve: Resolver, connect: PinnedFetch): LogoutDelivery {
  const post = guardedFetch(resolve, connect);
  return async (uri, logoutToken) => {
    try {
      const res = await post(uri, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ logout_token: logoutToken }),
        signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
      });
      await res.body?.cancel().catch(() => undefined);
    } catch {
      // Refused, unreachable or timed out: an RP that missed it sees the session expire.
    }
  };
}

const workerFetch: typeof fetch = (input, init) => fetch(input, init);
export const defaultLogoutDelivery: LogoutDelivery = guardedLogoutDelivery(dohResolver(workerFetch), workersConnect(workerFetch));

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
export function deliverBackchannelLogout(
  ctx: GenericEndpointContext,
  jwtOptions: JwtOptions,
  session: { id: string; userId: string },
  deliver: LogoutDelivery,
): Promise<void> {
  return deliverBackchannelLogouts(ctx, jwtOptions, [session], deliver);
}

/** Session-client rows read at once; more are read in further rounds. */
const ROWS_PER_READ = 100;
/** Ids in one `in (...)`: D1 binds at most 100 parameters a statement. */
const IDS_PER_STATEMENT = 50;

function inChunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += IDS_PER_STATEMENT) out.push(items.slice(i, i + IDS_PER_STATEMENT));
  return out;
}

/**
 * The same for many ended sessions at once, in a few queries whatever their
 * number (at most `IDS_PER_STATEMENT` sessions a call): read their clients,
 * delete those rows, read the clients' logout URIs, look up the signing key
 * once, then sign and send. A row is deleted before its logout goes out, so a
 * call that dies part way never sends one twice: a logout is sent at most once.
 */
export async function deliverBackchannelLogouts(
  ctx: GenericEndpointContext,
  jwtOptions: JwtOptions,
  sessions: readonly { id: string; userId: string }[],
  deliver: LogoutDelivery,
): Promise<void> {
  if (!sessions.length) return;
  if (sessions.length > IDS_PER_STATEMENT) {
    for (const chunk of inChunks(sessions)) await deliverBackchannelLogouts(ctx, jwtOptions, chunk, deliver);
    return;
  }
  const db = ctx.context.adapter;
  const userOf = new Map(sessions.map((s) => [s.id, s.userId]));
  const owed: SessionClientRow[] = [];
  for (;;) {
    const rows = await db.findMany<SessionClientRow>({
      model: "oauthSessionClient",
      where: [{ field: "sessionId", operator: "in", value: [...userOf.keys()] }],
      limit: ROWS_PER_READ,
    });
    for (const ids of inChunks(rows.map((r) => r.id))) await db.deleteMany({ model: "oauthSessionClient", where: [{ field: "id", operator: "in", value: ids }] });
    owed.push(...rows);
    if (rows.length < ROWS_PER_READ) break;
  }
  if (!owed.length) return;

  const uris = new Map<string, string>();
  for (const ids of inChunks([...new Set(owed.map((r) => r.clientId))])) {
    const clients = await db.findMany<{ clientId: string; disabled?: boolean | null; metadata?: unknown }>({
      model: "oauthClient",
      where: [{ field: "clientId", operator: "in", value: ids }],
    });
    for (const client of clients) {
      const uri = clientAppMetadata(client.metadata)?.backchannelLogoutUri;
      if (uri && !client.disabled) uris.set(client.clientId, uri);
    }
  }
  const sends = owed.filter((r) => uris.has(r.clientId));
  if (!sends.length) return;
  const resolvedKey = (await resolveSigningKey(ctx, jwtOptions)) ?? undefined;
  const iat = Math.floor(Date.now() / 1000);
  await Promise.allSettled(
    sends.map(async (row) => {
      const token = await signJWT(ctx, {
        options: jwtOptions,
        header: { typ: "logout+jwt" },
        ...(resolvedKey ? { resolvedKey } : {}),
        payload: {
          iss: jwtOptions.jwt?.issuer,
          aud: row.clientId,
          sub: userOf.get(row.sessionId) ?? row.userId,
          sid: row.sessionId,
          iat,
          exp: iat + LOGOUT_TOKEN_TTL_SECONDS,
          jti: generateRandomString(32, "a-z", "A-Z", "0-9"),
          events: { [BACKCHANNEL_LOGOUT_EVENT]: {} },
        },
      });
      await deliver(uris.get(row.clientId)!, token);
    }),
  );
}
