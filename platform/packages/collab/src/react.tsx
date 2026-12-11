import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from "react";
import type * as Y from "yjs";
import { RoomClient, type CollabApi, type CollabConnection, type RoomClientOptions, type Status } from "./client.js";
import type { PeerPresence, Presence } from "./protocol.js";
import type { ThreadView } from "./server.js";
import type { CommentRecord, NotificationRecord } from "./store.js";

/**
 * React bindings. Hooks only read the `RoomClient`; components are
 * unstyled (no class names, no inline styles) so each product draws them
 * with its own primitives.
 */

const RoomContext = createContext<RoomClient | null>(null);

export function RoomProvider(props: { connection: CollabConnection; roomId: string; children: ReactNode; autoConnect?: boolean } & RoomClientOptions) {
  const { connection, roomId, children, autoConnect = true, ...options } = props;
  // One client per (connection, room) for the provider's life.
  const client = useMemo(() => new RoomClient(connection, roomId, options), [connection, roomId]);
  useEffect(() => {
    if (autoConnect) void client.connect().catch(() => undefined);
    return () => client.destroy();
  }, [client, autoConnect]);
  return <RoomContext.Provider value={client}>{children}</RoomContext.Provider>;
}

/** For a client made elsewhere (tests, a server render). */
export function RoomClientProvider(props: { client: RoomClient; children: ReactNode }) {
  return <RoomContext.Provider value={props.client}>{props.children}</RoomContext.Provider>;
}

export function useRoom(): RoomClient {
  const c = useContext(RoomContext);
  if (!c) throw new Error("useRoom needs a RoomProvider");
  return c;
}

function useClientValue<T>(read: (c: RoomClient) => T): T {
  const client = useRoom();
  const cache = useRef<{ v: number; value: T } | null>(null);
  const get = () => {
    if (!cache.current || cache.current.v !== client.version) cache.current = { v: client.version, value: read(client) };
    return cache.current.value;
  };
  return useSyncExternalStore((fn) => client.subscribe(fn), get, get);
}

export function useStatus(): Status {
  return useClientValue((c) => c.status);
}

export function useOthers(): PeerPresence[] {
  return useClientValue((c) => [...c.others.values()]);
}

export function useMyPresence(): [Presence, (patch: Presence) => void] {
  const client = useRoom();
  const presence = useClientValue((c) => c.myPresence);
  const update = useCallback((patch: Presence) => void client.updatePresence(patch), [client]);
  return [presence, update];
}

export function useBroadcastEvent(): (event: unknown) => void {
  const client = useRoom();
  return useCallback((event: unknown) => void client.broadcast(event), [client]);
}

export function useEventListener(fn: (event: unknown, from: { connectionId: string; principalId: string }) => void): void {
  const client = useRoom();
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => client.onEvent((e, from) => ref.current(e, from)), [client]);
}

/** The shared document, for editor bindings (Tiptap, Lexical, CodeMirror) that take a Y.Doc. */
export function useDoc(): Y.Doc {
  return useRoom().doc;
}

/**
 * A value read from the shared document, re-read on every change. The
 * selector returns JSON; a result equal to the last one keeps its identity,
 * so components re-render only when what they read changed.
 */
export function useStorage<T>(selector: (doc: Y.Doc) => T): T {
  const client = useRoom();
  const sel = useRef(selector);
  sel.current = selector;
  const cache = useRef<{ key: string; value: T } | null>(null);
  const get = () => {
    const value = sel.current(client.doc);
    const key = JSON.stringify(value) ?? "undefined";
    if (!cache.current || cache.current.key !== key) cache.current = { key, value };
    return cache.current.value;
  };
  const subscribe = useCallback(
    (fn: () => void) => {
      client.doc.on("update", fn);
      return () => client.doc.off("update", fn);
    },
    [client],
  );
  return useSyncExternalStore(subscribe, get, get);
}

export function useThreads(filter: { resolved?: boolean } = {}): ThreadView[] {
  const all = useClientValue((c) => c.threads);
  return filter.resolved === undefined ? all : all.filter((t) => t.resolved === filter.resolved);
}

export function useRoomApi(): CollabApi {
  return useRoom().api;
}

