import type { DBAdapter } from "better-auth";
import { APIError } from "better-auth/api";
import { DEVICE_CODE_GRANT_TYPE, oauthDeviceAuthorization, type OAuthExtensionGrantHandler } from "@better-auth/oauth-provider";

/**
 * RFC 8628 device authorization grant. Better Auth's device-authorization
 * plugin owns the codes and the polling state machine; the OAuth provider's
 * `oauthDeviceAuthorization` bridge issues tokens through the same path as the
 * authorization-code grant (ES256 JWT access token, audience-bound, ID token,
 * rotating refresh token). What the bridge lacks is the org: it issues without
 * a consent reference, and the org claim is that reference. So the org the
 * user picks on /device is bound to the device code before it is approved,
 * and the token-endpoint handler passes it as `referenceId`, which also
 * stores it on the refresh token so refreshes keep the same org.
 */

type Store = Pick<DBAdapter, "findOne" | "create" | "update" | "delete">;

export const DEVICE_CODE_TTL = "10m";
export const DEVICE_POLL_INTERVAL = "5s";

export interface DeviceCodeRow {
  id: string;
  deviceCode: string;
  userCode: string;
  userId?: string | null;
  expiresAt: Date | string;
  status: "pending" | "approved" | "denied";
  clientId?: string | null;
  oauthClientId?: string | null;
  scope?: string | null;
  resources?: string[] | null;
}

const orgKey = (deviceCodeId: string) => `device-org:${deviceCodeId}`;

/** Same normalization as the plugin's default alphabet: case and separators do not matter. */
export function normalizeUserCode(input: string): string {
  return input.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

/** A device request that can still be approved or denied. */
export async function findPendingDeviceCode(db: Store, userCode: string): Promise<DeviceCodeRow | undefined> {
  const code = normalizeUserCode(userCode);
  if (!code) return undefined;
  const row = await db.findOne<DeviceCodeRow>({ model: "deviceCode", where: [{ field: "userCode", value: code }] });
  if (!row || row.status !== "pending" || new Date(row.expiresAt) <= new Date() || !row.oauthClientId) return undefined;
  return row;
}

/**
 * Approve: record the org first, then flip the status, so a poll that sees
 * "approved" always finds the org. Only a pending row changes.
 */
export async function approveDeviceCode(db: Store, row: DeviceCodeRow, userId: string, orgId: string): Promise<boolean> {
  const now = new Date();
  const existing = await db.findOne<{ id: string }>({ model: "verification", where: [{ field: "identifier", value: orgKey(row.id) }] });
  if (existing) await db.delete({ model: "verification", where: [{ field: "id", value: existing.id }] });
  await db.create({
    model: "verification",
    data: { identifier: orgKey(row.id), value: orgId, expiresAt: new Date(row.expiresAt), createdAt: now, updatedAt: now },
  });
  const updated = await db.update({
    model: "deviceCode",
    where: [
      { field: "id", value: row.id },
      { field: "status", value: "pending" },
    ],
    update: { status: "approved", userId },
  });
  return Boolean(updated);
}

export async function denyDeviceCode(db: Store, row: DeviceCodeRow, userId: string): Promise<void> {
  await db.update({
    model: "deviceCode",
    where: [
      { field: "id", value: row.id },
      { field: "status", value: "pending" },
    ],
    update: { status: "denied", userId },
  });
}

/** The provider's device plugin, with the token handler carrying the chosen org. */
export function deviceAuthorizationPlugin() {
  const plugin = oauthDeviceAuthorization({ expiresIn: DEVICE_CODE_TTL, interval: DEVICE_POLL_INTERVAL, verificationUri: "/device" });
  // The bridge registers this same grant object with the provider at init, so
  // replacing its handler here is what the token endpoint dispatches to.
  const grants = (plugin.options as unknown as { grant: { grants: Record<string, OAuthExtensionGrantHandler> } }).grant.grants;
  const exchange = grants[DEVICE_CODE_GRANT_TYPE];
  if (!exchange) throw new Error("device authorization bridge has no device_code grant");
  grants[DEVICE_CODE_GRANT_TYPE] = async (input) => {
    const db = input.ctx.context.adapter;
    const deviceCode = (input.ctx.body as { device_code?: unknown } | undefined)?.device_code;
    // The row is consumed during redemption, so remember its id now.
    const row = typeof deviceCode === "string" ? await db.findOne<DeviceCodeRow>({ model: "deviceCode", where: [{ field: "deviceCode", value: deviceCode }] }) : null;
    return exchange({
      ...input,
      provider: {
        ...input.provider,
        issueTokens: async (params) => {
          const bound = row ? await db.findOne<{ id: string; value: string }>({ model: "verification", where: [{ field: "identifier", value: orgKey(row.id) }] }) : null;
          if (!bound) throw new APIError("BAD_REQUEST", { error: "invalid_grant", error_description: "no organization selected" });
          await db.delete({ model: "verification", where: [{ field: "id", value: bound.id }] });
          return input.provider.issueTokens({ ...params, referenceId: bound.value });
        },
      },
    });
  };
  return plugin;
}
