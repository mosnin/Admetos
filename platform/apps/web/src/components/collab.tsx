// People and agents on one record, as equals: who else is looking (an avatar stack in the view header), the
// discussion (threads, mentions, reactions, resolve), and the inbox behind the header bell. Every piece draws
// nothing when collab is not configured. Agents are drawn through Orb; a person's presence is the one dot.
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { splitMentions } from "@admetos/collab/mentions";
import { type CollabThread, type Notice, type Subject, type Who, withMentions } from "../client/collab";
import { useCollab, useInbox, useMentionable, usePeers, useThreads } from "../lib/collab";
import { useOnline } from "../lib/data";
import { relative, short } from "../lib/format";
import { Orb } from "./agent";
import { Bell } from "./icons";
import { cx } from "./page";
import { Avatar, Button, Sheet } from "./ui";

/** Who is drawn for a principal: an orb for an agent, initials and the presence dot for a person. */
export function Face({ who, size = 24, online }: { who: Pick<Who, "id" | "kind" | "name">; size?: 16 | 20 | 24 | 32; online?: boolean }) {
  return who.kind === "agent" ? <Orb agent={{ id: who.id, state: "working" }} size={size} label={who.name} /> : <Avatar name={who.name} size={size} online={online} />;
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

const QUICK = ["👍", "👀", "✅", "❤️"];

/** A record's discussion: open threads, then resolved ones folded, then the composer. */
export function Discussion({ subject }: { subject: Subject | null }) {
  const port = useCollab();
  const { threads, failed, reload } = useThreads(subject);
  const [showResolved, setShowResolved] = useState(false);
  const fresh = useArrivals(subject ? `${subject.kind}:${subject.id}` : null, threads);
  if (!port || !subject) return null;
  const open = (threads ?? []).filter((t) => !t.resolved);
  const resolved = (threads ?? []).filter((t) => t.resolved);
  return (
    <section aria-label="Discussion" className="disc">
      <h3 className="disc-h">Discussion</h3>
      {failed && threads === null ? (
        <p className="disc-note">
          Comments did not load.{" "}
          <button type="button" className="underline underline-offset-2" onClick={reload}>
            Try again
          </button>
        </p>
      ) : null}
      {open.map((t) => (
        <Thread key={t.id} t={t} fresh={fresh} />
      ))}
      {resolved.length ? (
        <>
          <button type="button" className="disc-fold press" aria-expanded={showResolved} onClick={() => setShowResolved((s) => !s)}>
            {resolved.length} resolved
          </button>
          {showResolved ? resolved.map((t) => <Thread key={t.id} t={t} fresh={fresh} />) : null}
        </>
      ) : null}
      <Composer label="Comment" placeholder="Comment, or @ to mention" onSend={(body) => port.start(subject, body)} />
    </section>
  );
}

/**
 * Comments that arrived while the discussion was open (live, or from a refetch), so they can enter rather than
 * appear. Whatever was there when it first loaded is not new.
 */
function useArrivals(key: string | null, threads: CollabThread[] | null): ReadonlySet<string> {
  const seen = useRef<{ key: string | null; ids: Set<string> | null }>({ key: null, ids: null });
  const ids = useMemo(() => (threads ? threads.flatMap((t) => t.comments.map((c) => c.id)) : null), [threads]);
  const known = seen.current.key === key ? seen.current.ids : null;
  const fresh = useMemo(() => new Set(known && ids ? ids.filter((id) => !known.has(id)) : []), [known, ids]);
  useEffect(() => {
    if (!ids) return;
    const prior = seen.current.key === key ? seen.current.ids : null;
    seen.current = { key, ids: new Set([...(prior ?? []), ...ids]) };
  }, [key, ids]);
  return fresh;
}

function Thread({ t, fresh }: { t: CollabThread; fresh: ReadonlySet<string> }) {
  const port = useCollab()!;
  const online = useOnline();
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const toggle = async () => {
    setBusy(true);
    try {
      await port.resolve(t.id, !t.resolved);
    } finally {
      setBusy(false);
    }
  };
  return (
    <article className={cx("disc-t", t.resolved && "opacity-70")}>
      {t.comments.map((c) => (
        <div key={c.id} className={cx("disc-c", fresh.has(c.id) && "disc-c-new")}>
          <Face who={c.author} size={24} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-[0.8125rem] font-medium">{c.author.name}</span>
              <time className="t-meta shrink-0 text-faint" dateTime={c.at} title={relative(c.at)}>
                {short(c.at)}
              </time>
              {c.deleted ? null : (
                <span className="disc-quick">
                  {QUICK.filter((e) => !c.reactions.some((r) => r.emoji === e)).map((e) => (
                    <button key={e} type="button" className="disc-rx disc-rx-add press" disabled={!online} onClick={() => void port.react(c.id, e, true)} aria-label={`React ${e}`}>
                      {e}
                    </button>
                  ))}
                </span>
              )}
            </div>
            {c.deleted ? <p className="disc-body text-faint">Deleted</p> : <Body text={c.body} />}
            {c.deleted || c.reactions.length === 0 ? null : (
              <div className="disc-r">
                {c.reactions.map((r) => (
                  <button key={r.emoji} type="button" className="disc-rx press tabular" aria-pressed={r.mine} disabled={!online} onClick={() => void port.react(c.id, r.emoji, !r.mine)} aria-label={`${r.emoji} ${r.count}${r.mine ? ", yours" : ""}`}>
                    <span aria-hidden>{r.emoji}</span>
                    {r.count}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ))}
      <div className="disc-a">
        {t.resolved ? null : (
          <Button size="sm" variant="ghost" onClick={() => setReplying((r) => !r)} aria-expanded={replying}>
            Reply
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={!online || busy} onClick={() => void toggle()}>
          {t.resolved ? "Reopen" : "Resolve"}
        </Button>
      </div>
      {replying && !t.resolved ? <Composer label="Reply" placeholder="Reply" autoFocus onSend={async (body) => (await port.reply(t.id, body), setReplying(false))} /> : null}
    </article>
  );
}

/** A comment's text with its mentions drawn as names. */
function Body({ text }: { text: string }) {
  return (
    <p className="disc-body">
      {splitMentions(text).map((part, i) => ("text" in part ? <span key={i}>{part.text}</span> : <span key={i} className="disc-m">@{part.name}</span>))}
    </p>
  );
}

/** A textarea that offers people and agents after `@`; picked names are sent as mention tokens. */
function Composer({ label, placeholder, onSend, autoFocus }: { label: string; placeholder: string; onSend: (body: string) => Promise<unknown>; autoFocus?: boolean }) {
  const everyone = useMentionable();
  const online = useOnline();
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<Who[]>([]);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const matches = useMemo(() => (query === null ? [] : everyone.filter((w) => w.name.toLowerCase().includes(query.toLowerCase())).slice(0, 6)), [everyone, query]);

  const readQuery = (value: string, caret: number) => {
    const m = /(?:^|\s)@([^\s@]{0,40})$/.exec(value.slice(0, caret));
    setQuery(m ? m[1]! : null);
    setActive(0);
  };
  const pick = (w: Who) => {
    const el = ref.current;
    const caret = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, caret).replace(/@([^\s@]{0,40})$/, `@${w.name} `);
    const next = before + draft.slice(caret);
    setDraft(next);
    setPicked((p) => (p.some((x) => x.id === w.id) ? p : [...p, w]));
    setQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(before.length, before.length);
    });
  };
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onSend(withMentions(text, picked));
      setDraft("");
      setPicked([]);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const list = `${id}-people`;
  return (
    <form onSubmit={send} className="disc-compose">
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <div className="relative min-w-0 flex-1">
        <textarea
          ref={ref}
          id={id}
          rows={1}
          value={draft}
          autoFocus={autoFocus}
          placeholder={placeholder}
          role="combobox"
          aria-expanded={matches.length > 0}
          aria-controls={list}
          aria-autocomplete="list"
          aria-activedescendant={matches.length ? `${list}-${active}` : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            readQuery(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={(e) => {
            if (matches.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => (a + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                pick(matches[active]!);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setQuery(null);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          className="disc-input field-sizing-content"
        />
        {matches.length ? (
          <ul id={list} role="listbox" aria-label="Mention" className="disc-pick">
            {matches.map((w, i) => (
              <li
                key={w.id}
                id={`${list}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(w);
                }}
                onMouseEnter={() => setActive(i)}
                className="disc-opt"
              >
                <Face who={w} size={20} />
                <span className="truncate">{w.name}</span>
                {w.kind === "agent" ? <span className="t-meta ml-auto shrink-0 text-faint">Agent</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <Button type="submit" size="md" variant="primary" disabled={!online || busy || !draft.trim()}>
        Send
      </Button>
      {failed ? (
        <p role="alert" className="basis-full text-[0.8125rem] text-destructive">
          That did not send. Try again.
        </p>
      ) : null}
    </form>
  );
}

const NOTICE_VERB: Record<Notice["kind"], string> = { mention: "mentioned you", reply: "replied", approval: "needs your approval", other: "sent you something" };

/** How a request that no longer asks anything ended. */
const SETTLED: Record<string, string> = { approved: "Approved", denied: "Denied", expired: "Expired", withdrawn: "Withdrawn" };

/** The header bell: a count of what is unread or waiting, and the inbox behind it. Absent without collab. */
export function InboxBell() {
  const port = useCollab();
  if (!port) return null;
  return <Bellwether />;
}

function Bellwether() {
  const port = useCollab()!;
  const [open, setOpen] = useState(false);
  const { items, count } = useInbox(open);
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
    else navigate(`?agent=${encodeURIComponent(s.id)}`);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="press hit flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={count ? `Inbox, ${count} new` : "Inbox"} title="Inbox">
        <Bell size={16} />
        {count ? <span className="text-xs font-semibold text-foreground tabular">{count}</span> : null}
      </button>
      <Sheet
        side
        open={open}
        onClose={() => setOpen(false)}
        title="Inbox"
        aside={
          items.some((n) => n.unread && !n.id.startsWith("ask:")) ? (
            <Button size="sm" variant="ghost" onClick={() => void port.markRead("all")}>
              Mark all read
            </Button>
          ) : null
        }
      >
        {items.length ? (
          <ul className="inbox">
            {items.map((n) => {
              const by = n.by ? (names.get(n.by.id) ?? (n.by.name ? { id: n.by.id, kind: n.by.id.startsWith("agt_") ? ("agent" as const) : ("person" as const), name: n.by.name } : null)) : null;
              return (
                <li key={n.id}>
                  <button type="button" onClick={() => go(n)} className="inbox-r press" data-unread={n.unread ? "" : undefined}>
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
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="empty-line">Nothing yet.</p>
        )}
      </Sheet>
    </>
  );
}
