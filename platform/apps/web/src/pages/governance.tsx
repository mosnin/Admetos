import { InlineAction, RowAction } from "../components/actions";
// Screen: an owner or admin asks "what did my agents ask, and what may they do without asking?". Primary:
// answer a held call. Four views, one route each: the asks (waiting and decided), standing mandates, the
// rules, and the audit trail. The full queue and the audit export live in the Accounts console.
import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import type { Agent, Approval, AuditEntry, Mandate, Policy } from "../client/types";
import { ApprovalQueue } from "./files/approval-queue";
import { ApprovalSheet, EFFECT_CHIP, useVote } from "../components/approval";
import { Orb } from "../components/agent";
import { BrandLogo } from "../components/brand-logo";
import { Bot, CircleCheck as CheckCircle, CircleError as ErrorCircle, Globe, ShieldCheck as Governance, WorkspaceHourglass as Hourglass, CircleSubtract as Stopped, Wallet } from "@orbit/core/icons";
import { type Column, DataTable, Facts, FilterMenu, PageHead, RowMenu, SearchField, Section, StatTile, TableFoot, TickMeter, useListing } from "../components/data";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { Avatar, Badge, type BadgeTone, buttonCls, Empty, Segmented } from "../components/ui";
import { intentKey, useClient, useOnline, useResource } from "../lib/data";
import { appName, left, money, now, reachesOutTo, stamp } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { useShell } from "../shell";
import { EmptyNote } from "../components/page";
import { Sheet } from "../components/sheet";

type View = "asks" | "mandates" | "rules" | "audit";
const VIEWS: { value: View; label: string }[] = [
  { value: "asks", label: "Asks" },
  { value: "mandates", label: "Mandates" },
  { value: "rules", label: "Rules" },
  { value: "audit", label: "Audit" },
];

export function decidedWord(a: Pick<Approval, "status">): string {
  return { pending: "Waiting", approved: "Approved", denied: "Denied", expired: "Expired", executed: "Ran", failed: "Failed", refused: "Refused" }[a.status];
}
const DECIDED_TONE: Record<Approval["status"], BadgeTone> = { pending: "warn", approved: "live", executed: "live", denied: "danger", failed: "danger", refused: "danger", expired: "muted" };

