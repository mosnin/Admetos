import { BILLING_APP, BudgetWindow, Wallet, canonicalJson } from "@admetos/contracts";
import { createMcpProduct, d1McpReadRedemptions, defineMcpCatalog, defineMcpTool, type McpProductOptions } from "@admetos/sdk/mcp";
import { tierFor, type RateLimiter } from "@admetos/sdk/ratelimit";
import { z } from "zod";
import manifest from "../admetos.app.json";
import type { BillingLimits } from "./limits.js";
import { readWallet, windowStart } from "./wallet.js";

const integer = z.number().int();
const budget = z.strictObject({
  period: BudgetWindow, limitMicros: integer.nullable(), perActionMicros: integer.nullable(),
  usedMicros: integer, heldMicros: integer,
});

export type BillingMcpOptions = Pick<McpProductOptions, "issuer" | "jwks"> & {
  db: D1Database;
  limiter: RateLimiter;
  limits: BillingLimits;
  now?: () => number;
};

/** Read-only aggregate projections. Only the gateway's purpose-bound
 * urn:admetos:app:billing permit can reach them. No payment capabilities,
 * wallet REST tokens, ledger descriptions, app budgets or agent ids. */
export function billingProduct({ issuer, jwks, db, limiter, limits, now = Date.now }: BillingMcpOptions) {
  const policy = (name: string) => ({
    name, effect: "read" as const, areas: ["billing" as const], output: "trusted" as const,
    access: { scopes: ["billing:summary" as const], principals: ["person" as const], personRoles: ["admin" as const, "owner" as const] },
  });
  const catalog = defineMcpCatalog(BILLING_APP, manifest.mcp.url, [
    defineMcpTool({
      policy: policy("wallet_summary"),
      description: "Read the workspace balance, held and available amounts in micro-USD, plus available credits. For workspace owners and admins.",
      input: z.strictObject({}),
      output: z.strictObject(Wallet.omit({ orgId: true }).shape),
      async execute({ principal }) {
        const { orgId: _org, ...summary } = await readWallet(db, principal.org.id);
        return summary;
      },
    }),
    defineMcpTool({
      policy: policy("org_budgets"),
      description: "Read current workspace-wide daily, monthly and lifetime caps and usage in micro-USD. A null cap is unset. Excludes individual and app budgets.",
      input: z.strictObject({}),
      output: z.strictObject({ currency: z.literal("USD"), budgets: z.array(budget).max(3) }),
      async execute({ principal }) {
        const at = now();
        // One indexed query. No loading or joining a different tenant's rows.
        const { results } = await db.prepare(`select b.period, b.limit_micros as limitMicros,
          b.per_action_micros as perActionMicros, coalesce(c.used_micros, 0) as usedMicros,
          coalesce(c.held_micros, 0) as heldMicros
          from budgets b left join budget_counters c on c.budget_id = b.id
            and c.window_start = case b.period when 'day' then ? when 'month' then ? else 'total' end
          where b.org_id = ? and b.subject_kind = 'org' and b.subject_id = ''
          order by b.period limit 3`)
          .bind(windowStart("day", at), windowStart("month", at), principal.org.id).all<z.infer<typeof budget>>();
        return { currency: "USD" as const, budgets: results };
      },
    }),
  ]);
  if (canonicalJson(catalog.mcp) !== canonicalJson(manifest.mcp)) throw new Error("Billing MCP declarations changed");
  const server = createMcpProduct({
    catalog, version: "1", issuer, jwks, redemptions: d1McpReadRedemptions(db),
    async authorize(principal, action) {
      const { id, role } = principal.org;
      if (principal.kind !== "person" || (role !== "owner" && role !== "admin")) return false;
      if (action.purpose === "list") return true;
      const tier = tierFor(limits, "read", id);
      const limit = await limiter.take("org:" + id, [
        { key: `billing:read:org:${id}:user:${principal.id}`, max: tier.principal, windowSeconds: limits.windowSeconds },
        { key: `billing:read:org:${id}`, max: tier.org, windowSeconds: limits.windowSeconds },
      ]);
      return limit.ok;
    },
  });
  return { ...server, manifest, catalog };
}
