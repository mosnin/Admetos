import { InlineAction } from "./actions";
// Work across products as one table, shared by Home and Work: tabs by state with counts, search, a date
// range, pages, a row menu, and a detail sheet per record (deep linked by ?work=<urn>).
import { useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import type { LiveWork } from "../client/types";
import { appName, money, now, stamp } from "../lib/format";
import { Orb } from "./agent";
import { BrandLogo } from "./brand-logo";
import { Calendar } from "@orbit/core/icons";
import { type Column, DataTable, Facts, FilterMenu, RowMenu, SearchField, Section, StatusChip, TableFoot, TickMeter, useListing } from "./data";
import { Discussion, PresenceStack } from "./collab";
import { buttonCls, Segmented } from "./ui";
import { EmptyNote } from "./page";
import { Sheet } from "./sheet";

type Tab = "all" | "running" | "waiting" | "done" | "failed";
const TABS: Record<Tab, (w: LiveWork) => boolean> = {
  all: () => true,
  running: (w) => w.state === "running" || w.state === "queued",
  waiting: (w) => w.state === "waiting",
  done: (w) => w.state === "succeeded",
  failed: (w) => w.state === "failed" || w.state === "canceled",
};
const TAB_LABEL: Record<Tab, string> = { all: "All", running: "Running", waiting: "Waiting", done: "Done", failed: "Failed" };
export const RANGES = [
  { value: 1, label: "Today" },
  { value: 7, label: "Last 7 days" },
  { value: 30, label: "Last 30 days" },
  { value: 0, label: "All time" },
];

const keyOf = (w: LiveWork) => `${w.urn}:${w.startedAt}`;
const kindWord = (k: string) => k.replace(/_/g, " ");

function Progress({ w }: { w: LiveWork }) {
  if (!w.steps) return <span className="text-faint">No steps</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <TickMeter value={w.steps.done} max={w.steps.total} ticks={14} label={`${w.steps.done} of ${w.steps.total} steps`} tone={w.state === "failed" ? "danger" : w.state === "succeeded" ? "success" : "accent"} />
      <span className="t-meta tabular text-muted-foreground">
        {w.steps.done}/{w.steps.total}
      </span>
    </span>
  );
}

