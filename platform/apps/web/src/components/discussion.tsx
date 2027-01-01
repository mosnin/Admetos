import { FileText as JigFileText, Paperclip as JigPaperclip, X as JigX } from "@orbit/core/icons";
import { InlineAction, RowAction } from "./actions";
// A record's discussion: threads, mentions, reactions, resolve. Its own chunk, loaded the first time a record
// with a discussion opens (or while the browser is idle); components/collab.tsx draws it through a lazy wrapper.
import { type FormEvent, Suspense, lazy, useEffect, useId, useMemo, useRef, useState } from "react";
import { splitMentions } from "@admetos/collab/mentions";
import { type CollabThread, type Subject, type Who, withMentions } from "../client/collab";
import { useCollab, useMentionable, useThreads } from "../lib/collab";
import { useOnline } from "../lib/data";
import { relative, short } from "../lib/format";
import { Face } from "./collab";
import { Button, TextControl, cx } from "./ui";

import {useFileReview} from "../lib/file-review";
import { commentParts, DiscussionError } from "../pages/files/comment-links";
import type { Attachment } from "../pages/files/attachments";
import "../pages/files/comment-attachments.css";
const FileChooser = lazy(()=>import("../pages/files/comment-attachments"));
const CommentCards = lazy(()=>import("../pages/files/comment-attachments").then(m=>({default:m.CommentCards})));
const QUICK = ["👍", "👀", "✅", "❤️"];

/** A record's discussion: open threads, then resolved ones folded, then the composer. */
export function Discussion({ subject }: { subject: Subject | null }) {
  const port = useCollab();
  const review = useFileReview();
  const general = useThreads(review?null:subject);
  const { threads, failed, reload } = review?.source??general;
  const [showResolved, setShowResolved] = useState(false);
  const active = review?.active && threads?.some(t=>t.id===review.active && t.resolved) ? review.active : undefined;
  const [lastActive, track] = useState<string>();
  if (lastActive !== active) {
    track(active);
    if (active) setShowResolved(true);
  }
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
          <InlineAction type="button" className="underline underline-offset-2" onClick={reload}>
            Try again
          </InlineAction>
        </p>
      ) : null}
      {open.map((t) => (
        <Thread key={t.id} t={t} fresh={fresh} />
      ))}
      {resolved.length ? (
        <>
          <RowAction type="button" className="disc-fold press" aria-expanded={showResolved} onClick={() => setShowResolved((s) => !s)}>
            {resolved.length} resolved
          </RowAction>
          {showResolved ? resolved.map((t) => <Thread key={t.id} t={t} fresh={fresh} />) : null}
        </>
      ) : null}
      {review?.anchor&&<div className="files-review-selected">
        <span>{review.label(review.anchor)}</span>
        <RowAction type="button" onClick={review.clear}>Clear</RowAction>
      </div>}
      {review&&!review.canComment?<p className="disc-note">You can read this discussion.</p>:
      <Composer key={review?.fileId} label="Comment" placeholder="Comment, or @ to mention" onSend={async(body) => {
        await port.start(review?.anchor?{...subject,anchor:review.anchor}:subject, body);
        review?.clear();
      }}/>}
    </section>
  );
}

/**
 * Comments that arrived while the discussion was open (live, or from a refetch), so they can enter rather than
 * appear. Whatever was there when it first loaded is not new.
 */
function useArrivals(key: string | null, threads: CollabThread[] | null): ReadonlySet<string> {
  const [seen, remember] = useState(() => ({
    key, threads, ids: new Set(threads?.flatMap(t => t.comments.map(c => c.id))), fresh: new Set<string>(),
  }));
  if (seen.key !== key || seen.threads !== threads) {
    const ids = new Set(threads?.flatMap(t => t.comments.map(c => c.id)));
    const prior = seen.key === key && seen.threads ? seen.ids : null;
    const fresh = new Set(prior ? [...ids].filter(id => !prior.has(id)) : []);
    remember({ key, threads, ids: new Set([...(prior ?? []), ...ids]), fresh });
  }
  return seen.fresh;
}