/** The line under the title: what waits, what is at stake, what runs out soon. */
export function approvalsSummary(waiting: Approval[]): string {
  if (!waiting.length) return "Nothing waits on you";
  const mine = waiting.filter((a) => a.mayVote).length;
  const stake = waiting.reduce((n, a) => n + (a.costMicros ?? 0), 0);
  const soon = waiting.filter((a) => Date.parse(a.expiresAt) - now() < 60 * 60_000).length;
  return [
    `${waiting.length} held ${waiting.length === 1 ? "call" : "calls"}${mine ? `, ${mine} ${mine === 1 ? "waits" : "wait"} on you` : ""}`,
    stake ? `up to ${money(stake)} at stake` : null,
    soon ? `${soon} ${soon === 1 ? "expires" : "expire"} within the hour` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function GovernancePage() {
  const { viewer } = useShell();
  const location = useLocation();
  const navigate = useNavigate();
  const view: View = location.pathname.endsWith("/mandates") ? "mandates" : location.pathname.endsWith("/rules") ? "rules" : location.pathname.endsWith("/audit") ? "audit" : "asks";
  const waiting = useResource("approvals:waiting", (c) => c.approvals("waiting"));
  const queue = viewer ? accountsUrl(viewer.workspace, "approvals") : undefined;
  const audit = viewer ? accountsUrl(viewer.workspace, "audit") : undefined;
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead
          title="Approvals"
          sub={waiting.status === "ready" ? approvalsSummary(waiting.data) : " "}
          actions={
            queue ? (
              <a href={view === "audit" ? audit : queue} className={buttonCls("secondary", "sm")}>
                {view === "audit" ? "Full log in Accounts" : "Full queue in Accounts"}
              </a>
            ) : null
          }
        />
        <div className="vtabs">
          <Segmented label="Approvals views" value={view} onChange={(v) => navigate(v === "asks" ? "/governance" : `/governance/${v}`)} options={VIEWS} />
        </div>
        {view === "asks" && <ApprovalQueue compact />}
        {view === "asks" ? <Asks queue={queue ?? "#"} /> : view === "mandates" ? <Mandates /> : view === "rules" ? <Rules /> : <Audit />}
      </div>
    </div>
  );
}

type AskTab = "waiting" | "decided" | "all";
const ASK_TABS: Record<AskTab, (a: Approval) => boolean> = { waiting: (a) => a.status === "pending", decided: (a) => a.status !== "pending", all: () => true };
const ASK_LABEL: Record<AskTab, string> = { waiting: "Waiting", decided: "Decided", all: "All" };
const EFFECTS: { value: "any" | Approval["effect"]; label: string }[] = [
  { value: "any", label: "Any effect" },
  { value: "external", label: "Reaches outside" },
  { value: "destructive", label: "Destructive" },
  { value: "write", label: "Changes records" },
  { value: "read", label: "Reads only" },
];

function Asks({ queue }: { queue: string }) {
  const waiting = useResource("approvals:waiting", (c) => c.approvals("waiting"));
  const decided = useResource("approvals:decided", (c) => c.approvals("decided"));
  const [params, setParams] = useSearchParams();
  const [effect, setEffect] = useState<"any" | Approval["effect"]>("any");
  const [agent, setAgent] = useState("any");
  const all = useMemo(
    () => [...[...(waiting.data ?? [])].sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt)), ...[...(decided.data ?? [])].sort((a, b) => Date.parse(b.requestedAt) - Date.parse(a.requestedAt))],
    [waiting.data, decided.data],
  );
  const agents = useMemo(() => [...new Map(all.map((a) => [a.agent.id, a.agent.name])).entries()], [all]);
  const narrowed = useMemo(() => all.filter((a) => (effect === "any" || a.effect === effect) && (agent === "any" || a.agent.id === agent)), [all, effect, agent]);
  const l = useListing(narrowed, { tabs: ASK_TABS, initial: "waiting" as AskTab, text: (a) => `${a.summary} ${a.agent.name} ${a.tool} ${appName(a.app)}`, size: 10 });
  const deep = params.get("approval");
  const open = deep ? (all.find((a) => a.handle === deep) ?? null) : null;
  const show = (a: Approval) => setParams({ approval: a.handle });
  const resolve = (a: Approval) => {
    if (waiting.status !== "ready") return;
    waiting.set(waiting.data.map((w) => (w.handle === a.handle ? a : w)).filter((w) => w.status === "pending"));
    if (a.status !== "pending" && decided.status === "ready") decided.set([a, ...decided.data]);
  };
  const columns: Column<Approval>[] = [
    {
      key: "call",
      header: "Call",
      width: "34%",
      phone: "title",
      cell: (a) => {
        const target = reachesOutTo(a.tool);
        return (
          <InlineAction type="button" className="cell-link w-full text-left" onClick={() => show(a)}>
            <BrandLogo brand={target ?? a.app} size={28} />
            <span className="min-w-0">
              <span className="cell-t">{a.summary}</span>
              <span className="cell-s">
                {target ? `${appName(target)} via ${appName(a.app)}` : appName(a.app)} · <span className="font-mono">{a.tool}</span>
              </span>
            </span>
          </InlineAction>
        );
      },
    },
    {
      key: "agent",
      header: "Agent",
      width: "15%",
      phone: "meta",
      cell: (a) => (
        <Link to={`/agents/${a.agent.id}`} className="inline-flex max-w-full min-w-0 items-center gap-2 hover:underline">
          <Orb agent={{ id: a.agent.id, state: a.status === "pending" ? "working" : "idle" }} size={20} />
          <span className="truncate">{a.agent.name}</span>
        </Link>
      ),
    },
    { key: "effect", header: "Effect", width: "13%", hide: "lg", cell: (a) => <Badge tone={EFFECT_CHIP[a.effect].tone}>{EFFECT_CHIP[a.effect].word}</Badge> },
    { key: "cost", header: "Up to", width: "8%", align: "end", hide: "md", cell: (a) => (a.costMicros ? money(a.costMicros) : <span className="text-faint">None</span>) },
    {
      key: "when",
      header: "Time",
      width: "11%",
      hide: "md",
      cell: (a) =>
        a.status === "pending" ? (
          <Badge tone={Date.parse(a.expiresAt) - now() < 60 * 60_000 ? "warn" : "muted"} icon={Hourglass}>
            {left(a.expiresAt)}
          </Badge>
        ) : (
          <span className="tabular text-muted-foreground">{stamp(a.requestedAt)}</span>
        ),
    },
    { key: "decide", header: "Decision", width: "19%", phone: "meta-end", cell: (a) => <Decide a={a} onDone={resolve} /> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (a) => (
        <RowMenu
          label={`Actions for ${a.summary}`}
          items={[
            { label: "Details", onSelect: () => show(a) },
            { label: `Open ${a.agent.name.length > 24 ? "the agent" : a.agent.name}`, href: `/agents/${a.agent.id}` },
            { label: "Copy approval id", onSelect: () => void navigator.clipboard?.writeText(a.handle) },
          ]}
        />
      ),
    },
  ];
  return (
    <>
      <Load r={waiting} rows={6}>
        {(list) => <AskKpis waiting={list} decided={decided.data ?? []} />}
      </Load>
      <Section title="Held calls" meta={`Soonest to expire first · showing ${l.shown.length} of ${l.rows.length}`} flush>
        <div className="tbar">
          <Segmented label="Calls by state" value={l.tab} onChange={l.setTab} options={(Object.keys(ASK_TABS) as AskTab[]).map((t) => ({ value: t, label: ASK_LABEL[t], count: l.count(t) }))} />
          <div className="tbar-r">
            <SearchField label="Search calls" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
            <FilterMenu
              label="Effect"
              value={effect}
              options={EFFECTS}
              onChange={(v) => {
                setEffect(v);
                l.reset();
              }}
            />
            <FilterMenu
              label="Agent"
              value={agent}
              options={[{ value: "any", label: "Every agent" }, ...agents.map(([id, name]) => ({ value: id, label: name }))]}
              onChange={(v) => {
                setAgent(v);
                l.reset();
              }}
            />
          </div>
        </div>
        {waiting.status === "loading" ? null : l.shown.length ? (
          <DataTable label="Held calls" columns={columns} rows={l.shown} rowKey={(a) => a.handle} rowState={(a) => a.status} />
        ) : (
          <EmptyNote>{l.q ? `No call matches “${l.q}”.` : l.tab === "waiting" ? "Nothing is waiting. When an agent asks before it acts, it shows up here." : "Nothing decided yet."}</EmptyNote>
        )}
        <TableFoot shown={l.shown.length} total={l.rows.length} note={`${narrowed.filter((a) => !a.undoable && a.status === "pending").length} waiting cannot be undone`} page={l.page} pages={l.pages} onPage={l.setPage} />
      </Section>
      <ApprovalSheet a={open} onClose={() => setParams({}, { replace: true })} onDone={resolve} queueHref={queue} />
    </>
  );
}

