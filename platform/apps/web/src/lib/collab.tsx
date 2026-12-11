// Collaboration in the dashboard: one optional port in context. Absent (collab not configured, or a test
// that does not provide it) every hook answers nothing and every collaborative component draws nothing.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { CollabPort, CollabThread, Notice, Subject, Who } from "../client/collab";
import type { Approval } from "../client/types";
import { useResource } from "./data";

const CollabContext = createContext<CollabPort | null>(null);

export function CollabProvider({ port, children }: { port: CollabPort | null; children: ReactNode }) {
  return <CollabContext.Provider value={port}>{children}</CollabContext.Provider>;
}

/**
 * Resolves the port once the signed-in person is known: `connect` answers the port, or null when collab is
 * off. Until then, and when it is off, children render with no port.
 */
export function CollabRoot({ connect, children }: { connect: (me: { id: string; name: string }) => Promise<CollabPort | null>; children: ReactNode }) {
  const viewer = useResource("viewer", (c) => c.viewer());
  const person = viewer.data?.person;
  const [port, setPort] = useState<CollabPort | null>(null);
  useEffect(() => {
    if (!person?.id) return;
    let live = true;
    connect({ id: person.id, name: person.name })
      .then((p) => live && setPort(p))
      .catch(() => live && setPort(null));
    return () => {
      live = false;
    };
    // One port per person; the connect function is fixed at the composition root.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person?.id]);
  return <CollabProvider port={port}>{children}</CollabProvider>;
}

export function useCollab(): CollabPort | null {
  return useContext(CollabContext);
}

/** Bumps whenever the port wrote something, so views refetch together. */
function useChanges(port: CollabPort | null): number {
  const [n, setN] = useState(0);
  useEffect(() => port?.onChange(() => setN((x) => x + 1)), [port]);
  return n;
}

/** Who else is on this record right now, people and agents. Empty while unknown. */
export function usePeers(subject: Subject | null): Who[] {
  const port = useCollab();
  const [peers, setPeers] = useState<Who[]>([]);
  const key = subject ? `${subject.kind}:${subject.id}` : null;
  useEffect(() => {
    setPeers([]);
    if (!port || !subject) return;
    return port.watch(subject, setPeers);
    // The subject is identified by its key; a new title on the same record is not a new room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port, key]);
  return peers;
}

export function useThreads(subject: Subject | null): { threads: CollabThread[] | null; failed: boolean; reload: () => void } {
  const port = useCollab();
  const changes = useChanges(port);
  const [state, setState] = useState<{ key: string | null; threads: CollabThread[] | null; failed: boolean }>({ key: null, threads: null, failed: false });
  const [tick, setTick] = useState(0);
  const key = subject ? `${subject.kind}:${subject.id}` : null;
  useEffect(() => {
    if (!port || !subject) return;
    let live = true;
    port.threads(subject).then(
      (threads) => live && setState({ key, threads, failed: false }),
      () => live && setState((s) => ({ key, threads: s.key === key ? s.threads : null, failed: true })),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port, key, changes, tick]);
  // Live: anyone's comment, reaction or resolve refetches; so does every reconnect, and a timer while offline.
  useEffect(() => {
    if (!port || !subject) return;
    return port.follow(subject, () => setTick((t) => t + 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port, key]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { threads: state.key === key ? state.threads : null, failed: state.key === key && state.failed, reload };
}

/**
 * The inbox: the collab service's notifications (mentions, replies, what products asked) plus every held
 * call waiting on this person's vote that the service has not already listed, newest first. The count is
 * what is unread or still waiting.
 */
export function useInbox(open: boolean): { items: Notice[]; count: number; ready: boolean } {
  const port = useCollab();
  const changes = useChanges(port);
  const waiting = useResource("approvals:waiting", (c) => c.approvals("waiting"));
  const [got, setGot] = useState<{ items: Notice[]; unread: number } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!port) return;
    let live = true;
    port.inbox().then(
      (r) => live && setGot(r),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [port, changes, open, tick]);
  // The count moves the moment someone mentions this person, live or by a timer when the feed is down.
  useEffect(() => port?.followInbox(() => setTick((t) => t + 1)), [port]);
  const asks = waiting.status === "ready" ? waiting.data.filter((a) => a.mayVote && a.status === "pending") : [];
  return useMemo(() => {
    const listed = new Set((got?.items ?? []).filter((n) => n.kind === "approval" && n.subject).map((n) => n.subject!.id));
    const extra = asks.filter((a) => !listed.has(a.handle)).map(approvalNotice);
    const items = [...(got?.items ?? []), ...extra].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { items, count: (got?.unread ?? 0) + extra.length, ready: got !== null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [got, waiting.data]);
}

function approvalNotice(a: Approval): Notice {
  return { id: `ask:${a.handle}`, kind: "approval", at: a.requestedAt, unread: true, by: { id: a.agent.id, name: a.agent.name }, subject: { kind: "approval", id: a.handle, title: a.summary } };
}

/** Everyone a comment can mention: the workspace's people and its agents. */
export function useMentionable(): Who[] {
  const viewer = useResource("viewer", (c) => c.viewer());
  const agents = useResource("agents", (c) => c.agents());
  const team = viewer.status === "ready" && !viewer.data.workspace.personal;
  const members = useResource(team ? "members" : "members:none", (c) => (team ? c.members() : Promise.resolve({ members: [], teams: [] })));
  return useMemo(() => {
    const out = new Map<string, Who>();
    if (viewer.status === "ready") out.set(viewer.data.person.id, { id: viewer.data.person.id, kind: "person", name: viewer.data.person.name });
    for (const m of members.data?.members ?? []) if (!m.invited) out.set(m.id, { id: m.id, kind: "person", name: m.name });
    for (const a of agents.data ?? []) out.set(a.id, { id: a.id, kind: "agent", name: a.name });
    return [...out.values()];
  }, [viewer.status, viewer.data, members.data, agents.data]);
}
