import { FileText as JigFileText, Folder as JigFolder, X as JigX } from "@orbit/core/icons";
import { RowAction } from "../components/actions";
// Screen: a person asks an agent something and answers what it asks back. Primary: send a message.
// The list is every agent you may talk to, one table; the thread is the detail view, with the agent's
// facts beside it on wide screens. An agent's ask arrives as an OpenUI Lang program (GENUI.md), drawn
// only through the Approval domain component in lib/genui.ts, never as content to trust.
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Agent, Approval, ChatMessage } from "../client/types";
import { AgentStateChip, Orb, STATE_WORD } from "../components/agent";
import { ApprovalRow } from "../components/approval";
import { WorkspaceAiNetwork as Agents, ArrowUp, MessageCircle as ChatIcon, ChevronLeft, WorkspaceHourglass as Hourglass, Play } from "@orbit/core/icons";
import { type Column, DataTable, Facts, FilterMenu, PageHead, RowMenu, SearchField, Section, StatTile, TableFoot, useListing } from "../components/data";
import { LiveNumber } from "../components/live-number";
import { Load } from "../components/load";
import { Badge, Button, Empty, Segmented, Select, TextControl, buttonCls } from "../components/ui";
import { intentKey, useClient, useOnline, useResource } from "../lib/data";
import { money, relative, short } from "../lib/format";
import { domainCard } from "../lib/genui";
import { InlineTransfers } from "../components/file-transfers";
import { FileActivity } from "./files/activity";
import { AskFiles } from "./files/sources";
import { ChooseFromFiles, FileCard, ReviewAudience, SaveToFiles } from "./files/embedded";
import { AttachmentError, draftRefs, reviewAttachments, sendWithFiles, type Attachment, type Review, type Resolution } from "./files/attachments";
import { useShell } from "../shell";
import { EmptyNote } from "../components/page";

/** The line under the title: who you may talk to and who is asking you something. */
export function chatSummary(agents: Agent[], asking: number): string {
  if (!agents.length) return "No one to talk to yet";
  const working = agents.filter((a) => a.state === "working").length;
  return [`${agents.length} ${agents.length === 1 ? "agent" : "agents"} you may talk to`, working ? `${working} working now` : null, asking ? `${asking} asking you something` : null].filter(Boolean).join(" · ");
}

type Tab = "all" | "working" | "idle" | "away";
const TABS: Record<Tab, (a: Agent) => boolean> = {
  all: () => true,
  working: (a) => a.state === "working",
  idle: (a) => a.state === "idle",
  away: (a) => a.state === "paused" || a.state === "offline",
};
const TAB_LABEL: Record<Tab, string> = { all: "All", working: "Working", idle: "Idle", away: "Paused or offline" };

export function ChatListPage() {
  const agents = useResource("agents", (c) => c.agents());
  const waiting = useResource("approvals:waiting", (c) => c.approvals("waiting"));
  const asks = waiting.status === "ready" ? waiting.data.filter((a) => a.status === "pending") : [];
  return (
    <div className="panel-scroll">
      <div className="page">
        <PageHead title="Chat" actions={<><FileActivity/><AskFiles/></>} sub={agents.status === "ready" && agents.data.length ? chatSummary(agents.data, asks.length) : " "} />
        <Load r={agents} rows={6}>
          {(list) =>
            list.length ? (
              <>
                <Kpis list={list} asks={asks} />
                <Conversations list={list} asks={asks} />
              </>
            ) : (
              <Empty
                title="No one to talk to yet"
                action={
                  <Link to="/agents?add=1" className={buttonCls("primary")}>
                    Add agent
                  </Link>
                }>Once an agent is here, you can ask it anything and answer what it asks back.</Empty>
            )
          }
        </Load>
      </div>
    </div>
  );
}

function Kpis({ list, asks }: { list: Agent[]; asks: Approval[] }) {
  const working = list.filter((a) => a.state === "working");
  const asked = list.reduce((n, a) => n + a.asked30d, 0);
  const most = [...list].sort((a, b) => b.asked30d - a.asked30d)[0];
  const askers = new Set(asks.map((a) => a.agent.id)).size;
  return (
    <div className="kpis">
      <StatTile icon={Agents} label="You may talk to" value={<LiveNumber value={list.length} />} foot={`${list.filter((a) => a.mode === "always_on").length} always on, the rest run when asked`} />
      <StatTile icon={Play} label="Working now" value={<LiveNumber value={working.length} />} foot={working[0]?.doing ?? "No one is working right now"} />
      <StatTile icon={Hourglass} label="Asking you" tone={asks.length ? "attention" : undefined} value={<LiveNumber value={asks.length} />} foot={asks.length ? `From ${askers} ${askers === 1 ? "agent" : "agents"}` : "Nothing waits on you"} href={asks.length ? "/governance" : undefined} />
      <StatTile icon={ChatIcon} label="Asked you this month" value={<LiveNumber value={asked} />} foot={most && most.asked30d ? `Most from ${most.name}, ${most.asked30d}` : "No asks this month"} />
    </div>
  );
}