/** The decision cell: the vote when it is the viewer's to give, otherwise where the call stands. */
function Decide({ a, onDone }: { a: Approval; onDone: (a: Approval) => void }) {
  const { vote, busy, online } = useVote(onDone);
  if (a.status !== "pending") return <Badge tone={DECIDED_TONE[a.status]}>{decidedWord(a)}</Badge>;
  if (!a.mayVote) return <Badge tone="muted">{a.votesNeeded > 0 ? `${a.votesNeeded} more needed` : "Waiting"}</Badge>;
  return (
    <span className="inline-flex items-center gap-1.5">
      <RowAction type="button" className={buttonCls("ghost", "sm")} disabled={!online || busy !== null} onClick={() => vote(a, "deny")}>
        Deny
      </RowAction>
      <RowAction type="button" className={buttonCls("primary", "sm")} disabled={!online || busy !== null} onClick={() => vote(a, "approve")} aria-label={`Approve: ${a.summary}`}>
        {a.votesNeeded > 1 ? `Approve, 1 of ${a.votesNeeded}` : "Approve"}
      </RowAction>
    </span>
  );
}

function AskKpis({ waiting, decided }: { waiting: Approval[]; decided: Approval[] }) {
  const mine = waiting.filter((a) => a.mayVote);
  const soonest = [...waiting].sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))[0];
  const stake = waiting.reduce((n, a) => n + (a.costMicros ?? 0), 0);
  const noUndo = waiting.filter((a) => !a.undoable).length;
  const yes = decided.filter((a) => a.status === "approved" || a.status === "executed").length;
  const no = decided.filter((a) => a.status === "denied" || a.status === "refused").length;
  const askers = [...waiting, ...decided].reduce((m, a) => m.set(a.agent.id, { agent: a.agent, n: (m.get(a.agent.id)?.n ?? 0) + 1 }), new Map<string, { agent: Approval["agent"]; n: number }>());
  const top = [...askers.values()].sort((a, b) => b.n - a.n);
  return (
    <div className="kpis">
      <StatTile icon={Governance} label="Waiting on you" tone={mine.length ? "attention" : undefined} value={<LiveNumber value={mine.length} />} foot={soonest ? `Next expires in ${left(soonest.expiresAt).replace(/ left$/, "")}` : "Nothing is held"} />
      <StatTile icon={Wallet} label="At stake" value={<LiveNumber value={stake / 1_000_000} format={{ style: "currency", currency: "USD" }} />} foot={noUndo ? `${noUndo} cannot be undone` : "All of it can be undone"} tone={noUndo ? "danger" : undefined} />
      <StatTile
        icon={CheckCircle}
        label="Approved, 30 days"
        value={decided.length ? <LiveNumber value={yes / decided.length} format={{ style: "percent" }} /> : "None yet"}
        meter={decided.length ? <TickMeter value={yes} max={decided.length} label={`${yes} of ${decided.length} approved`} tone="success" /> : null}
        foot={decided.length ? `${yes} approved, ${no} denied, ${decided.length - yes - no} expired or failed` : "Nothing decided yet"}
      />
      <StatTile
        icon={Hourglass}
        label="Asks most"
        value={top[0] ? <span className="block truncate text-[inherit]">{top[0].agent.name}</span> : "No one"}
        meter={
          top.length ? (
            <span className="orbs" aria-label={`Asked by ${top.map((t) => t.agent.name).join(", ")}`}>
              {top.slice(0, 6).map((t) => (
                <Orb key={t.agent.id} agent={{ id: t.agent.id, state: "idle" }} size={20} />
              ))}
            </span>
          ) : null
        }
        foot={top[0] ? `${top[0].n} ${top[0].n === 1 ? "ask" : "asks"} in 30 days` : "No agent has asked"}
      />
    </div>
  );
}

