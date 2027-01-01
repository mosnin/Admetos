import type {
  ResidentSpec,
  ResidentView,
  ResidentTurnView,
  Wake,
} from "../../packages/contracts/src/residents";
export type Agent = ResidentView;
export type Spec = ResidentSpec;
export type Trigger = Wake;
export type Run = ResidentTurnView & { agent: string; parent?: string };
export type EventRow = {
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
  page?: string;
  expires?: string;
};
export type Assessment = {
  id: string;
  name: string | null;
  agentIds: string[];
  urns: string[];
  passed: number;
  failed: number;
  suites: { suite: string; passed: number; failed: number }[];
  claims: {
    made: number;
    open: number;
    counts: {
      met: number;
      missed: number;
      refuted: number;
      unevaluable: number;
    };
  };
  score: number | null;
  evidence?: {
    state: string;
    graded: number;
    lower: number | null;
    upper: number | null;
    cost: number | null;
    currency: string;
    capabilities: {
      name: string;
      open: number;
      graded: number;
      rate: number | null;
    }[];
  };
  window: { from: string; to: string };
  truncated: boolean;
};
export type RegistryAgent = {
  id: string;
  name: string;
  status: string;
  health: string;
  governance: string;
  lastActiveAt: string | null;
  unresolved: number;
  records: {
    urn: string;
    app: string;
    platform: string;
    source: string;
    status: string;
    health: string;
    governance: string;
    pending: boolean;
  }[];
};
export type Cloud = {
  account?: {name: string; email: string};
  files?: {
    usage?: { bytes: number; reservedBytes: number; quota: number; writesHeld: boolean; freeBytes: number; maxFileBytes: number };
    recent?: { name: string; urn: string; bytes: number }[];
  };
  registry?: { partial: boolean; entries: RegistryAgent[] };
  audit?: {
    partial: boolean;
    rows: { id: string; at: string; action: string; outcome: string }[];
  };
  installations?: {
    name: string;
    appId: string;
    scopes: string[];
    subscribes: string[] | null;
  }[];
  evaluations?: { days: number; partial: boolean; entries: Assessment[] };

  subject: string;
  residents: Agent[];
  runs: Run[];
  incomplete?: boolean;
  workspace: { id?: string; slug: string; name: string; personal?: boolean; role?: string };
  signIns?: { at: string; success: boolean; value: number }[];
  hasPoggle?: boolean;
  spaces: { name: string; slug: string }[];
  manager: boolean;
  owner: boolean;
  asOf: string;
  sources: {
    activity: boolean;
    approvals: boolean;
    history?: boolean;
    runtime: boolean;
    composio: boolean;
    connections: boolean;
  };
  agents: {
    name: string;
    id: string;
    revoked: boolean;
    color?: string;
    calls?: number;
  }[];
  items: EventRow[];
  usage?: {
    days: number;
    calls: number;
    changes: number;
    asked: number;
    denied: number;
    decisions: {
      allowed: number;
      denied: number;
      held: number;
      unavailable: number;
    };
    approvals: { answered: number; lapsed: number; median: string | null };
    agents: {
      agentId: string;
      calls: number;
      records: number;
      sends: number;
      deletes: number;
      daysOverBudget: number;
    }[];
  };
  billing?: {
    days: number;
    spent: number;
    available: number;
    breakdown: { name: string; micros: number }[];
  };
};
export type Provider = (op: Record<string, unknown>) => Promise<unknown>;
export const day = (iso: string) => new Date(iso).toISOString().slice(0, 10);
export const date = (iso: string, time = false) =>
  new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
    ...(time
      ? { hour: "numeric", minute: "2-digit", timeZoneName: "short" }
      : {}),
  });
export const money = (m: number) =>
  (m / 1000000).toLocaleString("en-US", { style: "currency", currency: "USD" });
export const waiting = "Needs a decision";
export const reviewable = (item: EventRow) =>
  item.group === waiting &&
  (!item.expires || Date.parse(item.expires) > Date.now());