function Thread({ t, fresh }: { t: CollabThread; fresh: ReadonlySet<string> }) {
  const port = useCollab()!;
  const review = useFileReview();
  const node = useRef<HTMLElement>(null);
  const selected = review?.active === t.id;
  // The lazy discussion, file cards and details can finish in either
  // order. Keep an arriving thread in view, then respect manual scrolling.
  useEffect(() => {
    const article = node.current;
    const panel = article?.closest<HTMLElement>(".files-side, .files-live-comments");
    if (!selected || !article || !panel) return;
    const reveal = () => article.scrollIntoView({ block: "start", behavior: "instant" });
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(article);
    const stop = () => observer.disconnect();
    const events = ["pointerdown", "wheel", "keydown", "touchstart"];
    events.forEach((type) => panel.addEventListener(type, stop, true));
    const timer = window.setTimeout(stop, 3000);
    return () => {
      clearTimeout(timer);
      stop();
      events.forEach((type) => panel.removeEventListener(type, stop, true));
    };
  }, [selected]);
  const editable = !review || review.canComment;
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
    <article
      ref={node}
      className={cx("disc-t", t.resolved && "opacity-70")}
      data-file-thread={review ? t.id : undefined}
      data-active={selected}
    >
      {review && t.anchor && (
        <RowAction type="button" className="files-review-jump" onClick={() => review.jump(t)}>
          {review.label(t.anchor)}
        </RowAction>
      )}
      {t.comments.map((c) => (
        <div key={c.id} className={cx("disc-c", fresh.has(c.id) && "disc-c-new")}>
          <Face who={c.author} size={24} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-[0.8125rem] font-medium">{c.author.name}</span>
              <time className="t-meta shrink-0 text-faint" dateTime={c.at} title={relative(c.at)}>
                {short(c.at)}
              </time>
              {c.deleted || !editable ? null : (
                <span className="disc-quick">
                  {QUICK.filter((e) => !c.reactions.some((r) => r.emoji === e)).map((e) => (
                    <RowAction
                      key={e}
                      type="button"
                      className="disc-rx disc-rx-add press"
                      disabled={!online}
                      onClick={() => void port.react(c.id, e, true)}
                      aria-label={`React ${e}`}
                    >
                      {e}
                    </RowAction>
                  ))}
                </span>
              )}
            </div>
            {c.deleted ? <p className="disc-body text-faint">Deleted</p> : <Body text={c.body} />}
            {c.deleted || c.reactions.length === 0 || !editable ? null : (
              <div className="disc-r">
                {c.reactions.map((r) => (
                  <RowAction
                    key={r.emoji}
                    type="button"
                    className="disc-rx press tabular"
                    aria-pressed={r.mine}
                    disabled={!online}
                    onClick={() => void port.react(c.id, r.emoji, !r.mine)}
                    aria-label={`${r.emoji} ${r.count}${r.mine ? ", yours" : ""}`}
                  >
                    <span aria-hidden>{r.emoji}</span>
                    {r.count}
                  </RowAction>
                ))}
              </div>
            )}
          </div>
        </div>
      ))}
      {review?.assignment?.(t)}
      {editable && (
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
      )}
      {replying && !t.resolved && editable ? (
        <Composer label="Reply" placeholder="Reply" autoFocus onSend={async (body) => (await port.reply(t.id, body), setReplying(false))} />
      ) : null}
    </article>
  );
}

/** A comment's text with its mentions drawn as names. */
function Body({ text }: { text: string }) {
  const review = useFileReview();
  const body = review ? commentParts(text) : { text, links: [] };
  return (
    <>
      {body.text && (
        <p className="disc-body">
          {splitMentions(body.text).map((part, i) =>
            "text" in part ? (
              <span key={i}>{part.text}</span>
            ) : (
              <span key={i} className="disc-m">
                @{part.name}
              </span>
            ),
          )}
        </p>
      )}
      {!!body.links.length && (
        <Suspense fallback={<p role="status">Checking file links…</p>}>
          <CommentCards links={body.links} />
        </Suspense>
      )}
    </>
  );
}

/** A textarea that offers people and agents after `@`; picked names are sent as mention tokens. */
function Composer({
  label,
  placeholder,
  onSend,
  autoFocus,
}: {
  label: string;
  placeholder: string;
  onSend: (body: string) => Promise<unknown>;
  autoFocus?: boolean;
}) {
  const everyone = useMentionable();
  const review = useFileReview();
  const [files, attach] = useState<Attachment[]>([]);
  const [open, show] = useState<"picker" | { host: string; body: string; directory: Who[] }>();
  const online = useOnline();
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState("");
  const [picked, setPicked] = useState<Who[]>([]);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const matches = useMemo(
    () => (query === null ? [] : everyone.filter((w) => w.name.toLowerCase().includes(query.toLowerCase())).slice(0, 6)),
    [everyone, query],
  );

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
  const post = async (body: string) => {
    setBusy(true);
    setFailed(false);
    try {
      await onSend(body);
      setDraft("");
      setPicked([]);
      setQuery(null);
      attach([]);
      show(undefined);
    } catch {
      if (files.length) throw new DiscussionError("Couldn’t post the comment. Check the discussion before retrying.");
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    const body = withMentions(draft.trim(), picked);
    if (busy || !online || open || (!body && !files.length)) return;
    if (files.length && review) {
      show({ host: review.fileId, body, directory: everyone });
      return;
    }
    if (body) await post(body);
  };
  const list = `${id}-people`;
  return (
    <>
      <form onSubmit={send} className="disc-compose">
        {review && !!files.length && (
          <div className="files-comment-draft">
            {files.map(({ item }) => (
              <RowAction
                type="button"
                key={item.id}
                disabled={busy}
                aria-label={"Remove " + item.name}
                onClick={() => attach((list) => list.filter((f) => f.item.id !== item.id))}
              >
                <JigFileText aria-hidden size={16} />
                <span>{item.name}</span>
                <JigX aria-hidden size={14} />
              </RowAction>
            ))}
          </div>
        )}
        <label className="sr-only" htmlFor={id}>
          {label}
        </label>
        <div className="relative min-w-0 flex-1">
          <TextControl
            ref={ref}
            id={id}
            rows={1}
            value={draft}
            readOnly={busy}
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
        {review && (
          <RowAction
            className="files-attach-trigger"
            type="button"
            aria-label="Attach from Files"
            title="Attach from Files"
            disabled={!online || busy}
            onClick={() => {
              setQuery(null);
              show("picker");
            }}
          >
            <JigPaperclip aria-hidden />
          </RowAction>
        )}
        <Button type="submit" size="md" variant="primary" disabled={!online || busy || (!draft.trim() && !files.length)}>
          Send
        </Button>
        {failed ? (
          <p role="alert" className="basis-full text-[0.8125rem] text-destructive">
            That did not send. Try again.
          </p>
        ) : null}
      </form>
      {review && open && (
        <Suspense
          fallback={
            <p className="disc-note" role="status">
              Opening Files…
            </p>
          }
        >
          <FileChooser
            files={files}
            onChange={attach}
            plan={open === "picker" ? undefined : open}
            close={() => show(undefined)}
            post={post}
          />
        </Suspense>
      )}
    </>
  );
}
