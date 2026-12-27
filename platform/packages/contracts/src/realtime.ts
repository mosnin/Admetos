import * as z from "zod";

/**
 * Realtime channel naming. Every channel is org-scoped so a subscribe token
 * minted for one org can never name another org's channel.
 *   org:<orgId>:events            every event the token's scopes allow
 *   org:<orgId>:app:<app>         one app's events
 *   org:<orgId>:<app>:<resource>  app-defined live surface (a doc, a run)
 */
export const CHANNEL_PATTERN = /^org:[A-Za-z0-9_-]{1,128}:[a-z0-9:_-]{1,200}$/;
export const Channel = z.string().regex(CHANNEL_PATTERN);

export function orgEventsChannel(orgId: string) {
  return `org:${orgId}:events`;
}
export function appEventsChannel(orgId: string, app: string) {
  return `org:${orgId}:app:${app}`;
}
export function channelOrg(channel: string): string {
  const parts = channel.split(":");
  if (parts[0] !== "org" || !parts[1]) throw new Error(`invalid channel: ${channel}`);
  return parts[1];
}

/** What a subscribe token grants: named channels, subscribe only, one org. */
export const SubscribeGrant = z.object({
  orgId: z.string().min(1),
  clientId: z.string().min(1).max(128),
  channels: z.array(Channel).min(1).max(20),
  ttlSeconds: z.number().int().min(60).max(3600),
});
export type SubscribeGrant = z.infer<typeof SubscribeGrant>;
