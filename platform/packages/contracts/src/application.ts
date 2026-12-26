import { z } from "zod";
import { AppId } from "./ids.js";
import { Scope } from "./scopes.js";
import { ObjectUrn } from "./objects.js";
import { Sha256Ref, ToolName } from "./policy.js";

/** The gateway accepts the same alphabet at IDEMPOTENCY_META. A key never grants access. */
export const OperationKey = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);

/**
 * A product's authorization stamp. The installation identifies one lifetime,
 * the revision all locally relevant access changes within that lifetime.
 * Mint and compare at the owner. Never derive this stamp from a caller header.
 */
export const GrantRevision = z.strictObject({
  installationId: z.string().min(1).max(200),
  revision: z.number().int().positive(),
});
export type GrantRevision = z.infer<typeof GrantRevision>;

/** Private replication between a product's own trusted installation directory and its owners. */
export const InstallationSnapshot = z.strictObject({
  snapshotVersion: z.literal(1),
  appId: AppId,
  orgId: z.string().min(1).max(128),
  observedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  installation: z.strictObject({
    accountsId: z.string().min(1).max(128),
    grant: GrantRevision,
    scopes: z.array(Scope).min(1).max(128),
    status: z.enum(["active", "removed", "deleted"]),
    /** Earliest accepted token iat in seconds. Observation and expiry use milliseconds. */
    validFrom: z.number().int().nonnegative(),
  }),
}).refine((s) => s.expiresAt > s.observedAt && s.expiresAt - s.observedAt <= 60_000,
  "Use a positive snapshot lifetime of at most 60 seconds");
export type InstallationSnapshot = z.infer<typeof InstallationSnapshot>;

/** Evidence of a single local record commit. It says nothing about current state or delivery. */
export const RecordReceipt = z.strictObject({
  receiptVersion: z.literal(1),
  id: z.string().min(8).max(128),
  orgId: z.string().min(1).max(128),
  subject: ObjectUrn,
  tool: ToolName,
  principal: z.strictObject({ kind: z.enum(["person", "agent"]), id: z.string().min(1).max(200) }),
  argumentsHash: Sha256Ref,
  /** Binds the actor, record, tool, arguments, key, expected version and conditional tag. */
  requestHash: Sha256Ref,
  version: z.number().int().positive(),
  committedAt: z.string().datetime(),
  eventId: z.string().min(8).max(128).optional(),
});
export type RecordReceipt = z.infer<typeof RecordReceipt>;
