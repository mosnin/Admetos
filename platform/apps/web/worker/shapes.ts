// Platform records to the app's shapes (src/client/types.ts). Pure, so the mapping is tested without a
// network. Anything the platform record does not hold is left empty, never guessed.
import type { Page } from "../src/client/port";
import type { Viewer, Wallet, WorkItem } from "../src/client/types";
import type { SessionRecord } from "./vault";

const CREDIT_MICROS = 1_000;

/** Personal spaces have an unchosen `p-` + 12 character slug (Accounts org.ts). Chrome only: until the org
 * claim says `personal` (ADR 0051 asks Accounts for it), this decides whether team chrome is drawn. */
export const looksPersonal = (slug: string) => /^p-[a-z0-9]{12}$/.test(slug);

export function viewerOf(r: SessionRecord): Viewer {
  const role = r.org?.role === "owner" || r.org?.role === "admin" ? r.org.role : "member";
  const workspace = r.org
    ? { id: r.org.id, slug: r.org.slug, name: r.org.name, personal: looksPersonal(r.org.slug), role: role as Viewer["workspace"]["role"] }
    : { id: "", slug: "", name: "", personal: true, role: "owner" as const };
  return { person: { id: r.sub, name: r.name, email: r.email }, workspace, workspaces: [workspace] };
}

interface Activity {
  id: string;
  type: string;
  source: string;
  subject?: string | null;
  time: string;
  actortype: "user" | "agent" | "app" | "system" | string;
  traceId?: string | null;
}

const appOf = (source: string) => /^(?:https?:\/\/)?([a-z][a-z0-9-]*)/.exec(source.replace(/^urn:admetos:app:/, ""))?.[1] ?? source;

export function toWorkPage(body: { activity: unknown[] }, filter: string | null): Page<WorkItem> {
  const items: WorkItem[] = [];
  for (const raw of body.activity as Activity[]) {
    const app = appOf(raw.source);
    const kind = raw.actortype === "agent" ? "agent" : raw.actortype === "user" ? "user" : "system";
    // Activity never names who acted (events spec: actor id stays in the store), so "mine" is not
    // answerable here yet and returns nothing rather than everything.
    if (filter === "agents" && kind !== "agent") continue;
    if (filter === "mine") continue;
    items.push({
      id: raw.id,
      time: raw.time,
      app,
      type: raw.type.replace(/^com\.admetos\.[a-z0-9-]+\./, ""),
      subject: (raw.subject ?? null) as WorkItem["subject"],
      title: null,
      actor: { kind, name: null },
      traceId: raw.traceId ?? null,
    });
  }
  return { items, next: null };
}

interface BillingWallet {
  wallet: { balanceMicros: number; availableMicros: number };
  budgets: { id: string; subject: { kind: "org" } | { kind: "app"; app: string } | { kind: "agent"; agentId: string }; window: "day" | "month" | "total"; limitCredits: number | null; usedMicros: number }[];
}
interface BillingLedger {
  entries: { id: string; kind: string; amountMicros: number; agentId: string | null; app: string | null; description: string | null; at: string }[];
}

export function toWallet(w: BillingWallet, l: BillingLedger): Wallet {
  const usage = l.entries.filter((e) => e.kind === "usage" || e.kind === "capture");
  const byAgent = new Map<string, number>();
  for (const e of usage) if (e.agentId) byAgent.set(e.agentId, (byAgent.get(e.agentId) ?? 0) + Math.abs(e.amountMicros));
  return {
    balanceMicros: w.wallet.balanceMicros,
    // Billing has no period total yet: this is the sum of the recent page, labelled as such by the screen.
    periodSpendMicros: usage.reduce((n, e) => n + Math.abs(e.amountMicros), 0),
    periodStart: l.entries.at(-1)?.at ?? new Date().toISOString(),
    byAgent: [...byAgent].map(([id, spendMicros]) => ({ agent: { id, name: id }, spendMicros })),
    budgets: w.budgets
      .filter((b) => b.limitCredits !== null)
      .map((b) => ({
        id: b.id,
        scope: b.subject.kind === "org" ? "Whole workspace" : b.subject.kind === "app" ? `App ${b.subject.app}` : `Agent ${b.subject.agentId}`,
        limitMicros: (b.limitCredits ?? 0) * CREDIT_MICROS,
        usedMicros: b.usedMicros,
        period: b.window,
      })),
    ledger: l.entries
      .filter((e) => e.kind === "usage" || e.kind === "capture" || e.kind === "topup" || e.kind === "reversal" || e.kind === "import")
      .map((e) => ({ id: e.id, at: e.at, kind: e.kind === "topup" || e.kind === "import" ? ("topup" as const) : e.kind === "reversal" ? ("refund" as const) : ("charge" as const), amountMicros: e.amountMicros, memo: e.description ?? (e.app ? `Used in ${e.app}` : "Usage") })),
  };
}
