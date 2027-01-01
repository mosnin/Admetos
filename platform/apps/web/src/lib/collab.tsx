// Collaboration in the dashboard: one optional port in context. Absent (collab not configured, or a test
// that does not provide it) every hook answers nothing and every collaborative component draws nothing.
import {createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState} from "react";
import type {CollabPort, CollabThread, Notice, Subject, Who} from "../client/collab";

import {useResource} from "./data";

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
  const person = viewer.data?.services?.collab===false ? undefined : viewer.data?.person;
  const [session, setPort] = useState<{id:string; port:CollabPort|null} | null>(null);
  const port=person&&session?.id===person.id?session.port:null;
  useEffect(() => {
    if (!person?.id) return;
    let live = true;
    connect({ id: person.id, name: person.name })
      .then((p) => live && setPort({id:person.id,port:p}))
      .catch(() => live && setPort(null));
    return () => {
      live = false;
    };
  }, [person?.id,person?.name,connect]);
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
  const [presence, setPeers] = useState<{key:string|null;port:CollabPort;peers:Who[]}>();
  const key = subject ? `${subject.kind}:${subject.id}` : null;
  useEffect(() => {
    if (!port || !subject) return;
    return port.watch(subject, peers=>setPeers({key,port,peers}));
    // The subject is identified by its key; a new title on the same record is not a new room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [port, key]);
  return presence?.key===key&&presence.port===port?presence.peers:[];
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

// The inbox lists live collaboration notifications. Held calls open in Accounts.
export function useInbox(open: boolean): { items: Notice[]; count: number; ready: boolean } {
  const port = useCollab();
  const changes = useChanges(port);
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
  return { items:got?.items ?? [], count:got?.unread ?? 0, ready:got !== null };
}

/** Everyone a comment can mention: the workspace's people and its agents. */
export function useMentionable(): Who[] {
  const viewer = useResource("viewer", (c) => c.viewer());
  const setup = useResource("setup", c => c.setup());
  const team = viewer.status === "ready" && !viewer.data.workspace.personal;
  const members = useResource(team ? "members" : "members:none", (c) => (team ? c.members() : Promise.resolve({ members: [], teams: [] })));
  return useMemo(() => {
    const out = new Map<string, Who>();
    if (viewer.status === "ready") out.set(viewer.data.person.id, { id: viewer.data.person.id, kind: "person", name: viewer.data.person.name });
    for (const m of members.data?.members ?? []) if (!m.invited) out.set(m.id, { id: m.id, kind: "person", name: m.name });
    const agent = setup.data?.agent;
    if (agent) out.set(agent.id, { id:agent.id, kind:"agent", name:agent.name });
    return [...out.values()];
  }, [viewer.status, viewer.data, members.data, setup.data]);
}
