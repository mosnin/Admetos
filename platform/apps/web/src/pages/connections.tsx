// Screen: a person asks "what can my agents reach, and is it working?". Primary: connect a tool.
// Connecting and managing happen on Accounts (ADR 0035 decision 7: the secret-collecting flow is the
// issuer's), so every change here is a link there; this screen is the overview, one table and a sheet.
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowRight } from "lucide-react";
import labels from "../../../../packages/site-kit/tool-labels.json" with { type: "json" };
import { ClientError } from "../client/port";
import type { Connection, SlackChannelsPage } from "../client/types";
import { Orb } from "../components/agent";
import { BrandLogo } from "../components/brand-logo";
import { Agents, CheckCircle, Clock, Connections as Plug, ErrorCircle, Stopped, Warning } from "../components/icons";
import { type Column, DataTable, Facts, FilterMenu, PageHead, RowMenu, SearchField, Section, StatTile, TableFoot, TickMeter, useListing } from "../components/data";
import { RollingCounter } from "../apollo/bencho/rolling-counter";
import { Load } from "../components/load";
import { Avatar, Badge, type BadgeTone, Button, Empty, Segmented } from "../components/ui";
import { useClient, useOnline, useResource } from "../lib/data";
import { appName, relative, stamp } from "../lib/format";
import { accountsUrl } from "../lib/links";
import { type SlackDraft, slackDraftAfterError, slackDraftChanged, toggleSlackDraft } from "../lib/slack-draft";
import { useShell } from "../shell";
import { EmptyNote } from "../components/page";
import { Sheet } from "../components/sheet";

const STATUS: Record<Connection["status"], { word: string; tone: BadgeTone; icon: typeof CheckCircle }> = {
  active: { word: "Working", tone: "live", icon: CheckCircle },
  pending: { word: "Not finished", tone: "warn", icon: Clock },
  failed: { word: "Needs a look", tone: "danger", icon: ErrorCircle },
  revoked: { word: "Revoked", tone: "muted", icon: Stopped },
};

export function grantLine(c: Connection): string {
  if (!c.grants.length) return "No one may use it yet";
  if (c.grants.some((g) => g.kind === "members")) return "Everyone in the workspace";
  const names = c.grants.map((g) => g.name);
  return names.length > 2 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(" and ");
}

/** The line under the title: how many, what is broken, how many agents reach through them. */
export function connectionsSummary(list: Connection[]): string {
  if (!list.length) return "Nothing connected yet";
  const n = (s: Connection["status"]) => list.filter((c) => c.status === s).length;
  const agents = new Set(list.filter((c) => c.status === "active").flatMap((c) => c.grants.filter((g) => g.kind === "agent").map((g) => g.id))).size;
  return [
    `${list.length} ${list.length === 1 ? "connection" : "connections"}`,
    n("failed") ? `${n("failed")} ${n("failed") === 1 ? "needs" : "need"} a look` : null,
    n("pending") ? `${n("pending")} not finished` : null,
    `${agents} ${agents === 1 ? "agent reaches" : "agents reach"} through them`,
  ]
    .filter(Boolean)
    .join(" · ");
}

type Tab = "all" | "working" | "attention" | "revoked";
const TABS: Record<Tab, (c: Connection) => boolean> = {
  all: () => true,
  working: (c) => c.status === "active",
  attention: (c) => c.status === "failed" || c.status === "pending",
  revoked: (c) => c.status === "revoked",
};
const TAB_LABEL: Record<Tab, string> = { all: "All", working: "Working", attention: "Needs a look", revoked: "Revoked" };

export function ConnectionsPage() {
  const { viewer, setup } = useShell();
  const r = useResource("connections", (c) => c.connections());
  const manage = viewer ? accountsUrl(viewer.workspace, "connections", setup?.issuer) : undefined;
  const connect = (
    <a href={manage} className="orbit-button" data-size="sm">
      Connect a tool
    </a>
  );
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead title="Integrations" sub={r.status === "ready" && r.data.length ? connectionsSummary(r.data) : " "} actions={r.status === "ready" && !r.data.length ? null : connect} />
        <div className="view-title"><h1>Service integrations</h1><p>Manage connected accounts and Slack channels here. <a className="orbit-link" href="/mcp">Set up an AI assistant</a></p></div>
        <Load r={r} rows={6}>
          {(list) =>
            list.length ? (
              <>
                <Kpis list={list} />
                <Table list={list} solo={viewer?.workspace.personal ?? true} manage={manage ?? "#"} />
              </>
            ) : (
              <Empty title="Nothing connected yet" action={connect}>Connect GitHub, Vercel, Cloudflare, Gmail and more. You choose which agents may use each one.</Empty>
            )
          }
        </Load>
      </div>
    </div>
  );
}