function Conversations({ list, asks }: { list: Agent[]; asks: Approval[] }) {
  const navigate = useNavigate();
  const [home, setHome] = useState("any");
  const homes = useMemo(() => [...new Map(list.map((a) => [a.home.label, a.home.label])).keys()].sort(), [list]);
  const asking = useMemo(() => {
    const m = new Map<string, number>();
    for (const a of asks) m.set(a.agent.id, (m.get(a.agent.id) ?? 0) + 1);
    return m;
  }, [asks]);
  const narrowed = useMemo(() => list.filter((a) => home === "any" || a.home.label === home), [list, home]);
  const l = useListing(narrowed, { tabs: TABS, initial: "all" as Tab, text: (a) => `${a.name} ${a.doing ?? ""} ${a.home.label} ${a.owner?.name ?? ""}`, size: 10 });
  const columns: Column<Agent>[] = [
    {
      key: "agent",
      header: "Agent",
      width: "40%",
      phone: "title",
      cell: (a) => (
        <Link to={`/chat/${a.id}`} className="cell-link w-full">
          <Orb agent={a} size={32} />
          <span className="min-w-0">
            <span className="cell-t">{a.name}</span>
            <span className="cell-s">{a.doing ?? "Nothing said yet"}</span>
          </span>
        </Link>
      ),
    },
    { key: "home", header: "Runs in", width: "16%", hide: "md", cell: (a) => <span className="truncate text-muted-foreground">{a.home.label}</span> },
    { key: "state", header: "State", width: "14%", phone: "meta", cell: (a) => <AgentStateChip state={a.state} /> },
    {
      key: "asking",
      header: "Asking you",
      width: "12%",
      align: "end",
      phone: "meta-end",
      cell: (a) => {
        const n = asking.get(a.id) ?? 0;
        return n ? <span className="ask-n tabular">{n} waiting</span> : <span className="text-faint">Nothing</span>;
      },
    },
    { key: "last", header: "Last active", width: "12%", phone: "end", cell: (a) => <span className="tabular text-muted-foreground">{a.lastActiveAt ? short(a.lastActiveAt) : "Never"}</span> },
    {
      key: "menu",
      header: <span className="sr-only">Actions</span>,
      width: "44px",
      phone: "menu",
      cell: (a) => (
        <RowMenu
          label={`Actions for ${a.name}`}
          items={[
            { label: "Open chat", onSelect: () => navigate(`/chat/${a.id}`) },
            { label: "Agent page", onSelect: () => navigate(`/agents/${a.id}`) },
            ...(asking.get(a.id) ? [{ label: "Review what it asks", onSelect: () => navigate("/governance") }] : []),
          ]}
        />
      ),
    },
  ];
  return (
    <Section title="Conversations" meta={`Showing ${l.shown.length} of ${l.rows.length}`} flush>
      <div className="tbar">
        <Segmented label="Agents by state" value={l.tab} onChange={l.setTab} options={(Object.keys(TABS) as Tab[]).map((t) => ({ value: t, label: TAB_LABEL[t], count: l.count(t) }))} />
        <div className="tbar-r">
          <SearchField label="Search agents" value={l.q} onChange={l.setQ} className="w-44 max-md:w-full" />
          <FilterMenu
            label="Runs in"
            value={home}
            options={[{ value: "any", label: "Anywhere" }, ...homes.map((h) => ({ value: h, label: h }))]}
            onChange={(v) => {
              setHome(v);
              l.reset();
            }}
          />
        </div>
      </div>
      {l.shown.length ? <DataTable label="Conversations" columns={columns} rows={l.shown} rowKey={(a) => a.id} rowState={(a) => a.state} /> : <EmptyNote>{l.q ? `No agent matches “${l.q}”.` : `No agent is ${TAB_LABEL[l.tab].toLowerCase()}.`}</EmptyNote>}
      <TableFoot shown={l.shown.length} total={l.rows.length} note="Agents ask before they act" page={l.page} pages={l.pages} onPage={l.setPage} />
    </Section>
  );
}

export function ChatThreadPage() {
  const { id = "" } = useParams();
  return <Conversation key={id} id={id} />;
}