type MandateTab = "granted" | "revoked" | "all";
const MANDATE_TABS: Record<MandateTab, (m: Mandate) => boolean> = { granted: (m) => m.status === "granted", revoked: (m) => m.status === "revoked", all: () => true };
const MANDATE_LABEL: Record<MandateTab, string> = { granted: "Standing", revoked: "Revoked", all: "All" };
const until = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function Mandates() {
  const r = useResource("mandates", (c) => c.mandates());
  const client = useClient();
  const online = useOnline();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const l = useListing(r.data ?? [], { tabs: MANDATE_TABS, initial: "granted" as MandateTab, text: (m) => `${m.agent.name} ${m.tools.join(" ")} ${m.limits} ${m.grantedBy}`, size: 10 });
  const focus = params.get("mandate");
  const open = focus ? ((r.data ?? []).find((m) => m.id === focus) ?? null) : null;
  const revoke = async (m: Mandate) => {
    if (r.status !== "ready") return;
    setBusy(m.id);
    setError(null);
    try {
      const next = await client.revokeMandate(m.id, intentKey());
      r.set(r.data.map((x) => (x.id === m.id ? next : x)));
    } catch {
      setError(`The mandate for ${m.agent.name} was not revoked. Try again.`);
    } finally {
      setBusy(null);
    }
  };
  const columns: Column<Mandate>[] = [
    {
      key: "agent",
      header: "Agent",
      width: "24%",
      phone: "title",
      cell: (m) => (
        <InlineAction type="button" className="cell-link w-full text-left" onClick={() => setParams({ mandate: m.id })}>
          <Orb agent={{ id: m.agent.id }} size={32} />
          <span className="min-w-0">
            <span className="cell-t">{m.agent.name}</span>
            <span className="cell-s">Granted by {m.grantedBy}</span>
          </span>
        </InlineAction>
      ),
    },
    {
      key: "tools",
      header: "May",
      width: "30%",
      phone: "meta",
      cell: (m) => (
        <span className="block truncate font-mono text-[0.75rem] text-muted-foreground" title={m.tools.join(", ")}>
          {m.tools.join(", ")}
        </span>
      ),
    },
    { key: "limits", header: "Within", width: "16%", hide: "md", cell: (m) => <span className="block truncate">{m.limits}</span> },
    {
      key: "used",
      header: "Used",
      width: "14%",
      hide: "lg",
      cell: (m) => (
        <span className="inline-flex items-center gap-2">
          <TickMeter value={m.usedShare} max={1} ticks={12} label={`${Math.round(m.usedShare * 100)}% used`} tone={m.usedShare > 0.9 ? "warning" : "ink"} />
          <span className="t-meta tabular text-muted-foreground">{Math.round(m.usedShare * 100)}%</span>
        </span>
      ),
    },
    {
      key: "until",
      header: "Until",
      width: "10%",
      phone: "meta-end",
      cell: (m) => (m.status === "revoked" ? <Badge tone="muted">Revoked</Badge> : Date.parse(m.expiresAt) - now() < 86_400_000 ? <Badge tone="warn">{left(m.expiresAt)}</Badge> : <span className="tabular text-muted-foreground">{until(m.expiresAt)}</span>),
    },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (m) => (
        <RowMenu
          label={`Actions for ${m.agent.name}'s mandate`}
          items={[
            { label: "Details", onSelect: () => setParams({ mandate: m.id }) },
            { label: `Open ${m.agent.name.length > 24 ? "the agent" : m.agent.name}`, href: `/agents/${m.agent.id}` },
            ...(m.status === "granted" && online && busy === null ? [{ label: "Revoke", danger: true, onSelect: () => void revoke(m) }] : []),
          ]}
        />
      ),
    },
  ];
  return (
    <Load r={r} rows={6}>
      {(list) =>
        list.length ? (
          <Section title="Mandates" meta={`${list.filter((m) => m.status === "granted").length} standing · ${list.filter((m) => m.status === "granted" && m.usedShare > 0.9).length} nearly used up`} flush>
            {error ? (
              <p role="alert" className="t-meta px-4 pb-2 text-destructive">
                {error}
              </p>
            ) : null}
            <div className="tbar">
              <Segmented label="Mandates by state" value={l.tab} onChange={l.setTab} options={(Object.keys(MANDATE_TABS) as MandateTab[]).map((t) => ({ value: t, label: MANDATE_LABEL[t], count: l.count(t) }))} />
              <div className="tbar-r">
                <SearchField label="Search mandates" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
              </div>
            </div>
            {l.shown.length ? <DataTable label="Mandates" columns={columns} rows={l.shown} rowKey={(m) => m.id} lead={42} /> : <EmptyNote>{l.q ? `No mandate matches “${l.q}”.` : `No ${MANDATE_LABEL[l.tab].toLowerCase()} mandates.`}</EmptyNote>}
            <TableFoot shown={l.shown.length} total={l.rows.length} page={l.page} pages={l.pages} onPage={l.setPage} />
            <Sheet
              open={open !== null}
              onClose={() => setParams({}, { replace: true })}
              title="Mandate"
              footer={
                open && open.status === "granted" ? (
                  <RowAction type="button" className={buttonCls("secondary", "md", "text-destructive")} disabled={!online || busy !== null} onClick={() => void revoke(open)}>
                    Revoke
                  </RowAction>
                ) : null
              }
            >
              {open ? (
                <>
                  <p className="px-5 pt-4 pb-1 text-[15px]">
                    {open.agent.name} may use {open.tools.length === 1 ? "one tool" : `${open.tools.length} tools`} without asking, within {open.limits}.
                  </p>
                  <Facts
                    rows={[
                      ["Status", open.status === "granted" ? <Badge key="s" tone="live">Standing</Badge> : <Badge key="s">Revoked</Badge>],
                      ["Tools", <span key="t" className="font-mono text-[0.75rem]">{open.tools.join(", ")}</span>],
                      ["Within", open.limits],
                      ["Used", `${Math.round(open.usedShare * 100)}%`],
                      ["Until", stamp(open.expiresAt)],
                      ["Granted by", open.grantedBy],
                    ]}
                  />
                </>
              ) : null}
            </Sheet>
          </Section>
        ) : (
          <Empty title="No standing mandates">A mandate lets an agent repeat an approved kind of work within limits, without asking each time.</Empty>
        )
      }
    </Load>
  );
}