export function WorkTable({ work, title = "Work across products", size = 8, initialDays = 7, filters, empty }: { work: LiveWork[]; title?: string; size?: number; initialDays?: number; filters?: ReactNode; empty?: string }) {
  const [days, setDays] = useState(initialDays);
  const [params, setParams] = useSearchParams();
  const inRange = useMemo(() => work.filter((w) => !days || Date.parse(w.updatedAt) >= now() - days * 86_400_000), [work, days]);
  const l = useListing(inRange, { tabs: TABS, initial: "all" as Tab, text: (w) => `${w.title} ${w.agent.name} ${appName(w.app)} ${w.kind}`, size });
  const range = RANGES.find((r) => r.value === days)!;
  const done = inRange.filter((w) => w.state === "succeeded").length;
  const openKey = params.get("work");
  const open = openKey ? (work.find((w) => w.urn === openKey) ?? null) : null;
  const show = (w: LiveWork) => setParams((p) => (p.set("work", w.urn), p));
  const close = () =>
    setParams(
      (p) => (p.delete("work"), p),
      { replace: true },
    );

  const columns: Column<LiveWork>[] = [
    {
      key: "work",
      header: "Work",
      width: "36%",
      phone: "title",
      cell: (w) => (
        <InlineAction type="button" className="cell-link w-full text-left" onClick={() => show(w)}>
          <BrandLogo brand={w.app} size={28} />
          <span className="min-w-0">
            <span className="cell-t">{w.title}</span>
            <span className="cell-s">
              {appName(w.app)} · {kindWord(w.kind)}
            </span>
          </span>
        </InlineAction>
      ),
    },
    {
      key: "agent",
      header: "Agent",
      width: "15%",
      phone: "meta",
      cell: (w) => (
        <Link to={`/agents/${w.agent.id}`} className="inline-flex max-w-full min-w-0 items-center gap-2 hover:underline">
          <Orb agent={{ id: w.agent.id, state: w.state === "running" ? "working" : "idle" }} size={20} />
          <span className="truncate">{w.agent.name}</span>
        </Link>
      ),
    },
    { key: "status", header: "Status", width: "15%", phone: "meta-end", cell: (w) => <StatusChip state={w.state} /> },
    {
      key: "started",
      header: "Started",
      width: "15%",
      hide: "md",
      cell: (w) => (
        <span className="when rounded-lg tabular">
          <Calendar size={12} />
          {stamp(w.startedAt)}
        </span>
      ),
    },
    { key: "progress", header: "Progress", width: "13%", hide: "lg", cell: (w) => <Progress w={w} /> },
    { key: "spend", header: "Spend", width: "8%", align: "end", strong: true, phone: "end", cell: (w) => (w.spendMicros ? money(w.spendMicros) : <span className="text-faint">$0.00</span>) },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (w) => (
        <RowMenu
          label={`Actions for ${w.title}`}
          items={[
            { label: "Details", onSelect: () => show(w) },
            { label: `Open in ${appName(w.app)}`, href: `/l/${w.urn}` },
            { label: `Open ${w.agent.name}`, href: `/agents/${w.agent.id}` },
            { label: "Copy link", onSelect: () => void navigator.clipboard?.writeText(`${location.origin}${import.meta.env.BASE_URL}l/${w.urn}`) },
          ]}
        />
      ),
    },
  ];

  return (
    <Section title={title} meta={`Newest first · showing ${l.shown.length} of ${l.rows.length}`} flush>
      <div className="tbar">
        <Segmented label="Work by state" value={l.tab} onChange={l.setTab} options={(Object.keys(TABS) as Tab[]).map((t) => ({ value: t, label: TAB_LABEL[t], count: l.count(t) }))} />
        <div className="tbar-r">
          <SearchField label="Search work" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
          {filters}
          <FilterMenu
            label="Date range"
            icon={Calendar}
            value={days}
            options={RANGES}
            onChange={(d) => {
              setDays(d);
              l.reset();
            }}
          />
        </div>
      </div>
      {l.shown.length ? (
        <DataTable label={title} columns={columns} rows={l.shown} rowKey={keyOf} rowState={(w) => w.state} />
      ) : (
        <EmptyNote>{l.q ? `Nothing matches “${l.q}” in ${range.label.toLowerCase()}.` : work.length ? `Nothing ${l.tab === "all" ? "" : `${TAB_LABEL[l.tab].toLowerCase()} `}in ${range.label.toLowerCase()}.` : (empty ?? "Work your agents do in any product shows up here as it happens.")}</EmptyNote>
      )}
      <TableFoot shown={l.shown.length} total={l.rows.length} note={`${done} done in ${range.label.toLowerCase()}`} page={l.page} pages={l.pages} onPage={l.setPage} />
      <WorkSheet w={open} onClose={close} />
    </Section>
  );
}

/** One piece of work: what it is, who does it, where it stands, and the way into the product that holds it. */
export function WorkSheet({ w, onClose }: { w: LiveWork | null; onClose: () => void }) {
  const subject = w ? { kind: "work" as const, id: w.urn, title: w.title } : null;
  return (
    <Sheet
      open={w !== null}
      onClose={onClose}
      title={w ? `${appName(w.app)} ${kindWord(w.kind)}` : "Work"}
      aside={<PresenceStack subject={subject} />}
      footer={
        w ? (
          <>
            <Link to={`/agents/${w.agent.id}`} className={buttonCls("secondary")}>
              Open {w.agent.name.length > 24 ? "agent" : w.agent.name}
            </Link>
            <a href={`/l/${w.urn}`} className={buttonCls("primary")}>
              Open in {appName(w.app)}
            </a>
          </>
        ) : null
      }
    >
      {w ? (
        <>
          <p className="px-5 pt-4 pb-1 text-[15px]">{w.title}</p>
          <Facts
            rows={[
              ["Status", <StatusChip key="s" state={w.state} />],
              [
                "Agent",
                <span key="a" className="inline-flex min-w-0 items-center gap-2">
                  <Orb agent={{ id: w.agent.id, state: w.state === "running" ? "working" : "idle" }} size={20} />
                  {w.agent.name}
                </span>,
              ],
              [
                "Product",
                <span key="p" className="inline-flex items-center gap-2">
                  <BrandLogo brand={w.app} size={20} />
                  {appName(w.app)}
                </span>,
              ],
              ["Progress", <Progress key="g" w={w} />],
              ["Started", stamp(w.startedAt)],
              ["Last change", stamp(w.updatedAt)],
              ["Spend", <span key="m" className="tabular">{money(w.spendMicros)}</span>],
              ["Record", <code key="u" className="t-meta text-muted-foreground">{w.urn}</code>],
            ]}
          />
        </>
      ) : null}
      {w ? <Discussion subject={subject} /> : null}
    </Sheet>
  );
}