export function series(
  items: { at: string; value?: number }[],
  end: string,
  span: number,
) {
  const first = Date.parse(day(end)) - (span - 1) * 86400000;
  const counts = new Map<string, number>();
  for (const r of items)
    counts.set(day(r.at), (counts.get(day(r.at)) ?? 0) + (r.value ?? 1));
  return Array.from({ length: span }, (_, i) => {
    const key = new Date(first + i * 86400000).toISOString().slice(0, 10);
    const prior = new Date(first + (i - span) * 86400000)
      .toISOString()
      .slice(0, 10);
    return {
      date: new Date(key + "T12:00:00"),
      key,
      prior,
      count: counts.get(key) ?? 0,
      previous: counts.get(prior) ?? 0,
    };
  });
}
export const completed = "com.admetos.agents.turn.completed";
export const nowUTC = () => new Date().toISOString();
export const titleCase = (s: string) =>
  s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
export const states = {
  running: "Running",
  approved: "Approved",
  proposed: "Proposed",
  declined: "Declined",
  cancelled: "Cancelled",
  approval: "Needs approval",
  completed: "Completed",
  failed: "Failed",
  indeterminate: "Unconfirmed",
  resting: "Limit reached",
  fenced: "Interrupted",
};
export function triggerName(w: Trigger | undefined, all: Agent[]): string {
  if (!w) return "On demand";
  if (w.kind === "mention") return "When mentioned";
  if (w.kind === "quiet")
    return "After " + Math.round(w.afterSeconds / 60) + " min without activity";
  if (w.kind === "schedule") {
    const m = w.cron.match(/^(\d+) (\d+) \* \* \*$/);
    if (m)
      return (
        "Daily at " +
        m[2].padStart(2, "0") +
        ":" +
        m[1].padStart(2, "0") +
        " UTC"
      );
    if (w.cron === "0 * * * *") return "Every hour";
    if (w.cron === "0 */4 * * *") return "Every 4 hours";
    return w.cron + " UTC";
  }
  const parent = all.find((x) => x.urn === w.subject);
  return w.type === completed && parent
    ? "After " + parent.name
    : w.type === "com.admetos.drive.file.created"
      ? "New file"
      : w.type.startsWith("com.admetos.preview.")
        ? titleCase(w.type.split(".").pop()!)
        : titleCase(w.type.split(".").slice(3).join(" "));
}
export function ancestors(id: string, agents: Agent[]) {
  const a = agents.find((x) => x.id === id),
    seen = new Set<string>();
  const walk = (agent: Agent) => {
    for (const w of agent.wakes) {
      if (w.kind !== "event" || w.type !== completed) continue;
      const upstream = agents.find((v) => v.urn === w.subject);
      if (upstream && !seen.has(upstream.id)) {
        seen.add(upstream.id);
        walk(upstream);
      }
    }
  };
  if (a) walk(a);
  return seen;
}
export function status(a: Agent, asOf: string) {
  if (a.state !== "active") return titleCase(a.state);
  if (a.asking) return "Waiting for you";
  if (a.running) return "Running";
  if (
    a.usage.day === day(asOf) &&
    (a.usage.microsToday >= a.budget.microsPerDay ||
      a.usage.turnsToday >= a.budget.turnsPerDay)
  )
    return "Limit reached";
  if (a.health === "failing" || a.health === "degraded")
    return titleCase(a.health);
  return a.pending ? "Queued" : "Ready";
}
export const newest = (a: Run, b: Run) => b.turn.startedAt - a.turn.startedAt;
export const byDay = (runs: Run[], end: string, span: number, metric: string) =>
  series(
    runs.map(({ turn: t }) => ({
      at: new Date(t.startedAt).toISOString(),
      value:
        metric === "Tool calls"
          ? t.toolCalls
          : metric === "Spend"
            ? t.micros
            : 1,
    })),
    end,
    span,
  );