type RuleTab = "all" | Policy["decision"];
const RULE_TABS: Record<RuleTab, (p: Policy) => boolean> = { all: () => true, allow: (p) => p.decision === "allow", hold: (p) => p.decision === "hold", deny: (p) => p.decision === "deny" };
const DECISION: Record<Policy["decision"], { word: string; tone: BadgeTone }> = { allow: { word: "Allow", tone: "live" }, hold: { word: "Ask first", tone: "warn" }, deny: { word: "Never", tone: "danger" } };

function Rules() {
  const r = useResource("policies", (c) => c.policies());
  const [open, setOpen] = useState<Policy | null>(null);
  const l = useListing(r.data ?? [], { tabs: RULE_TABS, initial: "all" as RuleTab, text: (p) => `${p.name} ${p.reading}`, size: 12 });
  const columns: Column<Policy>[] = [
    {
      key: "rule",
      header: "Rule",
      width: "62%",
      phone: "title",
      cell: (p) => (
        <RowAction type="button" className="w-full min-w-0 text-left" onClick={() => setOpen(p)}>
          <span className="cell-t">{p.name}</span>
          <span className="cell-s">{p.reading}</span>
        </RowAction>
      ),
    },
    { key: "decision", header: "Decision", width: "16%", phone: "meta-end", cell: (p) => <Badge tone={DECISION[p.decision].tone}>{DECISION[p.decision].word}</Badge> },
    { key: "updated", header: "Changed", width: "16%", phone: "meta", cell: (p) => <span className="tabular text-muted-foreground">{stamp(p.updatedAt)}</span> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (p) => (
        <RowMenu
          label={`Actions for ${p.name}`}
          items={[
            { label: "Details", onSelect: () => setOpen(p) },
            { label: "Change in Govern", href: "https://govern.sh/dashboard/policies" },
          ]}
        />
      ),
    },
  ];
  return (
    <Load r={r} rows={6}>
      {(list) =>
        list.length ? (
          <Section title="Rules" meta={`${list.length} rules · ${list.filter((p) => p.decision === "hold").length} ask first · ${list.filter((p) => p.decision === "deny").length} never`} flush>
            <div className="tbar">
              <Segmented label="Rules by decision" value={l.tab} onChange={l.setTab} options={(Object.keys(RULE_TABS) as RuleTab[]).map((t) => ({ value: t, label: t === "all" ? "All" : DECISION[t].word, count: l.count(t) }))} />
              <div className="tbar-r">
                <SearchField label="Search rules" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
              </div>
            </div>
            {l.shown.length ? <DataTable label="Rules" columns={columns} rows={l.shown} rowKey={(p) => p.id} lead={0} /> : <EmptyNote>{l.q ? `No rule matches “${l.q}”.` : "No rules here."}</EmptyNote>}
            <TableFoot shown={l.shown.length} total={l.rows.length} note="Agents read freely unless a rule says otherwise" page={l.page} pages={l.pages} onPage={l.setPage} />
            <Sheet open={open !== null} onClose={() => setOpen(null)} title={open?.name ?? "Rule"}>
              {open ? (
                <>
                  <p className="px-5 pt-4 pb-1 text-[15px]">{open.reading}</p>
                  <Facts
                    rows={[
                      ["Decision", <Badge key="d" tone={DECISION[open.decision].tone}>{DECISION[open.decision].word}</Badge>],
                      ["Changed", stamp(open.updatedAt)],
                      ["Kept in", "Govern"],
                    ]}
                  />
                </>
              ) : null}
            </Sheet>
          </Section>
        ) : (
          <Empty title="Default rules">Agents read freely, ask before anything that cannot be undone, and never spend past a budget.</Empty>
        )
      }
    </Load>
  );
}