function Kpis({ list }: { list: Connection[] }) {
  const working = list.filter((c) => c.status === "active");
  const attention = list.filter((c) => c.status === "failed" || c.status === "pending");
  const agentIds = new Set(working.flatMap((c) => c.grants.filter((g) => g.kind === "agent").map((g) => g.id)));
  const everyone = working.filter((c) => c.grants.some((g) => g.kind === "members")).length;
  const idle = working.filter((c) => !c.grants.length);
  return (
    <div className="kpis">
      <StatTile
        icon={Plug}
        label="Working"
        value={
          <>
            <RollingCounter value={working.length} />
            <span className="st-of"> of {list.length}</span>
          </>
        }
        meter={<TickMeter value={working.length} max={list.length} label={`${working.length} of ${list.length} working`} tone="success" />}
        foot={list.length - working.length ? `${list.length - working.length} not working` : "All of them"}
      />
      <StatTile icon={Warning} label="Needs a look" tone={attention.length ? "danger" : undefined} value={<RollingCounter value={attention.length} />} foot={attention.length ? attention.map((c) => `${c.label} ${STATUS[c.status].word.toLowerCase()}`).join(", ") : "Nothing is broken"} />
      <StatTile icon={Agents} label="Agents with access" value={<RollingCounter value={agentIds.size} />} foot={everyone ? `${everyone} open to everyone in the workspace` : "Each one granted by name"} />
      <StatTile icon={Clock} label="Not used by anyone" value={<RollingCounter value={idle.length} />} foot={idle.length ? `${idle.map((c) => c.label).join(", ")}: grant it or remove it` : "Every working connection is granted"} />
    </div>
  );
}

function Grantees({ c }: { c: Connection }) {
  const agents = c.grants.filter((g) => g.kind === "agent");
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-2">
      {agents.length ? (
        <span className="orbs shrink-0" aria-hidden>
          {agents.slice(0, 3).map((g) => (
            <Orb key={g.id} agent={{ id: g.id }} size={20} />
          ))}
        </span>
      ) : null}
      <span className={`truncate ${c.grants.length ? "" : "text-faint"}`}>{grantLine(c)}</span>
    </span>
  );
}

const availableTools = Object.keys(labels).filter(name => name.startsWith("connections_"));
function ProviderTools({ connection }: { connection: Connection }) {
  const provider = connection.toolkit.toLowerCase().replace(/[-_ ]/g, "");
  const count = availableTools.filter(name => name.startsWith("connections_" + provider + "_")).length;
  if (!count) return null;
  return <div className="provider-tools">
    <h3>Assistant tools</h3>
    <p>Review what each action does. Access also depends on the installation, this connection’s grants and your assistant permissions.</p>
    <Link to={"/mcp?view=tools&app=connections&provider=" + encodeURIComponent(provider)} className="orbit-link">
      View {count} {connection.label} {count === 1 ? "tool" : "tools"}<ArrowRight size={15}/>
    </Link>
  </div>;
}

