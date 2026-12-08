// Screen: a person asks an agent something and answers what it asks back. Primary: send a message.
// Behind a disclosure: the agent's page (runs, mandates) is one tap from the thread header.
// Adapted from yoji (Apache-2.0): the conversation list uses the grouped list and row anatomy.
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import type { Approval, ChatMessage } from "../client/types";
import { Orb, STATE_WORD } from "../components/agent";
import { ApprovalRow } from "../components/approval";
import { ArrowUp } from "../components/icons";
import { Load } from "../components/load";
import { Button, EmptyLine, EmptyState, Group, Row, ViewHeader } from "../components/ui";
import { intentKey, useClient, useOnline, useResource } from "../lib/data";
import { relative, short } from "../lib/format";
import { domainCard } from "../lib/genui";
import { useShell } from "../shell";

export function ChatListPage() {
  const { openNav } = useShell();
  const agents = useResource("agents", (c) => c.agents());
  return (
    <>
      <ViewHeader title="Chat" sub="Talk to any agent you may use" onMenu={openNav} />
      <div className="panel-scroll">
        <Load r={agents} rows={5}>
          {(list) =>
            list.length ? (
              <div className="tl">
                <Group title="Agents" count={list.length}>
                  {list.map((a) => (
                    <Row key={a.id} href={`/chat/${a.id}`} lead={<Orb agent={a} />} title={a.name} sub={a.doing ?? STATE_WORD[a.state]} end={<span className="t-meta text-faint">{short(a.lastActiveAt)}</span>} />
                  ))}
                </Group>
              </div>
            ) : (
              <EmptyState title="No one to talk to yet" line="Once an agent is here, you can ask it anything and answer what it asks back." action={<Link to="/agents?add=1" className="press inline-flex h-8 items-center rounded-full bg-primary px-3 text-[0.8125rem] font-medium text-primary-foreground">Add agent</Link>} />
            )
          }
        </Load>
      </div>
    </>
  );
}

export function ChatThreadPage() {
  const { id = "" } = useParams();
  const { openNav } = useShell();
  const client = useClient();
  const online = useOnline();
  const agent = useResource(`agent:${id}`, (c) => c.agent(id));
  const thread = useResource(`chat:${id}`, (c) => c.chat(id));
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const count = thread.status === "ready" ? thread.data.length : 0;
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [count]);

  const a = agent.status === "ready" ? agent.data.agent : null;
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setError(null);
    try {
      thread.set(await client.send(id, text, intentKey()));
      setDraft("");
    } catch {
      setError("That did not send. Your message is still here.");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <ViewHeader
        onMenu={openNav}
        title={
          <Link to={`/agents/${id}`} className="flex items-center gap-2 hover:underline">
            {a ? <Orb agent={a} size={20} /> : null}
            {a?.name ?? "Chat"}
          </Link>
        }
        sub={a ? (a.state === "working" && a.doing ? a.doing : STATE_WORD[a.state]) : undefined}
      />
      <div className="panel-scroll flex flex-col">
        <div className="mx-auto flex w-full max-w-[720px] flex-1 flex-col gap-4 px-6 py-6 max-sm:px-4" aria-live="polite">
          <Load r={thread} rows={3}>
            {(msgs) => (msgs.length ? msgs.map((m) => <Message key={m.id} m={m} />) : <EmptyLine>{a ? `Ask ${a.name} anything. It answers here and asks before it acts.` : "No messages yet."}</EmptyLine>)}
          </Load>
          <div ref={end} />
        </div>
        <form onSubmit={send} className="chrome-glass sticky bottom-0 border-t border-border px-4 py-3">
          <div className="mx-auto flex max-w-[720px] items-end gap-2">
            <label className="sr-only" htmlFor="composer">
              Message
            </label>
            <textarea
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
              className="max-h-40 min-h-10 flex-1 resize-none rounded-xl bg-muted px-3.5 py-2.5 text-[0.9375rem] outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-primary/40 field-sizing-content"
            />
            <Button type="submit" variant="primary" size="lg" icon={ArrowUp} aria-label="Send" disabled={!online || sending || !draft.trim()} className="!w-11 !px-0" />
          </div>
          {error ? (
            <p role="alert" className="mx-auto mt-2 max-w-[720px] text-[0.8125rem] text-destructive">
              {error}
            </p>
          ) : null}
        </form>
      </div>
    </>
  );
}

function Message({ m }: { m: ChatMessage }) {
  const mine = m.from === "person";
  const card = mine ? null : domainCard(m.ui?.type === "genui" ? m.ui.program : undefined);
  return (
    <div className={`flex flex-col gap-1.5 ${mine ? "items-end" : "items-start"}`}>
      <p className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-[0.9375rem] whitespace-pre-wrap ${mine ? "bg-primary text-primary-foreground" : "bg-muted"}`}>{m.text}</p>
      {card ? <ApprovalCard handle={card.id} /> : null}
      <time className="t-meta px-1 text-faint" dateTime={m.at}>
        {relative(m.at)}
      </time>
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
  if (!a) return <p className="t-meta px-1 text-faint">This approval is not available.</p>;
  if (a.status !== "pending") return <p className="t-meta px-1 text-faint">{a.status === "approved" || a.status === "executed" ? "Approved" : a.status === "denied" ? "Denied" : "Closed"}</p>;
  return (
    <div className="w-full max-w-[520px] overflow-hidden rounded-xl bg-card shadow-hairline">
      <ApprovalRow a={a} onDone={setDone} onOpen={() => navigate(`/?approval=${encodeURIComponent(a.handle)}`)} />
    </div>
  );
}