export const supported: Record<string, string> = {
  github: "GitHub",
  slack: "Slack",
  gmail: "Gmail",
  googledrive: "Google Drive",
  linear: "Linear",
  notion: "Notion",
  googlecalendar: "Google Calendar",
  discord: "Discord",
  dropbox: "Dropbox",
  figma: "Figma",
  gitlab: "GitLab",
  googlemeet: "Google Meet",
  jira: "Jira",
  microsoftteams: "Microsoft Teams",
  telegram: "Telegram",
  cloudflare: "Cloudflare",
  trello: "Trello",
  vercel: "Vercel",
  youtube: "YouTube",
  zoom: "Zoom",
  stripe: "Stripe",
};
export type Connected = { slug: string; id: string };
export type TriggerChoice = {
  slug: string;
  name: string;
  fields: { name: string; label: string; required: boolean; type: string }[];
};
export type Example = {
  load: (slug: string) => Cloud;
  agents: Provider;
  integrations: Provider;
  answer: (id: string, accept: boolean) => void;
  reset: () => void;
  triggers: () => { type: string; name: string }[];
};

// One edge per explicitly named completion trigger. A shared tool, model or trace does not establish a dependency.
export function paths(agents: Agent[]) {
  const children = new Map<string, Agent[]>(),
    linked = new Set<string>();
  const lookup = new Map(agents.map((a) => [a.urn, a]));
  for (const a of agents)
    for (const w of a.wakes) {
      if (w.kind !== "event" || w.type !== completed || !w.subject) continue;
      const parent = lookup.get(w.subject);
      if (!parent || parent === a) continue;
      const sub = children.get(parent.id) || [];
      if (!sub.includes(a)) sub.push(a);
      children.set(parent.id, sub);
      linked.add(a.id);
    }
  const result: Agent[][] = [],
    seen = new Set<string>();
  function add(a: Agent, chain: Agent[]) {
    const next = [...chain, a];
    seen.add(a.id);
    const kids = (children.get(a.id) || []).filter((k) => !seen.has(k.id));
    if (!kids.length) {
      result.push(next);
      return;
    }
    for (const k of kids) if (!seen.has(k.id)) add(k, next);
  }
  for (const a of agents) if (!linked.has(a.id)) add(a, []);
  for (const a of agents) if (!seen.has(a.id)) add(a, []);
  return result;
}

export const time = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
export const elapsed = (r: Run) =>
  r.turn.endedAt === undefined || r.turn.endedAt < r.turn.startedAt
    ? null
    : r.turn.endedAt - r.turn.startedAt;
export const seconds = (ms: number | null) =>
  ms == null
    ? "Running"
    : ms < 1000
      ? ms + " ms"
      : (ms / 1000).toFixed(1) + " s";
export function durations(runs: Run[]) {
  const times = runs
    .map(elapsed)
    .filter((x): x is number => x !== null)
    .sort((a, b) => a - b);
  if (!times.length) return [];
  const middle = Math.floor(times.length / 2);
  const median =
    times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
  return [median, times[Math.ceil(times.length * 0.95) - 1]];
}
export function belongs(e: Assessment, a: Agent) {
  return (
    e.urns.includes(a.urn) || (!!a.agentId && e.agentIds.includes(a.agentId))
  );
}
export const rate = (v: { passed: number; failed: number }) =>
  v.passed + v.failed
    ? (v.passed / (v.passed + v.failed)).toLocaleString("en-US", {
        style: "percent",
        maximumFractionDigits: 1,
      })
    : "No checks";
export function related(check: EventRow, a: Agent) {
  return (
    check.agent === a.id ||
    (!!a.agentId && check.agent === a.agentId) ||
    check.subject === a.urn ||
    (!!a.agentId && check.subject === "urn:admetos:govern:agent:" + a.agentId)
  );
}
export function relatedRun(check: EventRow, rows: Run[], agents: Agent[]) {
  if (!check.trace) return;
  const hits = rows.filter(
    (r) =>
      r.turn.traceId === check.trace &&
      agents.some((a) => a.id === r.agent && related(check, a)),
  );
  return hits.length === 1 ? hits[0] : undefined;
}
