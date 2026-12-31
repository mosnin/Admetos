import { RowAction } from "./actions";
// People and agents on one record, as equals: who else is looking (an avatar stack in the view header), the
// discussion (threads, mentions, reactions, resolve), and the inbox behind the header bell. Every piece draws
// nothing when collab is not configured. Agents are drawn through Orb; a person's presence is the one dot.
import { Suspense, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import type { Notice, Subject, Who } from "../client/collab";
import { chunk } from "../lib/chunk";
import { useCollab, useInbox, useMentionable, usePeers } from "../lib/collab";
import { short } from "../lib/format";
import { Orb } from "./agent";
import { Bell } from "./icons";
import { Avatar, Button } from "./ui";
import { Sheet } from "./sheet";
import { SymbolIcon } from "../pages/files/symbol";
import { DigestCard, useFileDigest } from "./file-digest";

/** Who is drawn for a principal: an orb for an agent, initials and the presence dot for a person. */
export function Face({ who, size = 24, online }: { who: Pick<Who, "id" | "kind" | "name">; size?: 16 | 20 | 24 | 32; online?: boolean }) {
  return who.kind === "agent" ? <Orb agent={{ id: who.id, state: "working" }} size={size} label={who.name} /> : <Avatar actor={{ type: "user", name: who.name }} size={size} online={online} />;
}

/** Everyone else on this record right now. Absent when nobody is. */
export function PresenceStack({ subject, max = 4 }: { subject: Subject | null; max?: number }) {
  const peers = usePeers(subject);
  if (!peers.length) return null;
  const shown = peers.slice(0, max);
  const rest = peers.length - shown.length;
  const label = peers.length === 1 ? `${peers[0]!.name} is here` : `${peers.length} others here: ${peers.map((p) => p.name).join(", ")}`;
  return (
    <span role="group" aria-label={label} title={peers.map((p) => p.name).join(", ")} className="presence-stack">
      {shown.map((p) => (
        <span key={p.id} className="presence-face">
          <Face who={p} size={24} online={p.kind === "person" ? true : undefined} />
        </span>
      ))}
      {rest > 0 ? <span className="presence-more tabular">+{rest}</span> : null}
    </span>
  );
}

const DiscussionBody = chunk<typeof import("./discussion"), "Discussion", { subject: Subject }>(() => import("./discussion"), "Discussion");

/** A record's discussion: open threads, then resolved ones folded, then the composer. Absent without collab. */
export const Discussion = Object.assign(function Discussion({ subject }: { subject: Subject | null }) {
  const port = useCollab();
  if (!port || !subject) return null;
  return (
    <Suspense
      fallback={
        <section aria-label="Discussion" className="disc">
          <h3 className="disc-h">Discussion</h3>
        </section>
      }
    >
      <DiscussionBody subject={subject} />
    </Suspense>
  );
}, { preload: DiscussionBody.preload });

const NOTICE_VERB: Record<Notice["kind"], string> = { mention: "mentioned you", reply: "replied", approval: "needs your approval", other: "sent you something" };

/** How a request that no longer asks anything ended. */
const SETTLED: Record<string, string> = { approved: "Approved", denied: "Denied", expired: "Expired", withdrawn: "Withdrawn" };

/** The header bell: a count of what is unread or waiting, and the inbox behind it. Absent without collab. */
export function InboxBell() {
  const port = useCollab();
  if (!port) return <FilesBell/>;
  return <Bellwether />;
}

function FilesBell() {
  const [open, setOpen] = useState(false);
  const digest = useFileDigest(open);
  const count = digest.data?.unread ?? 0;
  if (!count && !open) return null;
  return <>
    <RowAction className="press hit flex h-8 items-center gap-1.5 px-2 text-sm" type="button" aria-label="Files digest" onClick={()=>setOpen(true)}><Bell size={16}/>{count || null}</RowAction>
    <Sheet open={open} onClose={()=>setOpen(false)} closeIcon={<SymbolIcon name="close"/>} title="Inbox">
      {count ? <DigestCard digest={digest} close={()=>setOpen(false)}/> : <p className="empty-line">{digest.error?"Couldn’t check your digest.":digest.data?"All caught up.":"Checking your digest…"}</p>}
    </Sheet>
  </>;
}

function Bellwether() {
  const port = useCollab()!;
  const [open, setOpen] = useState(false);
  const { items, count: notices } = useInbox(open);
  const digest = useFileDigest(open);
  const count = notices + Number(!!digest.data?.unread);
  const everyone = useMentionable();
  const names = useMemo(() => new Map(everyone.map((w) => [w.id, w])), [everyone]);
  const navigate = useNavigate();
  const go = (n: Notice) => {
    setOpen(false);
    if (n.unread && !n.id.startsWith("ask:")) void port.markRead(n.id);
    const s = n.subject;
    if (!s) return;
    if (s.kind === "approval") navigate(`/governance?approval=${encodeURIComponent(s.id)}`);
    else if (s.kind === "work") navigate(`/work?work=${encodeURIComponent(s.id)}`);
    else if (s.kind === "file") navigate("/files?"+new URLSearchParams({item:"urn:admetos:drive:file:"+s.id,details:"1",...(s.threadId?{thread:s.threadId}:{})}));
    else navigate(`?agent=${encodeURIComponent(s.id)}`);
  };
  return (
    <>
      <RowAction type="button" onClick={() => setOpen(true)} className="press hit flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={count ? `Inbox, ${count} new` : "Inbox"} title="Inbox">
        <Bell size={16} />
        {count ? <span className="text-xs font-semibold text-foreground tabular">{count}</span> : null}
      </RowAction>
      <Sheet
        open={open}
        onClose={() => setOpen(false)}
        title="Inbox"
        closeIcon={digest.data?.settings?<SymbolIcon name="close"/>:undefined}
        aside={
          items.some((n) => n.unread && !n.id.startsWith("ask:")) ? (
            <Button size="sm" variant="ghost" onClick={() => void port.markRead("all")}>
              {digest.data?.unread?"Mark other notices read":"Mark all read"}
            </Button>
          ) : null
        }
      >
        <DigestCard digest={digest} close={()=>setOpen(false)}/>
        {items.length ? (
          <ul className="inbox">
            {items.map((n) => {
              const by = n.by ? (names.get(n.by.id) ?? (n.by.name ? { id: n.by.id, kind: n.by.id.startsWith("agt_") ? ("agent" as const) : ("person" as const), name: n.by.name } : null)) : null;
              return (
                <li key={n.id}>
                  <RowAction type="button" onClick={() => go(n)} className="inbox-r press" data-unread={n.unread ? "" : undefined}>
                    {by ? <Face who={by} size={24} /> : <span className="grid size-6 place-items-center rounded-full bg-muted text-muted-foreground"><Bell size={14} /></span>}
                    <span className="min-w-0 flex-1">
                      <span className="inbox-t">
                        {by ? by.name : "Admetos"} {n.settled ? "asked for your approval" : NOTICE_VERB[n.kind]}
                      </span>
                      {n.subject?.title ? <span className="inbox-s">{n.subject.title}</span> : null}
                    </span>
                    {n.settled ? <span className="t-meta shrink-0 text-faint">{SETTLED[n.settled] ?? "Closed"}</span> : null}
                    <time className="t-meta shrink-0 text-faint" dateTime={n.at}>
                      {short(n.at)}
                    </time>
                  </RowAction>
                </li>
              );
            })}
          </ul>
        ) : (
          digest.data?.unread ? null : <p className="empty-line">Nothing yet.</p>
        )}
      </Sheet>
    </>
  );
}
