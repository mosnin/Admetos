import * as z from "zod";
import { TypeFilter } from "./events.js";
import { AppId } from "./ids.js";
import { QuietMatch, QuietWatch } from "./quiet.js";
import { InstallationLifetime } from "./tokens.js";

/** Per (workspace, app). Preparations never consume live delivery positions. */
export const WEBHOOK_LIMITS = Object.freeze({ active: 50, prepared: 50, preparationMs: 15 * 60_000 });

/** Public selector only. A signed body and the matching key are still required. */
export const WEBHOOK_SUBSCRIPTION_HEADER = "admetos-subscription";
export const WebhookId = z.string().regex(/^sub_[a-f0-9]{32}$/);

const time = z.number().int().nonnegative();
const watch = QuietWatch.extend({ match: QuietMatch });

/** An explicit destination. Authority comes from the token and current installation. */
export const WebhookTarget = z.strictObject({
  filter: TypeFilter.max(200),
  endpoint: z.string().max(2048).regex(/^https:\/\/[^\s?#]+$/).refine(value => {
    try {
      const url = new URL(value);
      return url.href === value && !url.username && !url.password;
    } catch { return false; }
  }, "Use a canonical HTTPS endpoint without credentials, query or fragment"),
  quiet: watch.optional(),
});
export type WebhookTarget = z.infer<typeof WebhookTarget>;

export const WebhookRequest = WebhookTarget.extend({
  webhookVersion: z.literal(1),
  orgId: z.string().min(1).max(128),
  appId: AppId,
});
export type WebhookRequest = z.infer<typeof WebhookRequest>;

/** Stable through preparation, activation and retirement. Contains no signing key. */
export const WebhookBinding = WebhookRequest.extend({
  id: WebhookId,
  installation: InstallationLifetime,
  /** Server time at preparation, in milliseconds since the Unix epoch. */
  createdAt: time,
});
export type WebhookBinding = z.infer<typeof WebhookBinding>;

const prepared = z.strictObject({ binding: WebhookBinding, state: z.literal("prepared"), expiresAt: time });
const validWindow = (p: z.infer<typeof prepared>) => p.expiresAt === p.binding.createdAt + WEBHOOK_LIMITS.preparationMs;

/** This single response contains a secret. Never store it in an app receipt or a trace. */
export const WebhookPreparation = prepared.extend({
  secret: z.string().regex(/^whsec_[0-9a-f]{64}$/),
}).refine(validWindow, "Invalid preparation lifetime");
export type WebhookPreparation = z.infer<typeof WebhookPreparation>;

export const WebhookStatus = z.discriminatedUnion("state", [
  prepared.refine(validWindow, "Invalid preparation lifetime"),
  z.strictObject({ binding: WebhookBinding, state: z.literal("active") }),
  z.strictObject({ binding: WebhookBinding, state: z.literal("paused"), pausedUntil: time }),
  z.strictObject({
    binding: WebhookBinding, state: z.literal("disabled"), disabledAt: time,
    reason: z.enum(["failing", "not_granted", "uninstalled"]),
  }),
]);
export type WebhookStatus = z.infer<typeof WebhookStatus>;
