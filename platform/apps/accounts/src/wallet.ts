import { z } from "zod";
import { Budget, CREDIT_MICROS, LedgerEntry, Wallet } from "@admetos/contracts";
import { esc, page } from "./pages.js";
import { at, bars, callout, emptyState, kpis, meter, row, rows, section, stateWord, view, type Tone } from "./ui.js";

/**
 * The workspace wallet in the console (specs/console.md, "Wallet"): read from
 * billing's `WalletConsole` entrypoint (apps/billing/src/console.ts) after
 * Accounts decides the viewer is an owner or admin. Read only: budgets are
 * set by Govern's policy or through billing's API, top-ups through billing.
 */
export interface WalletSource {
  overview(orgId: string): Promise<unknown>;
}

const Micros = z.number().int();
export const WalletOverview = z.object({
  wallet: Wallet,
  budgets: z.array(Budget).max(500),
  spend: z.object({
    days: z.number().int().min(1).max(366),
    totalMicros: Micros,
    byApp: z.array(z.object({ app: z.string().max(100), micros: Micros })).max(50),
    byAgent: z.array(z.object({ agentId: z.string().max(200), micros: Micros })).max(50),
  }),
  addedMicros: Micros,
  recent: z.array(LedgerEntry).max(200),
});
export type WalletOverview = z.infer<typeof WalletOverview>;

/** One org's wallet, or `undefined` when billing could not answer. Never throws. */
export async function readWallet(source: WalletSource, orgId: string): Promise<WalletOverview | undefined> {
  try {
    const parsed = WalletOverview.safeParse(await source.overview(orgId));
    if (!parsed.success || parsed.data.wallet.orgId !== orgId) throw new Error("billing answered something that is not this org's wallet");
    return parsed.data;
  } catch (err) {
    console.error("accounts: wallet overview failed", err instanceof Error ? err.message : err);
    return undefined;
  }
}

/** Micros as dollars, exactly: integer arithmetic only, no float near money. */
export function dollars(micros: number): string {
  const cents = Math.round(micros / 10_000);
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  return `${cents < 0 ? "-" : ""}$${whole}.${String(abs % 100).padStart(2, "0")}`;
}
const credits = (micros: number) => `${Math.floor(micros / CREDIT_MICROS).toLocaleString("en-US")} credits`;

const KIND: Record<LedgerEntry["kind"], string> = {
  topup: "Top-up",
  import: "Moved in",
  usage: "Spent",
  hold: "Reserved",
  capture: "Spent from a reservation",
  release: "Reservation released",
  reversal: "Reversed",
};
const WINDOW: Record<Budget["window"], string> = { day: "a day", month: "a month", total: "in all" };

export interface WalletNames {
  agents: ReadonlyMap<string, string>;
  apps: ReadonlyMap<string, string>;
}

/** The wallet page: the balance and its month, the budgets as meters, where the money went, the newest lines. */
export function walletPage(opts: { org: { slug: string; name: string }; connected: boolean; overview?: WalletOverview; names: WalletNames }): Response {
  const base = `/orgs/${encodeURIComponent(opts.org.slug)}`;
  const o = opts.overview;
  const agent = (id: string) => opts.names.agents.get(id) ?? "Removed agent";
  const app = (id: string) => (id ? (opts.names.apps.get(id) ?? id) : "No app");
  let body: string;
  if (!opts.connected) body = emptyState("Billing is not connected to this console.");
  else if (!o) body = callout("The wallet is unavailable right now", "bad");
  else {
    const w = o.wallet;
    const budgets = o.budgets
      .map((b) => {
        const subject = b.subject.kind === "org" ? "The workspace" : b.subject.kind === "app" ? app(b.subject.app) : agent(b.subject.agentId);
        const limit = b.limitCredits === null ? undefined : b.limitCredits * CREDIT_MICROS;
        const used = b.usedMicros + b.heldMicros;
        const tone: Tone = limit === undefined ? "neutral" : used >= limit ? "bad" : used >= limit * 0.8 ? "warn" : "neutral";
        return row({
          title: subject,
          metaHtml: [
            limit === undefined ? "No total limit" : `${esc(dollars(limit))} ${WINDOW[b.window]}`,
            b.perActionCredits === null ? "" : `at most ${esc(dollars(b.perActionCredits * CREDIT_MICROS))} an action`,
            b.heldMicros ? `${esc(dollars(b.heldMicros))} reserved` : "",
          ],
          valueHtml:
            `<span class="ui-fig">${esc(dollars(used))}${limit === undefined ? "" : ` <small>of ${esc(dollars(limit))}</small>`}</span>` +
            (limit === undefined ? "" : meter({ value: used, max: limit, label: `${dollars(used)} of ${dollars(limit)} ${WINDOW[b.window]}` })),
          ...(tone !== "neutral" ? { tone } : {}),
        });
      })
      .join("");
    const lines = o.recent
      .map((e) =>
        row({
          title: e.description || KIND[e.kind],
          metaHtml: [esc(KIND[e.kind]), e.app ? esc(app(e.app)) : "", e.agentId ? esc(agent(e.agentId)) : "", at(e.at)],
          valueHtml: e.amountMicros
            ? `<span class="ui-fig">${e.amountMicros > 0 ? "+" : ""}${esc(dollars(e.amountMicros))}</span>`
            : stateWord(`${dollars(Math.abs(e.heldMicros))} ${e.heldMicros > 0 ? "reserved" : "released"}`),
        }),
      )
      .join("");
    const low = w.availableMicros <= 0 ? "bad" : o.spend.totalMicros > 0 && w.availableMicros < o.spend.totalMicros / 4 ? "warn" : undefined;
    body =
      kpis([
        { label: "Available", value: dollars(w.availableMicros), note: credits(w.availableMicros), ...(low ? { tone: low } : {}) },
        { label: "Reserved", value: dollars(w.heldMicros) },
        { label: `Spent, ${o.spend.days} days`, value: dollars(o.spend.totalMicros) },
        { label: `Added, ${o.spend.days} days`, value: dollars(o.addedMicros) },
      ]) +
      section(
        "Where it went",
        o.spend.totalMicros > 0
          ? bars(
              o.spend.byApp.map((s) => ({ label: app(s.app), value: s.micros, display: dollars(s.micros) })),
              `Spend by app: ${o.spend.byApp.map((s) => `${app(s.app)} ${dollars(s.micros)}`).join(", ")}`,
            ) +
              (o.spend.byAgent.length
                ? rows(o.spend.byAgent.map((s) => row({ title: agent(s.agentId), valueHtml: `<span class="ui-fig">${esc(dollars(s.micros))}</span>` })).join(""), "Spend by agent")
                : "")
          : emptyState(`Nothing spent in ${o.spend.days} days.`),
        { id: "spend" },
      ) +
      section("Budgets", budgets ? rows(budgets, "Budgets") : emptyState("No budgets. Spending stops only when the wallet is empty."), { id: "budgets" }) +
      section("Ledger", lines ? rows(lines, "Ledger") : emptyState("Nothing yet"), { id: "ledger", note: "newest first" });
  }
  return page(
    `${opts.org.name} wallet`,
    view({
      title: "Wallet",
      ...(o ? { answer: `${dollars(o.wallet.availableMicros)} available` } : {}),
      back: { href: base, label: opts.org.name },
      bodyHtml: body,
    }),
    200,
    { layout: "console", workspace: opts.org.slug, workspaceName: opts.org.name, current: "team" },
  );
}