function Conversation({ id }: { id: string }) {
  const client = useClient();
  const { viewer } = useShell();
  const [choosing, choose] = useState(false);
  const [picked, attach] = useState<Attachment[]>([]);
  const [review, check] = useState<Review[] | null>(null);
  const online = useOnline();
  const agent = useResource(`agent:${id}`, (c) => c.agent(id));
  const thread = useResource(`chat:${id}`, (c) => c.chat(id));
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const count = thread.status === "ready" ? thread.data.length : 0;
  // scrollIntoView returns a promise in current browsers; an effect may only return a cleanup function.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [count]);

  const a = agent.status === "ready" ? agent.data.agent : null;
  const filesReady = viewer && a?.id === id && !thread.error && !agent.error && thread.status === "ready";
  const send = async (changes?: Record<string,Resolution>) => {
    const text = draft.trim();
    if ((!text && !picked.length) || sending) return;
    setSending(true);
    setError(null);
    try {
      const post = (message:string) => client.send(id, message, intentKey());
      const ctx = { client, origin: window.location.origin, agent: id, workspace: viewer?.workspace.id ?? "", person: viewer?.person.id ?? "" };
      const refs = draftRefs(text,picked,ctx.origin,ctx.workspace);
      if (refs.length) {
        if (!filesReady) throw new AttachmentError("Wait until this conversation is available before attaching a file.");
        const rows = changes && review ? review : await reviewAttachments(ctx,refs);
        if (!changes && rows.some(row => row.check.role === "none")) {
          check(rows);
          return;
        }
        thread.set(await sendWithFiles(ctx,text,rows,changes ?? {},post));
      } else thread.set(await post(text));
      setDraft("");
      attach([]);
      check(null);
    } catch (failure) {
      setError(failure instanceof AttachmentError ? failure.message : picked.length ? "Could not verify this file and recipient. Check access or remove the attachment." : "That did not send. Your message is still here.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="panel-scroll">
      <div className="page chat-page">
        <PageHead
          crumb={a?.name ?? "Chat"}
          back={
            <Link to="/chat">
              <ChevronLeft size={14} />
              Chat
            </Link>
          }
          title={
            <span className="flex min-w-0 items-center gap-3">
              {a ? <Orb agent={a} size={32} /> : null}
              <span className="min-w-0 truncate">{a?.name ?? "Chat"}</span>
            </span>
          }
          sub={a ? [STATE_WORD[a.state], a.state === "working" && a.doing ? a.doing : null, `runs in ${a.home.label}`].filter(Boolean).join(" · ") : " "}
          actions={<><FileActivity/>{a ? (
              <Link to={`/agents/${a.id}`} className={buttonCls("secondary", "sm")}>
                Agent page
              </Link>
            ) : null}</>}
        />
        <div className="chat-grid">
          <div className="chat-col">
            <div className="chat-msgs" aria-live="polite">
              <Load r={thread} rows={3}>
                {(msgs) => (msgs.length ? msgs.map((m) => <Message key={m.id} m={m} />) : <EmptyNote>{a ? `Ask ${a.name} anything. It answers here and asks before it acts.` : "No messages yet."}</EmptyNote>)}
              </Load>
              <div ref={end} />
            </div>
            {choosing && <ChooseFromFiles picked={picked} onClose={()=>choose(false)} onChoose={items=>{attach(items);choose(false);setError(null)}}/>}
            {review && a && <ReviewAudience name={a.name} rows={review} error={error} busy={sending} confirm={choices=>void send(choices)} cancel={()=>{check(null);setError(null)}}/>}
            <InlineTransfers />
            <form onSubmit={(e:FormEvent)=>{ e.preventDefault(); void send() }} className="chat-composer chrome-glass">
              {picked.map(f=><div className="embed-draft" key={f.item.id}>
                <JigFileText aria-hidden size={16}/><span>{f.item.name}</span>
                <Select disabled={sending} aria-label={"Version for "+f.item.name} value={f.pin?"keep":"latest"} onValueChange={(nextValue) =>attach(picked.map(x=>x===f?{...x,pin:nextValue==="keep"}:x))}>
                  <option value="latest">Latest version</option>
                  {!f.item.readOnly&&f.item.versionId&&<option value="keep">Keep this version</option>}
                </Select>
                <RowAction type="button" disabled={sending} aria-label={"Remove "+f.item.name} onClick={()=>attach(picked.filter(x=>x!==f))}><JigX aria-hidden size={15}/></RowAction>
              </div>)}
              <div className="flex items-end gap-2">
                <label className="sr-only" htmlFor="composer">
                  Message
                </label>
                {filesReady&&<Button type="button" size="icon" variant="ghost" aria-label="Choose from Files" title="Choose from Files" disabled={!online||sending} onClick={()=>choose(true)}><JigFolder aria-hidden size={20}/></Button>}
                <TextControl
                  disabled={sending}
                  id="composer"
                  rows={1}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder={a ? `Message ${a.name}` : "Message"}
                  className="max-h-40 min-h-10 min-w-0 flex-1 resize-none rounded-xl bg-muted px-3.5 py-2.5 text-[0.9375rem] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-primary/40 field-sizing-content"
                />
                <Button type="submit" variant="primary" size="icon" aria-label="Send" disabled={!online || sending || (!draft.trim() && !picked.length)} className="size-10">
                  <ArrowUp />
                </Button>
              </div>
              {error ? (
                <p role="alert" className="mt-2 text-[0.8125rem] text-destructive">
                  {error}
                </p>
              ) : !online ? (
                <p className="t-meta mt-2 text-faint">You are offline. Your message sends when you are back.</p>
              ) : null}
            </form>
          </div>
          {a ? <About a={a} /> : null}
        </div>
      </div>
    </div>
  );
}

/** The agent beside the thread, on wide screens: what it is, who owns it, what it may spend. */
function About({ a }: { a: Agent }) {
  return (
    <aside className="chat-aside" aria-label={`About ${a.name}`}>
      <Facts
        rows={[
          ["State", <AgentStateChip key="s" state={a.state} />],
          ["Runs in", a.home.label],
          ["Runs", a.mode === "always_on" ? "Always on" : "When asked"],
          ["Owner", a.owner?.name ?? "No one"],
          ["Spent", <Spent key="m" a={a} />],
          ["Mandates", String(a.mandates)],
          ["Asked you", `${a.asked30d} in 30 days`],
          ["Last active", a.lastActiveAt ? relative(a.lastActiveAt) : "Never"],
        ]}
      />
    </aside>
  );
}

function Message({ m }: { m: ChatMessage }) {
  const mine = m.from === "person";
  const [saving, save] = useState(false);
  const { viewer } = useShell();
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const refs = draftRefs(m.text,[],origin,viewer?.workspace.id ?? "").slice(0,10);
  const shown = m.text.split("\n").filter(line=>!refs.some(f=>f.raw===line.trim())).join("\n").trim();

  const card = mine ? null : domainCard(m.ui?.type === "genui" ? m.ui.program : undefined);
  return (
    <div className={`flex flex-col gap-1.5 ${mine ? "items-end" : "items-start"}`}>
      {shown&&<p className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[0.9375rem] break-words whitespace-pre-wrap [overflow-wrap:anywhere] ${mine ? "bg-primary text-primary-foreground" : "bg-muted"}`}>{shown}</p>}
      {refs.map(file=><FileCard key={file.raw} file={file}/>)}
      {saving&&<SaveToFiles input={{name:(mine?"Message":"Response")+" "+m.at.slice(0,10)+".md",text:m.text}} onClose={()=>save(false)}/>}
      {card ? <ApprovalCard handle={card.id} /> : null}
      <div className="flex items-center gap-1">
      <time className="t-meta px-1 text-faint" dateTime={m.at}>
        {relative(m.at)}
      </time>
      {viewer&&shown&&<RowAction type="button" onClick={()=>save(true)} className="t-meta px-1 text-faint hover:text-primary">Save to Files</RowAction>}
      </div>
    </div>
  );
}

/** The Approval domain component: loads the held call through the normal read path, votes through the normal write path. */
function ApprovalCard({ handle }: { handle: string }) {
  const waiting = useResource("approvals:waiting", (c) => c.approvals("waiting"));
  const [done, setDone] = useState<Approval | null>(null);
  const navigate = useNavigate();
  if (waiting.status === "loading") return <div className="skeleton h-14 w-full max-w-[520px] rounded-xl" />;
  const a = done ?? (waiting.status === "ready" ? waiting.data.find((x) => x.handle === handle) : undefined);
  if (!a) return <p className="t-meta px-1 text-faint">This ask has closed.</p>;
  if (a.status !== "pending") return <p className="t-meta px-1 text-faint">{a.status === "approved" || a.status === "executed" ? "Approved" : a.status === "denied" ? "Denied" : "Closed"}</p>;
  return (
    <div className="w-full max-w-[520px] overflow-hidden rounded-xl bg-card shadow-hairline">
      <ApprovalRow a={a} onDone={setDone} onOpen={() => navigate(`/governance?approval=${encodeURIComponent(a.handle)}`)} />
    </div>
  );
}

/** Spend against the budget; an overspend is marked the way Billing marks a budget that is used up. */
function Spent({ a }: { a: Agent }) {
  if (!a.budgetMicros) return <>{money(a.spendMicros)}</>;
  const over = a.spendMicros >= a.budgetMicros;
  return (
    <span className="flex flex-col items-start gap-1">
      <span className={over ? "text-destructive" : undefined}>
        {money(a.spendMicros)} of {money(a.budgetMicros)}
      </span>
      {over ? <Badge tone="danger">Used up</Badge> : null}
    </span>
  );
}
