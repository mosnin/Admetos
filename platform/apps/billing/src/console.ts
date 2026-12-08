import type { Budget, LedgerEntry, Wallet } from "@admetos/contracts";
import { listBudgets, readWallet, toEntry } from "./wallet.js";

/**
 * What the Accounts console shows of one org's wallet (specs/console.md,
 * "Wallet"): the balance, the budgets with what each window has used, where
 * the money went in the last 30 days by app and by agent, and the newest
 * ledger lines. Read only: Accounts reaches it through the `WalletConsole`
 * entrypoint after deciding the viewer may see the org.
 */
export interface WalletOverview {
  wallet: Wallet;
  budgets: Budget[];
  /** Spent in the last `days` days (usage and captures, less what was reversed back), by app and by agent. */
  spend: { days: number; totalMicros: number; byApp: { app: string; micros: number }[]; byAgent: { agentId: string; micros: number }[] };
  /** Credits added in the same days (top-ups and imports). */
  addedMicros: number;
  /** The newest ledger lines, newest first. */
  recent: LedgerEntry[];
}

export const OVERVIEW_DAYS = 30;
const RECENT = 30;
const DAY_MS = 86_400_000;

export async function walletOverview(db: D1Database, orgId: string, now: number): Promise<WalletOverview> {
  const since = now - OVERVIEW_DAYS * DAY_MS;
  // Spend is what left the balance for work: usage lines and captures. A reversal of one gives it back.
  const spent = "kind IN ('usage', 'capture', 'reversal') AND amount_micros <> 0";
  const [wallet, budgets, byApp, byAgent, added, recent] = await Promise.all([
    readWallet(db, orgId),
    listBudgets(db, orgId, now),
    db
      .prepare(`SELECT COALESCE(app, '') AS app, -SUM(amount_micros) AS micros FROM ledger WHERE org_id = ? AND created_at >= ? AND ${spent} GROUP BY app ORDER BY micros DESC LIMIT 12`)
      .bind(orgId, since)
      .all<{ app: string; micros: number }>(),
    db
      .prepare(`SELECT agent_id AS agentId, -SUM(amount_micros) AS micros FROM ledger WHERE org_id = ? AND created_at >= ? AND agent_id IS NOT NULL AND ${spent} GROUP BY agent_id ORDER BY micros DESC LIMIT 12`)
      .bind(orgId, since)
      .all<{ agentId: string; micros: number }>(),
    db
      .prepare("SELECT COALESCE(SUM(amount_micros), 0) AS micros FROM ledger WHERE org_id = ? AND created_at >= ? AND kind IN ('topup', 'import')")
      .bind(orgId, since)
      .first<{ micros: number }>(),
    db.prepare("SELECT * FROM ledger WHERE org_id = ? ORDER BY seq DESC LIMIT ?").bind(orgId, RECENT).all<Parameters<typeof toEntry>[0]>(),
  ]);
  const apps = byApp.results.filter((r) => r.micros > 0);
  return {
    wallet,
    budgets,
    spend: {
      days: OVERVIEW_DAYS,
      totalMicros: apps.reduce((s, r) => s + r.micros, 0),
      byApp: apps.map((r) => ({ app: r.app, micros: r.micros })),
      byAgent: byAgent.results.filter((r) => r.micros > 0),
    },
    addedMicros: added?.micros ?? 0,
    recent: recent.results.map(toEntry),
  };
}
