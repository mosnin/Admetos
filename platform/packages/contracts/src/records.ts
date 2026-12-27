import * as z from "zod";
import { ApprovalHandle } from "./approvals.js";
import { OPERATION_KEY_PATTERN_SOURCE } from "./placement.js";
import { CellLayout, CellPrefix } from "./geometry.js";
import { AgentId, AppId, Slug } from "./ids.js";
import { MemberRole, MembershipVersion } from "./tokens.js";
import { TeamIds } from "./teams.js";
import { Scope } from "./scopes.js";
import { ObjectUrn } from "./objects.js";
import { Sha256Ref, ToolName, argumentsHash } from "./policy.js";

/** The gateway accepts the same alphabet at IDEMPOTENCY_META. A key never grants access. */
export const OperationKey = z.string().regex(new RegExp(OPERATION_KEY_PATTERN_SOURCE));

/** Reviewed layout in a private product control store. An audit reference alone carries no authority. */
export const LayoutEntry = z.strictObject({
  entryVersion: z.literal(1),
  appId: AppId,
  domain: Slug,
  reference: OperationKey,
  recordedAt: z.string().datetime(),
  layout: CellLayout,
});
export type LayoutEntry = z.infer<typeof LayoutEntry>;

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

/** One live question between authenticated private services. All token times use seconds. */
export const PrincipalQuery = z.strictObject({
  queryVersion: z.literal(1),
  nonce: z.string().uuid(),
  appId: AppId,
  orgId: z.string().min(1).max(128),
  issuedAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().positive(),
  keyId: z.string().min(1).max(256).optional(),
  actor: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("person"), id: z.string().min(1).max(128),
      role: MemberRole, teams: TeamIds, membershipVersion: MembershipVersion.optional(),
    }),
    z.strictObject({ kind: z.literal("agent"), id: AgentId }),
  ]),
}).refine((q) => q.issuedAt < q.expiresAt, "Expected an unexpired credential interval");
export type PrincipalQuery = z.infer<typeof PrincipalQuery>;

export const MAX_DIRECTORY_AGE_MS = 5_000;
/** A private, request-bound answer. It cannot be presented by a caller as a credential. Times use ms. */
export const PrincipalDecision = z.strictObject({
  decisionVersion: z.literal(1),
  queryHash: Sha256Ref,
  grant: GrantRevision,
  checkedAt: z.number().int().nonnegative(),
  validUntil: z.number().int().positive(),
}).refine((d) => d.validUntil > d.checkedAt && d.validUntil - d.checkedAt <= MAX_DIRECTORY_AGE_MS,
  "Expected a positive directory window of at most five seconds");
export type PrincipalDecision = z.infer<typeof PrincipalDecision>;

export const MAX_PRINCIPAL_BATCH = 32;

/** Private transport only. Bind the expected application, layout and cell independently at the receiver. */
export const PrincipalBatch = z.strictObject({
  batchVersion: z.literal(1),
  appId: AppId,
  orgId: z.string().min(1).max(128),
  layoutRevision: z.number().int().positive(),
  cell: CellPrefix,
  questions: z.array(PrincipalQuery).min(1).max(MAX_PRINCIPAL_BATCH),
}).refine(({ appId, orgId, questions }) =>
  questions.every((q) => q.appId === appId && q.orgId === orgId) &&
  new Set(questions.map((q) => q.nonce)).size === questions.length,
  "Expected independent questions for one application and workspace");
export type PrincipalBatch = z.infer<typeof PrincipalBatch>;

/** Preserve order and cardinality. A null entry can never authorize an action. */
export const PrincipalBatchResult = z.strictObject({
  batchVersion: z.literal(1),
  answers: z.array(PrincipalDecision.nullable()).min(1).max(MAX_PRINCIPAL_BATCH),
}).refine(({ answers }) => {
  const hashes = answers.flatMap((item) => item ? [item.queryHash] : []);
  return new Set(hashes).size === hashes.length;
}, "Expected distinct question bindings");
export type PrincipalBatchResult = z.infer<typeof PrincipalBatchResult>;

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

/** A gateway observation, without votes, tool output or any authorization to run. */
export const RecordHold = z.strictObject({
  holdVersion: z.literal(1),
  id: ApprovalHandle,
  expiresAt: z.string().datetime(),
  binding: Sha256Ref,
  status: z.enum(["pending", "approved", "running", "finished", "denied", "expired", "closed", "unavailable"]),
});
export type RecordHold = z.infer<typeof RecordHold>;

const HoldFields = RecordReceipt.pick({
  orgId: true, principal: true, subject: true, tool: true, argumentsHash: true,
}).extend({
  id: ApprovalHandle, expiresAt: RecordHold.shape.expiresAt, idempotencyKey: OperationKey,
});

/**
 * Correlate a held record tool with the caller's operation, including a key
 * supplied only through metadata. The expected version is checked separately
 * against the caller's intention and the app receipt. This is not a signature.
 */
export async function recordHoldBinding(fields: z.input<typeof HoldFields>): Promise<string> {
  const checked = HoldFields.parse(fields);
  return argumentsHash({ protocol: "admetos.record.hold.v1", ...checked });
}

/**
 * A reserved record-operation key spelling. The holder can neither bypass
 * authorization nor use this spelling as evidence that an operation ran.
 */
export const PREPARED_OPERATION_PREFIX = "adm.r1.";
export const PreparedOperationKey = z.string().length(104).regex(/^adm\.r1\.[0-9a-f]{32}\.[0-9a-f]{64}$/);
export type PreparedOperationKey = z.infer<typeof PreparedOperationKey>;

const Position = RecordReceipt.pick({ orgId: true, subject: true, principal: true }).extend({
  grant: GrantRevision,
  expectedVersion: z.number().int().nonnegative().lt(Number.MAX_SAFE_INTEGER),
  nonce: z.string().length(32).regex(/^[0-9a-f]{32}$/),
});

/**
 * Trusted issuer and writer interop. Keep the position private. Only send
 * the resulting key and the ordinary record snapshot to the client.
 */
export async function preparedOperationKey(position: z.input<typeof Position>): Promise<PreparedOperationKey> {
  const fields = Position.parse(position);
  const binding = await argumentsHash({ protocol: "admetos.record.position.v1", ...fields });
  return PreparedOperationKey.parse(PREPARED_OPERATION_PREFIX + fields.nonce + "." + binding.slice("sha256:".length));
}
