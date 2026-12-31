import { sql } from "kysely";
import type { Sql } from "./limits.js";
import { z } from "zod";
import { AuditLog } from "./audit.js";
import { listInstallations } from "./installations.js";
import { AgentFitness, RegistryEntry, type DriveService, type DriveCaller } from "@admetos/contracts";
import { listOrgAgents } from "./agents.js";
import { isWaiting, standing, needs } from "./approvals-pages.js";
import {
  readAutonomy,
  readDecisions,
  type AutonomySource,
} from "./autonomy.js";
import { catalog, type WorkspaceView } from "./products.js";
import { readWallet, type WalletSource } from "./wallet.js";
import { readActivity, sourceApp, type ActivityOptions } from "./activity.js";

export const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

export function companyPage() {
  const base = "/assets/company/";
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><title>Admetos</title><link rel="icon" href="${base}admetos.png"><link rel="stylesheet" href="/assets/apollo/theme.css"><link rel="stylesheet" href="${base}chart.css"><link rel="stylesheet" href="${base}company.css"></head><body><div id="company"><noscript><a href="/dashboard/files">Files</a> <a href="/dashboard/workspaces">Account and workspaces</a></noscript></div><script src="${base}company.js" defer></script></body></html>`,
    {
      headers: {
        ...privateHeaders,
        "Content-Type": "text/html;charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}

type Item = {
  id: string;
  at: string;
  title: string;
  source: string;
  group: string;
  state: string;
  subject: string;
  category?: string;
  approval?: string;
  trace?: string;
  agent?: string;
  actor?: string;
  href?: string;
  reason?: string;
  expires?: string;
};
interface Services extends Omit<WorkspaceView, "picker"> {
  spaces: { name: string; slug: string }[];
  files?: { service: DashboardFiles; caller: DriveCaller };
  activity?: ActivityOptions;
  personalOwner?: string;
  role?: string;
  colors: Sql;
  token: () => Promise<string>;
  gateway?: AutonomySource;
  wallet?: WalletSource;
  runtime: boolean;
  connections: boolean;
  composio: boolean;
}
const words = (s: string) =>
  s.replace(/[._-]+/g, " ").replace(/^./, (x) => x.toUpperCase());
const optional = async <T>(work: Promise<T>) => work.catch(() => undefined);

export type DashboardFiles = Pick<DriveService, "library" | "usage">;

// The session route supplies the signed-in member, even for a personal workspace.
// Keep storage keys, versions, grants, previews and snippets out of the dashboard.
async function fileSummary({ service, caller }: NonNullable<Services["files"]>) {
  const [usage, recent] = await Promise.all([
    optional(service.usage(caller)),
    optional(service.library(caller, { view: "recent", highlights: "files" })),
  ]);
  const items = recent?.ok
    ? recent.value.files.filter(f => f.orgId === caller.orgId && !f.trashedAt && f.scan === "clean")
      .slice(0, 3).map(({ name, urn, bytes }) => ({ name, urn, bytes }))
    : undefined;
  if (!usage && !items) return undefined;
  return {
    usage: usage && {
      bytes: usage.bytes, reservedBytes: usage.reservedBytes, quota: usage.quota,
      writesHeld: usage.writesHeld, freeBytes: usage.freeBytes, maxFileBytes: usage.maxFileBytes,
    },
    recent: items,
  };
}

// The console is an app reader. Its view excludes cards outside that
// audience. Never infer ownership or merge identities by display name.
const directory = z.object({
  agents: z.array(RegistryEntry),
  truncated: z.boolean(),
});
export async function readRegistry(options: ActivityOptions, token: string) {
  const response = await (options.fetch ?? fetch)(
    new URL("/v1/agents", options.eventsUrl),
    {
      headers: { authorization: "Bearer " + token, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!response.ok) return;
  const parsed = directory.safeParse(await response.json());
  if (!parsed.success) return;
  return {
    partial: parsed.data.truncated,
    entries: parsed.data.agents.map((a) => ({
      id: a.id,
      name: a.title,
      status: a.status,
      health: a.health,
      governance: a.governance,
      unresolved: a.unresolved.length,
      lastActiveAt: a.lastActiveAt,
      records: a.records.map((r) => ({
        urn: r.urn,
        app: r.app,
        platform: r.platform,
        source: r.sourceStatus,
        status: r.status,
        health: r.health,
        governance: r.governance,
        pending: r.holdPending,
      })),
    })),
  };
}

// Keep gate results separate from claims, weighted fitness and execution status.
const ranking = z.object({
  agents: z.array(AgentFitness).max(100),
  truncated: z.boolean(),
});
export async function readEvaluations(options: ActivityOptions, token: string) {
  const response = await (options.fetch ?? fetch)(
    new URL("/v1/fitness/agents?days=30&limit=100", options.eventsUrl),
    {
      headers: { authorization: "Bearer " + token, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!response.ok) return;
  const parsed = ranking.safeParse(await response.json());
  if (!parsed.success) return;
  const { agents, truncated } = parsed.data;
  return {
    days: 30,
    partial:
      truncated || agents.length === 100 || agents.some((a) => a.truncated),
    entries: agents.map((a) => ({
      id: a.id,
      name: a.title,
      agentIds: a.agentIds,
      urns: a.urns,
      passed: a.verification.passed,
      failed: a.verification.failed,
      suites: a.suites,
      claims: a.claims,
      score: a.fitness.state === "scored" ? a.fitness.score : null,
      evidence: {
        state: a.fitness.state,
        graded: a.fitness.evidence.graded,
        lower: a.fitness.evidence.lower,
        upper: a.fitness.evidence.upper,
        cost: a.costPerHeld,
        currency: a.spend.window.currency,
        capabilities: a.niches.map((n) => ({
          name: n.capability,
          open: n.open,
          graded: n.calibration.graded,
          rate: n.calibration.rate,
        })),
      },
      window: a.window,
      truncated: a.truncated,
    })),
  };
}

// No copied application payloads, decision arguments, payment instruments or credentials.
// Every service is queried using the same membership and role as its native page.
export async function companyView(s: Services) {
  const { space, manager, db, gateway } = s;
  const id = space.id,
    base = "/orgs/" + encodeURIComponent(space.slug);
  const now = Date.now();
  const since = Math.floor(now / 86400000) * 86400000 - 6 * 86400000;
  const viewer = space.personal && manager ? s.personalOwner : undefined;
  const token = s.activity ? optional(s.token()) : undefined;
  const [
    agents,
    queue,
    history,
    meter,
    wallet,
    events,
    evaluations,
    registry,
    audit,
    daily,
    apps,
    palette,
    files,
  ] = await Promise.all([
    listOrgAgents(db, id),
    gateway && readDecisions(gateway, id, { waiting: true, limit: 100 }),
    gateway && readDecisions(gateway, id, { limit: 100 }),
    manager && gateway ? readAutonomy(gateway, id, 30) : undefined,
    manager && s.wallet ? readWallet(s.wallet, id) : undefined,

    token?.then((t) => (t ? readActivity(s.activity!, t) : undefined)),
    manager
      ? token?.then((t) =>
          t ? optional(readEvaluations(s.activity!, t)) : undefined,
        )
      : undefined,
    manager
      ? token?.then((t) =>
          t ? optional(readRegistry(s.activity!, t)) : undefined,
        )
      : undefined,
    manager
      ? optional(new AuditLog(s.colors).forWorkspace(id, { limit: 50, ...(viewer ? {personalOwner:viewer} : {}) }))
      : undefined,
    // Only aggregate the authenticated personal owner's own account events.
    // Audit pagination must never cap a day's totals.
    viewer ? optional(sql<{bucket:number; outcome:string; total:number}>`
      select cast("at" / 86400000 as integer) as bucket, "outcome", count(*) as total
      from "auditLog" where "userId"=${viewer} and "organizationId" is null
      and "action" in ('sign_in','sign_in.failed','sign_in.locked')
      and "at" between ${since} and ${now}
      group by bucket, "outcome"`.execute(s.colors)) : undefined,
    manager ? optional(listInstallations(db, id)) : undefined,
    optional(
      sql<{
        agentId: string;
        color: string;
      }>`select "agentId","color" from "agentColor" where "organizationId"=${id} and "color" is not null`.execute(
        s.colors,
      ),
    ),
    s.files && optional(fileSummary(s.files)),
  ]);
  const colors = new Map(palette?.rows.map((x) => [x.agentId, x.color]));
  const names = new Map<string, string>(catalog.map((p) => [p.id, p.name]));
  const items: Item[] = [];

  const waiting =
    queue && "rows" in queue
      ? queue.rows.filter((d) => isWaiting(d, now))
      : undefined;
  const seen = new Set<string>();
  for (const d of [
    ...(waiting ?? []),
    ...(history && "rows" in history ? history.rows : []),
  ]) {
    if (seen.has(d.id)) continue;
    const pending = waiting?.some((w) => w.id === d.id);
    if (
      !pending &&
      !manager &&
      !(
        d.decision === "require_approval" &&
        d.handle &&
        d.status &&
        d.status !== "held"
      )
    )
      continue;
    seen.add(d.id);
    items.push({
      id: "decision/" + d.id,
      at: d.at,
      source: names.get(d.app) ?? d.app,
      title: words(d.tool),
      group: pending ? "Needs a decision" : "Decisions",
      state: standing(d, now).word,
      expires: d.expiresAt,
      subject: d.action.target ?? d.action.effect,
      trace: manager ? d.traceId : undefined,
      agent: d.principal.kind === "agent" ? d.principal.id : undefined,
      actor: d.principal.kind,
      reason: [
        d.action.irreversible ? "This action cannot be undone." : "",
        pending ? "Required — " + needs(d) : "",
        manager ? d.reasons.map((r) => r.message).join(" ") : "",
      ]
        .filter(Boolean)
        .join(" "),
      approval: d.handle,
      href: d.handle
        ? base + "/approvals/" + encodeURIComponent(d.handle)
        : base + "/autonomy/decisions/" + encodeURIComponent(d.id),
    });
  }
  for (const e of events ?? []) {
    const app = sourceApp(e.source);
    const check =
      /^com[.]admetos[.][a-z][a-z0-9-]*[.]verification[.](passed|failed)$/.exec(
        e.type,
      );
    if (manager) {
      items.push({
        id: "activity/" + e.id,
        at: e.time,
        source: names.get(app) ?? app,
        title: words(e.type.split(".").slice(3).join(" ")),
        group: check ? "Checks" : "Events",
        subject: e.subject ?? "",
        state: check ? words(check[1]!) : "Recorded",
        trace: e.traceId ?? undefined,
        href: base + "/activity",
      });
    }
    if (
      sourceApp(e.source) !== "agents" ||
      ![
        "com.admetos.agents.turn.completed",
        "com.admetos.agents.turn.failed",
      ].includes(e.type)
    )
      continue;
    items.push({
      id: "event/" + e.id,
      at: e.time,
      title: words(e.type.split(".").pop()!),
      source: "Admetos",
      group: "Runs",
      subject: e.subject ?? "",
      state: e.type.endsWith(".completed") ? "Completed" : "Failed",
      trace: manager ? (e.traceId ?? undefined) : undefined,
      href: base + "/activity",
    });
  }
  return {
    files,
    workspace: { id: space.id, slug: space.slug, name: space.name, personal: space.personal, role: s.role },
    signIns: daily?.rows.map(r=>({
      at: new Date(Number(r.bucket)*86400000).toISOString(),
      success: r.outcome==="success", value: Number(r.total)
    })),
    hasPoggle: !!(viewer && s.owner && s.hasPoggle),
    spaces: s.spaces.map(({ slug, name }) => ({ slug, name })),
    manager,
    owner: s.owner,
    asOf: new Date(now).toISOString(),
    sources: {
      activity: !!events,
      approvals: !!waiting,
      history: !!history && "rows" in history,
      runtime: s.runtime,
      connections: s.connections,
      composio: s.composio,
    },
    evaluations,
    registry,
    audit: audit && {
      partial: audit.next != null,
      rows: audit.entries.map(({ id, at, action, outcome }) => ({
        id,
        at: new Date(at).toISOString(),
        action: words(action),
        outcome: words(outcome),
      })),
    },
    installations: apps?.map(({ appId, scopes, subscribes }) => ({
      name: names.get(appId) ?? appId,
      appId,
      scopes,
      subscribes: subscribes ?? null,
    })),
    items: items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    agents: agents.map((a) => ({
      id: a.agentId,
      name: a.name,
      revoked: a.revoked,
      color: colors.get(a.agentId),
      calls: meter?.agents.find((m) => m.agentId === a.agentId)?.calls,
    })),
    usage: meter && {
      days: meter.days,
      calls: meter.calls,
      asked: meter.asked,
      denied: meter.decisions.denied,
      changes: meter.changes,
      decisions: meter.decisions,
      approvals: meter.approvals,
      agents: meter.agents,
    },
    billing: wallet && {
      days: wallet.spend.days,
      spent: wallet.spend.totalMicros,
      available: wallet.wallet.availableMicros,
      breakdown: wallet.spend.byApp.map((x) => ({
        name: names.get(x.app) ?? x.app,
        micros: x.micros,
      })),
    },
  };
}