function Table({ list, solo, manage }: { list: Connection[]; solo: boolean; manage: string }) {
  const [params, setParams] = useSearchParams();
  const [owner, setOwner] = useState<"any" | Connection["owner"]>("any");
  const narrowed = useMemo(() => list.filter((c) => owner === "any" || c.owner === owner), [list, owner]);
  const l = useListing(narrowed, { tabs: TABS, initial: "all" as Tab, text: (c) => `${c.label} ${c.account ?? ""} ${c.toolkit} ${c.grants.map((g) => g.name).join(" ")}`, size: 10 });
  const focus = params.get("connection");
  const open = focus ? (list.find((c) => c.id === focus) ?? null) : null;
  const show = (c: Connection) => setParams({ connection: c.id });
  const manageOne = (c: Connection) => /^con_[0-9a-z]{26}$/.test(c.id) ? manage + "/" + c.id : manage;
  const columns: Column<Connection>[] = [
    {
      key: "tool",
      header: "Connection",
      width: solo ? "34%" : "28%",
      phone: "title",
      cell: (c) => (
        <button type="button" className="cell-link w-full text-left" onClick={() => show(c)}>
          <BrandLogo brand={c.toolkit} size={28} />
          <span className="min-w-0">
            <span className="cell-t">{c.label}</span>
            <span className="cell-s">{c.account ?? "No account yet"}</span>
          </span>
        </button>
      ),
    },
    { key: "who", header: "Who may use it", width: "28%", phone: "meta", cell: (c) => <Grantees c={c} /> },
    ...(solo ? [] : [{ key: "owner", header: "Owner", width: "12%", hide: "lg", cell: (c: Connection) => <span className="text-muted-foreground">{c.owner === "me" ? "You" : "Workspace"}</span> } satisfies Column<Connection>]),
    { key: "status", header: "Status", width: "14%", phone: "meta-end", cell: (c) => <Badge tone={STATUS[c.status].tone} icon={STATUS[c.status].icon}>{STATUS[c.status].word}</Badge> },
    { key: "since", header: "Connected", width: "12%", hide: "md", cell: (c) => <span className="tabular text-muted-foreground">{relative(c.connectedAt)}</span> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (c) => (
        <RowMenu
          label={`Actions for ${c.label}`}
          items={[
            { label: "Details", onSelect: () => show(c) },
            { label: c.status === "failed" ? "Reconnect in Accounts" : c.status === "pending" ? "Finish in Accounts" : "Manage in Accounts", href: manageOne(c) },
            { label: "Copy connection id", onSelect: () => void navigator.clipboard?.writeText(c.id) },
          ]}
        />
      ),
    },
  ];
  return (
    <Section title="Every connection" meta={`Showing ${l.shown.length} of ${l.rows.length}`} flush>
      <div className="tbar">
        <Segmented label="Connections by state" value={l.tab} onChange={l.setTab} options={(Object.keys(TABS) as Tab[]).map((t) => ({ value: t, label: TAB_LABEL[t], count: l.count(t) }))} />
        <div className="tbar-r">
          <SearchField label="Search connections" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
          {solo ? null : (
            <FilterMenu
              label="Owner"
              value={owner}
              options={[
                { value: "any", label: "Any owner" },
                { value: "me", label: "Yours" },
                { value: "workspace", label: "The workspace's" },
              ]}
              onChange={(v) => {
                setOwner(v);
                l.reset();
              }}
            />
          )}
        </div>
      </div>
      {l.shown.length ? <DataTable label="Connections" columns={columns} rows={l.shown} rowKey={(c) => c.id} rowState={(c) => c.status} /> : <EmptyNote>{l.q ? `No connection matches “${l.q}”.` : `No connection is ${TAB_LABEL[l.tab].toLowerCase()}.`}</EmptyNote>}
      <TableFoot shown={l.shown.length} total={l.rows.length} note="Secrets stay in Accounts. Agents never see them" page={l.page} pages={l.pages} onPage={l.setPage} />
      <Sheet
        open={open !== null}
        onClose={() => setParams({}, { replace: true })}
        title={open ? `${open.label}${open.account ? `, ${open.account}` : ""}` : "Connection"}
        footer={
          open ? (
            <a href={manageOne(open)} className="orbit-button">
              {open.status === "failed" ? "Reconnect in Accounts" : open.status === "pending" ? "Finish in Accounts" : "Manage in Accounts"}
            </a>
          ) : null
        }
      >
        {open ? (
          <>
            <Facts
              rows={[
                ["Status", <Badge key="s" tone={STATUS[open.status].tone} icon={STATUS[open.status].icon}>{STATUS[open.status].word}</Badge>],
                [
                  "Tool",
                  <span key="t" className="inline-flex items-center gap-2">
                    <BrandLogo brand={open.toolkit} size={20} />
                    {open.label}
                    {open.provider === "composio" ? <span className="text-faint">through Composio</span> : null}
                  </span>,
                ],
                ["Account", open.account ?? "Not chosen yet"],
                ["Owner", open.owner === "me" ? "You" : "The workspace"],
                ["Connected", stamp(open.connectedAt)],
                ["Id", <code key="i" className="t-meta text-muted-foreground">{open.id}</code>],
              ]}
            />
            <div className="flex items-start gap-3 px-5 pt-4">
              <h3 className="text-[13px] font-normal text-muted-foreground">Who may use it</h3>
            </div>
            {open.grants.length ? (
              <ul className="list">
                {open.grants.map((g) => (
                  <li key={`${g.kind}:${g.id}`} className="list-r">
                    {g.kind === "agent" ? <Orb agent={{ id: g.id }} size={24} /> : g.kind === "person" ? <Avatar actor={{ type: "user", name: g.name }} size={24} /> : g.kind === "app" ? <BrandLogo brand={g.id} size={24} /> : <Avatar actor={{ type: "user", name: g.name }} size={24} />}
                    <span className="min-w-0 flex-1">
                      <span className="cell-t">{g.name}</span>
                      <span className="cell-s">{g.kind === "agent" ? "Agent" : g.kind === "person" ? "Person" : g.kind === "app" ? `Product: ${appName(g.id)}` : "Every member"}</span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyNote>No one may use it yet. Grant it to an agent in Accounts.</EmptyNote>
            )}
            <ProviderTools connection={open}/>
            {open.toolkit === "slack" && open.owner === "me" && open.status === "active" ? <SlackChannels key={open.id} id={open.id} /> : null}
          </>
        ) : null}
      </Sheet>
    </Section>
  );
}

/**
 * Which channels of the viewer's own Slack link become knowledge (ADR 0069). Only on their own active link;
 * nothing is chosen until they choose. Slack lists only the channels they can read, a page at a time.
 */
function SlackChannels({ id }: { id: string }) {
  const client = useClient();
  const online = useOnline();
  const r = useResource(`slack-channels:${id}`, (c) => c.slackChannels(id));
  const [more, setMore] = useState<{ channels: SlackChannelsPage["channels"]; next: string | null } | null>(null);
  const [draft, setDraft] = useState<SlackDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const page = r.status === "ready" ? r.data : null;
  const selected = draft?.channels ?? page?.selected ?? [];
  const dirty = page !== null && slackDraftChanged(draft, page);
  const next = more ? more.next : (page?.next ?? null);
  const toggle = (ch: string) => page && setDraft(toggleSlackDraft(draft, page, ch));
  const showMore = async () => {
    if (!next) return;
    setBusy(true);
    setError(null);
    try {
      const p = await client.slackChannels(id, next);
      setMore({ channels: [...(more?.channels ?? []), ...p.channels], next: p.next });
    } catch {
      setError("That did not go through. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    if (!page || draft === null) return;
    setBusy(true);
    setError(null);
    try {
      // The revision the draft started on, never the page's: a refresh since then must not let it overwrite.
      const choice = await client.chooseSlackChannels(id, draft.channels, draft.revision);
      r.set({ ...page, ...choice, channels: page.channels.map((c) => ({ ...c, selected: choice.selected.includes(c.id) })) });
      setDraft(null);
    } catch (err) {
      setError("That did not go through. Try again.");
      setDraft(slackDraftAfterError(draft, err instanceof ClientError ? err.code : undefined));
      r.reload();
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="flex items-start gap-3 px-5 pt-4">
        <div className="min-w-0">
          <h3 className="text-[13px] font-normal text-muted-foreground">Channels</h3>
          {page ? <div className="mt-0.5 text-xs text-faint tabular">{selected.length} selected</div> : null}
        </div>
        {dirty ? (
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <Button variant="primary" size="sm" disabled={busy || !online} onClick={save}>
              Save
            </Button>
          </div>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="t-meta text-destructive px-4 pt-2">
          {error}
        </p>
      ) : null}
      <Load r={r} rows={4}>
        {(p) => {
          const channels = [...p.channels, ...(more?.channels ?? []).filter((c) => !p.channels.some((x) => x.id === c.id))];
          // Chosen once, readable no longer: no page lists them, so they are drawn here for the owner to drop.
          const unavailable = p.selected.filter((ch) => !p.readable.includes(ch) && !channels.some((c) => c.id === ch));
          return channels.length || unavailable.length || next ? (
            <ul className="list" aria-label="Slack channels">
              {unavailable.map((ch) => {
                const on = selected.includes(ch);
                return (
                  <li key={ch}>
                    <button type="button" role="checkbox" aria-checked={on} className="list-r w-full text-left" disabled={busy || !online} onClick={() => toggle(ch)}>
                      <span className="min-w-0 flex-1">
                        <span className="cell-t truncate text-faint">Unavailable</span>
                      </span>
                      {on ? <span className="shrink-0 text-faint">Selected</span> : null}
                    </button>
                  </li>
                );
              })}
              {channels.map((c) => {
                const on = selected.includes(c.id);
                return (
                  <li key={c.id}>
                    <button type="button" role="checkbox" aria-checked={on} className="list-r w-full text-left" disabled={busy || !online} onClick={() => toggle(c.id)}>
                      <span className="min-w-0 flex-1">
                        <span className="cell-t truncate">{`#${c.name}`}</span>
                      </span>
                      {on ? <span className="shrink-0 text-faint">Selected</span> : null}
                    </button>
                  </li>
                );
              })}
              {next ? (
                <li className="px-2.5 py-1.5">
                  <Button size="sm" disabled={busy || !online} onClick={showMore}>
                    Show more
                  </Button>
                </li>
              ) : null}
            </ul>
          ) : (
            <EmptyNote>You are in no Slack channels.</EmptyNote>
          );
        }}
      </Load>
    </>
  );
}
