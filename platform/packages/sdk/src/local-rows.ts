// Private data formats shared by the record owner, access projection and offline mover.
import * as z from "zod";
import { GrantRevision, InstallationSnapshot, MemberRole, MembershipVersion, RecordReceipt, Sha256Ref, TeamIds } from "@admetos/contracts";

export const ViewPosition = z.strictObject({
  viewVersion: z.literal(1), revision: z.number().int().positive(),
  installationId: GrantRevision.shape.installationId, version: z.number().int().positive(),
});
export const Stored = z.strictObject({
  viewRevision: ViewPosition.shape.revision.optional(),
  schemaVersion: z.number().int().positive(), version: z.number().int().positive(),
  value: z.record(z.string(), z.unknown()).nullable(),
});
export const Operation = z.strictObject({
  grant: GrantRevision, intent: z.string(), receipt: RecordReceipt, retireAt: z.number().int().positive().optional(),
}).refine((row) => row.retireAt === undefined || row.retireAt > Date.parse(row.receipt.committedAt),
  "Receipt retention must extend beyond the commit");
/** Destination-only evidence of a new workspace import. Carries no authority. */
export const ImportWitness = z.strictObject({ importVersion: z.literal(1), digest: Sha256Ref });

export const Retirement = z.strictObject({
  id: RecordReceipt.shape.id, at: z.number().int().positive(),
});

export const Installation = InstallationSnapshot.shape.installation.extend({
  copy: z.strictObject({ observedAt: z.number().int().nonnegative(), expiresAt: z.number().int().positive() }).optional(),
});
export function installationActive(value: z.infer<typeof Installation> | null) {
  return value?.status === "active" && (!value.copy ||
    (value.copy.observedAt <= Date.now() && value.copy.expiresAt > Date.now())) ? value : null;
}

export const Membership = z.strictObject({
  installationId: z.string(), role: MemberRole.nullable(), teams: TeamIds,
  membershipVersion: MembershipVersion.optional(), erased: z.boolean(), validFrom: z.number().int().nonnegative(),
});