/** The signed-in principal's inbox. Refetches on `refresh()` and every `pollMs` (default 30 s; 0 turns it off). */
export function useInbox(api: CollabApi, pollMs = 30_000): { notifications: NotificationRecord[]; unread: number; refresh: () => Promise<void>; markRead: (id: string | "all") => Promise<void> } {
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const refresh = useCallback(async () => setNotifications(await api.inbox()), [api]);
  const markRead = useCallback(
    async (id: string | "all") => {
      await api.markRead(id);
      await refresh();
    },
    [api, refresh],
  );
  useEffect(() => {
    void refresh().catch(() => undefined);
    if (pollMs <= 0) return;
    const t = setInterval(() => void refresh().catch(() => undefined), pollMs);
    return () => clearInterval(t);
  }, [refresh, pollMs]);
  return { notifications, unread: notifications.filter((n) => n.readAt === undefined).length, refresh, markRead };
}

// Unstyled components ------------------------------------------------------

const MENTION = /@\[([^\]\n]{1,100})\]\(([A-Za-z0-9_:.-]{1,128})\)/g;

/** A comment body with mentions as `<span data-mention={id}>@Name</span>`. Text only: no HTML is ever parsed. */
export function CommentBodyText(props: { body: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of props.body.matchAll(MENTION)) {
    if (m.index! > last) parts.push(props.body.slice(last, m.index));
    parts.push(
      <span key={m.index} data-mention={m[2]}>
        @{m[1]}
      </span>,
    );
    last = m.index! + m[0].length;
  }
  if (last < props.body.length) parts.push(props.body.slice(last));
  return <>{parts}</>;
}

export function Comment(props: { comment: CommentRecord; renderAuthor?: (c: CommentRecord) => ReactNode }) {
  const c = props.comment;
  if (c.deletedAt) return <article data-comment={c.id} data-deleted="" />;
  return (
    <article data-comment={c.id}>
      <header>{props.renderAuthor ? props.renderAuthor(c) : (c.authorName ?? c.authorId)}</header>
      <p>
        <CommentBodyText body={c.body} />
      </p>
      {c.reactions.length > 0 && (
        <ul aria-label="Reactions">
          {c.reactions.map((r) => (
            <li key={r.emoji}>
              {r.emoji} {r.by.length}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

/** One thread: its comments, a reply composer, and resolve. */
export function Thread(props: { thread: ThreadView; renderAuthor?: (c: CommentRecord) => ReactNode }) {
  const api = useRoomApi();
  const t = props.thread;
  return (
    <section data-thread={t.id} data-resolved={t.resolved ? "" : undefined}>
      {t.comments.map((c) => (
        <Comment key={c.id} comment={c} renderAuthor={props.renderAuthor} />
      ))}
      <button type="button" onClick={() => void api.setResolved(t.id, !t.resolved)}>
        {t.resolved ? "Reopen" : "Resolve"}
      </button>
      <Composer threadId={t.id} />
    </section>
  );
}

/** A plain text composer. With `threadId` it replies; without, it starts a thread in the room. */
export function Composer(props: { threadId?: string; anchor?: string; label?: string; onSubmitted?: () => void }) {
  const client = useRoom();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim() || busy) return;
    setBusy(true);
    try {
      if (props.threadId) await client.api.addComment(props.threadId, body);
      else await client.api.createThread(client.roomId, { body, ...(props.anchor ? { anchor: props.anchor } : {}) });
      setBody("");
      await client.refreshThreads();
      props.onSubmitted?.();
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)}>
      <textarea aria-label={props.label ?? (props.threadId ? "Reply" : "Comment")} value={body} onChange={(e) => setBody(e.target.value)} />
      <button type="submit" disabled={busy || !body.trim()}>
        {props.threadId ? "Reply" : "Comment"}
      </button>
    </form>
  );
}

/** The inbox as a list; each item says unread with an attribute, never a mark. */
export function InboxList(props: { notifications: NotificationRecord[]; renderItem?: (n: NotificationRecord) => ReactNode; onOpen?: (n: NotificationRecord) => void }) {
  return (
    <ul aria-label="Inbox">
      {props.notifications.map((n) => (
        <li key={n.id} data-unread={n.readAt === undefined ? "" : undefined}>
          <button type="button" onClick={() => props.onOpen?.(n)}>
            {props.renderItem ? props.renderItem(n) : `${n.kind === "thread" ? (n.activity.at(-1)?.reason === "mention" ? "Mentioned you" : "New reply") : n.kind.slice(1)} (${n.activity.length})`}
          </button>
        </li>
      ))}
    </ul>
  );
}