type AuditTab = "all" | "refused" | "people" | "agents";
const AUDIT_TABS: Record<AuditTab, (e: AuditEntry) => boolean> = { all: () => true, refused: (e) => !e.ok, people: (e) => e.actor.kind === "user", agents: (e) => e.actor.kind === "agent" };
const AUDIT_LABEL: Record<AuditTab, string> = { all: "All", refused: "Refused", people: "People", agents: "Agents" };
const ACTION: Record<string, string> = {
  "call.held": "asked before a call",
  "call.allowed": "made an allowed call",
  "call.executed": "ran an approved call",
  "call.denied": "was denied a call",
  "call.refused": "refused a call",
  "call.failed": "had a call fail",
  "connection.connected": "connected a tool",
  "connection.failed": "lost a connection",
  "mandate.granted": "granted a mandate",
  "mandate.revoked": "revoked a mandate",
  "budget.changed": "changed a budget",
  "budget.exceeded": "recorded a budget overrun",
  "agent.paused": "paused an agent",
  "member.invited": "invited someone",
  sign_in: "signed in",
};
const actorOf = (e: AuditEntry) => e.actor.name ?? (e.actor.kind === "system" ? "Admetos" : e.actor.kind === "anonymous" ? "Someone signed out" : e.actor.kind);

