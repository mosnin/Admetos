import { sql } from "kysely";
import { generateRandomString } from "better-auth/crypto";
import {
  isMcpReadGroupWidth, MCP_FIXED_INPUT_TOOLS, MCP_READ_GROUP_LIMIT, MCP_GATEWAY_APP,
  type McpFixedReadInputs, type McpFixedReadProof, type OrgClaim,
} from "@admetos/contracts";
import { INSTALLATION_STATUS } from "./installations.js";
import type { LimitSnapshot } from "./mcp-boundaries.js";
import { registrationJoin } from "./mcp-product-slots.js";

/** One-based indices in canonical read-list order, also used by audit.
 * Never present an inconsistent usage counter as a fresh allowance. */
export function spentReadTickets(mask: number, limit: number, used: number) {
  if (!Number.isSafeInteger(mask) || !Number.isSafeInteger(limit) || limit < 1 ||
      limit > MCP_FIXED_INPUT_TOOLS || mask < 0 || mask >= 2 ** limit) throw Error("Invalid ticket state");
  const spent = Array.from({ length: limit }, (_, i) => i + 1).filter(n => mask & (1 << (n - 1)));
  if (spent.length !== used) throw Error("Invalid ticket count");
  return spent;
}

interface Cell {
  app: string; tool: string; scopes: string; proof?: McpFixedReadProof;
}

export type ReadSlotSpend = (deadline: number, cells: readonly (Cell | null)[], requireAll?: true) => Promise<ReadonlySet<number>>;

/** The caller supplies a materialized principal from prospectiveMemberQuery
 * as p. A missing row at review time must still be absent at debit. */
export function unchangedMember(org: OrgClaim, member: { role: string; teams: string }, current: LimitSnapshot) {
  const policies = JSON.stringify(current.selections.map(r => [r.target, r.ruleRevision]));
  return sql`(select count(*) from principal)=1
    and p.version is ${org.membershipVersion ?? null} and p.verified=1 and p.role=${member.role}
    and p.teams=${member.teams} and p.slug=${org.slug} and p."orgName"=${org.name}
    and not exists (
      select 1 from json_each(${policies}) r left join "mcpBoundary" b
        on b."organizationId"=${org.id} and b.selector=json_extract(r.value,'$[0]')
      where b.revision is not json_extract(r.value,'$[1]'))`;
}

/** The issuer checks each name, proof, access and scope before creating
 * its cell. Only those cells can identify slots on the current authority.
 * Never save a slot allocation across calls or holders. */
export function readSlots(
  org: string, exp: number, inputs: McpFixedReadInputs, current: LimitSnapshot,
  deadline: number, cells: readonly (Cell | null)[], requireAll?: true,
) {
  if (!Number.isSafeInteger(deadline) || deadline > exp || cells.length < 1 || cells.length > MCP_READ_GROUP_LIMIT) {
    throw Error("Invalid read reservation");
  }
  const selected = new Set<number>();
  const reads = cells.flatMap((cell, position) => {
    if (!cell) return [];
    const { app, tool, scopes, proof } = cell;
    const slot = proof && proof.app === app && proof.nonce === inputs.nonce ? inputs.hashes.indexOf(proof.digest) : -1;
    if (slot < 0 || slot >= MCP_FIXED_INPUT_TOOLS) throw Error("Missing read slot");
    // Duplicate tools cannot consume more than one input. Assign it
    // deterministically to the first independently authorized request.
    if (selected.has(slot)) return [];
    selected.add(slot);
    return [{ id: "aud_" + generateRandomString(24, "a-z", "A-Z", "0-9"), slot, position, app,
      detail: { via: MCP_GATEWAY_APP, purpose: "call", tool, scopes,
        ...(inputs.issueTogether && { issueTogether: true }) } }];
  });
  // Refusing even one cell must never turn a whole-group request into
  // an ordinary reservation of a smaller set.
  if (requireAll && reads.length !== cells.length) reads.length = 0;
  // A holder can bind the debit shape at issuance. Claims and approvals
  // fix the slot table. Every submitted cell must map to a different
  // slot, so equal cardinality proves coverage without trusting order.
  if (inputs.issueTogether && (requireAll !== true || !isMcpReadGroupWidth(reads.length) ||
      reads.length !== inputs.hashes.length)) reads.length = 0;
  const mask = requireAll ? reads.reduce((n, r) => n | (1 << r.slot), 0) : 0;
  const checks = reads.length ? readProductChecks(org, current, reads.map(r => r.app)) : [];
  return { reads, mask, checks, accepted(rows: readonly { id: string; slot: number }[]) {
    const accepted = new Set<number>();
    // RETURNING order is unspecified. A previously used slot can leave
    // a hole anywhere in the group. Do not assume a prefix was accepted.
    for (const row of rows) {
      const read = reads.find(r => r.id === row.id && r.slot === row.slot);
      if (!read || accepted.has(read.position)) throw Error("Unexpected read result");
      accepted.add(read.position);
    }
    if (requireAll && accepted.size && accepted.size !== cells.length) throw Error("Incomplete ticket result");
    return accepted;
  } };
}

/** Use exactly the installation and OAuth registration values already
 * checked for each product. One expression per distinct target app. */
export function readProductChecks(org: string, current: LimitSnapshot, apps: readonly string[]) {
  if (!apps.length || apps.length > MCP_READ_GROUP_LIMIT) throw Error("Invalid read products");
  return [...new Set(apps)].map(app => {
    const r = current.products?.find(p => p.requestedApp === app);
    if (!r || r.installedOrg !== org || r.installedApp !== app || !r.installedReview || !r.productClient) {
      throw Error("Missing read installation");
    }
    // At most three product selections. Compare the exact values the
    // binding was computed over, including the registration join.
    return sql`exists (select 1 from "appInstallation" i ${registrationJoin}
      where i."organizationId"=${org} and i."appId"=${app} and i.status=${INSTALLATION_STATUS.active}
        and i.scopes is ${r.installedScopes} and i.tools is ${r.installedTools} and i."mcpGrant" is ${r.installedReview}
        and c."clientId" is ${r.productClient} and c.name is ${r.productName}
        and c.scopes is ${r.productScopes} and c.metadata is ${r.productMetadata})`;
  });
}