function Audit() {
  const client = useClient();
  const r = useResource("audit", (c) => c.audit());
  const [more, setMore] = useState<{ items: AuditEntry[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<AuditEntry | null>(null);
  const agents = useResource("agents", (c) => c.agents());
  const byName = useMemo(() => new Map((agents.status === "ready" ? agents.data : []).map((a) => [a.name, a])), [agents]);
  const items = useMemo(() => [...(r.data?.items ?? []), ...(more?.items ?? [])], [r.data, more]);
  const next = more ? more.next : (r.data?.next ?? null);
  const l = useListing(items, { tabs: AUDIT_TABS, initial: "all" as AuditTab, text: (e) => `${actorOf(e)} ${e.action} ${ACTION[e.action] ?? ""} ${e.target ?? ""}`, size: 15 });
  const older = async () => {
    if (!next) return;
    setBusy(true);
    setFailed(false);
    try {
      const page = await client.audit(next);
      setMore((m) => ({ items: [...(m?.items ?? []), ...page.items], next: page.next }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const columns: Column<AuditEntry>[] = [
    {
      key: "what",
      header: "What happened",
      width: "47%",
      phone: "title",
      cell: (e) => (
        <InlineAction type="button" className="cell-link w-full text-left" onClick={() => setOpen(e)}>
          <ActorMark e={e} byName={byName} />
          <span className="min-w-0">
            <span className="cell-t">
              {actorOf(e)} <span className="font-normal text-muted-foreground">{ACTION[e.action] ?? e.action}</span>
            </span>
            <span className="cell-s font-mono">{e.action}</span>
          </span>
        </InlineAction>
      ),
    },
    { key: "target", header: "On", width: "22%", hide: "md", cell: (e) => (e.target ? <span className="block truncate font-mono text-[0.75rem] text-muted-foreground">{e.target}</span> : <span className="text-faint">Nothing</span>) },
    { key: "result", header: "Result", width: "12%", phone: "meta-end", cell: (e) => (e.ok ? <Badge tone="muted" icon={CheckCircle}>Done</Badge> : <Badge tone="danger" icon={ErrorCircle}>Refused</Badge>) },
    { key: "when", header: "When", width: "15%", phone: "meta", cell: (e) => <span className="tabular whitespace-nowrap text-muted-foreground">{stamp(e.at)}</span> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (e) => (
        <RowMenu
          label={`Actions for entry ${e.seq}`}
          items={[
            { label: "Details", onSelect: () => setOpen(e) },
            ...(e.traceId ? [{ label: "Copy trace id", onSelect: () => void navigator.clipboard?.writeText(e.traceId!) }] : []),
            ...(e.target ? [{ label: "Copy target", onSelect: () => void navigator.clipboard?.writeText(e.target!) }] : []),
          ]}
        />
      ),
    },
  ];
  return (
    <Load r={r} rows={8}>
      {(page) =>
        page.items.length ? (
          <Section title="Recent events" meta="Written as they happen and never edited" flush>
            <div className="tbar">
              <Segmented label="Events by kind" value={l.tab} onChange={l.setTab} options={(Object.keys(AUDIT_TABS) as AuditTab[]).map((t) => ({ value: t, label: AUDIT_LABEL[t], count: l.count(t) }))} />
              <div className="tbar-r">
                <SearchField label="Search the log" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
              </div>
            </div>
            {l.shown.length ? <DataTable label="Audit log" columns={columns} rows={l.shown} rowKey={(e) => String(e.seq)} rowState={(e) => (e.ok ? undefined : "refused")} lead={34} /> : <EmptyNote>{l.q ? `Nothing in the log matches “${l.q}”.` : `No ${AUDIT_LABEL[l.tab].toLowerCase()} events loaded.`}</EmptyNote>}
            <TableFoot
              shown={l.shown.length}
              total={l.rows.length}
              note={
                next ? (
                  <InlineAction type="button" className="underline decoration-[var(--border-strong)] underline-offset-2 hover:text-foreground" disabled={busy} onClick={() => void older()}>
                    {failed ? "Older events did not load, try again" : busy ? "Loading older events" : "Load older events"}
                  </InlineAction>
                ) : (
                  "the whole log is loaded"
                )
              }
              page={l.page}
              pages={l.pages}
              onPage={l.setPage}
            />
            <Sheet open={open !== null} onClose={() => setOpen(null)} title={open ? `Event ${open.seq}` : "Event"}>
              {open ? (
                <>
                  <p className="px-5 pt-4 pb-1 text-[15px]">
                    {actorOf(open)} {ACTION[open.action] ?? open.action}.
                  </p>
                  <Facts
                    rows={[
                      ["Result", open.ok ? "Done" : "Refused"],
                      ["When", stamp(open.at)],
                      ["Who", `${actorOf(open)} (${open.actor.kind})`],
                      ["Action", <code key="a" className="t-meta">{open.action}</code>],
                      ["On", open.target ? <code key="t" className="t-meta">{open.target}</code> : "Nothing"],
                      ["Trace", open.traceId ? <code key="r" className="t-meta">{open.traceId}</code> : "None recorded"],
                      ["Sequence", <span key="s" className="tabular">{open.seq}</span>],
                    ]}
                  />
                </>
              ) : null}
            </Sheet>
          </Section>
        ) : (
          <Empty title="Nothing recorded yet">Every sign-in, grant and agent action is written here and cannot be edited.</Empty>
        )
      }
    </Load>
  );
}

function ActorMark({ e, byName }: { e: AuditEntry; byName: Map<string, Agent> }) {
  if (e.actor.kind === "user" && e.actor.name) return <Avatar actor={{ type: "user", name: e.actor.name }} size={24} />;
  const agent = e.actor.kind === "agent" && e.actor.name ? byName.get(e.actor.name) : undefined;
  if (agent) return <Orb agent={agent} size={24} />;
  if (e.actor.kind === "agent")
    return (
      <span className="feed-bot rounded-full">
        <Bot size={14} />
      </span>
    );
  if (e.actor.kind === "anonymous")
    return (
      <span className="feed-bot rounded-full">
        <Stopped size={14} />
      </span>
    );
  return (
    <span className="feed-bot rounded-full">
      <Globe size={14} />
    </span>
  );
}
