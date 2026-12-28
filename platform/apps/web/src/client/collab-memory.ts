// The memory transport: the real collab service (@admetos/collab's CollabServer and its REST handler) in
// process, over the memory store, for previews and tests. Seeded the way a busy workspace looks: people and
// agents in the same rooms, a thread that mentions the viewer, one that mentions an agent, and an approval a
// product put in the inbox. Imported only by tests and by previews (main.tsx loads it on demand), so the
// production bundle never carries the service or Yjs.
import { CollabServer, collabHandler, type FileRoomAuthority, memoryStore, mentionToken, type Principal } from "@admetos/collab";
import { memoryProvider } from "@admetos/sdk/realtime";
import { type CollabTransport, roomIdFor, type Subject } from "./collab";
import type { LiveConnector } from "./collab-live";
import { now } from "../lib/format";
import type { Scenario } from "./fake";

const ORG = "org_preview";

export interface MemoryCollab {
  transport: CollabTransport;
  server: CollabServer;
  /** Act as someone else (tests: another person or an agent commenting). */
  as(p: Principal): CollabTransport;
  principal(id: string, kind: "person" | "agent", name: string): Principal;
  /** Until seeding is done. */
  ready: Promise<void>;
  /** The live feed for a transport: the token route, then the memory realtime channel it names. */
  live(t: CollabTransport): LiveConnector & MemoryLiveControls;
}

export interface MemoryLiveControls {
  /** Drop every open stream, as a network blip would. */
  drop(): void;
  /** While false, connecting fails (the feed backs off and retries). */
  reachable: boolean;
  /** Streams opened so far, reconnects included. */
  opened(): number;
}

/** A preview has no Drive: everyone in it reads every sample file, so a file's discussion can be tried. */
const PREVIEW_FILES: FileRoomAuthority = { access: async (p) => (p.orgId === ORG ? { role: "commenter", trashed: false, versionIds: [] } : null) };

export function memoryCollab(opts: { me: { id: string; name: string }; scenario?: Scenario; clock?: () => number; files?: FileRoomAuthority }): MemoryCollab {
  let offset = 0;
  let back = 0;
  const clock = opts.clock ?? now;
  // Presence never lapses in a preview: the seeded people and agents stay in their rooms.
  const realtime = memoryProvider();
  const server = new CollabServer({ store: memoryStore(), realtime, tokens: realtime, now: () => clock() - back + offset++, presenceTtlMs: Number.MAX_SAFE_INTEGER, files: opts.files ?? PREVIEW_FILES });
  const principal = (id: string, kind: "person" | "agent", name: string): Principal => ({ orgId: ORG, id, kind, name, ...(kind === "person" ? { role: "member" as const } : {}) });
  const me: Principal = { ...principal(opts.me.id, "person", opts.me.name), role: "admin" };
  let ready: Promise<void> = Promise.resolve();
  const as = (p: Principal): CollabTransport => {
    const handle = collabHandler(server, async () => p);
    return {
      async request(method, path, body) {
        await ready;
        const res = await handle(new Request(`https://collab.local${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) }));
        return { status: res.status, body: await res.json().catch(() => null) };
      },
    };
  };
  const at = (minutesAgo: number) => void (back = minutesAgo * 60_000);
  if (opts.scenario && opts.scenario !== "new") ready = seed({ server, principal, at }, me, opts.scenario).finally(() => at(0));
  const live = (t: CollabTransport): LiveConnector & MemoryLiveControls => {
    const errors = new Set<() => void>();
    let count = 0;
    const controls = {
      reachable: true,
      drop: () => [...errors].forEach((fn) => fn()),
      opened: () => count,
      async connect(target: { room: string } | { inbox: true }, on: { open(): void; message(m: unknown): void; error(): void }) {
        if (!controls.reachable) throw new Error("unreachable");
        const r = await t.request("POST", "room" in target ? `/v1/rooms/${target.room}/token` : "/v1/inbox/token", {});
        // Realtime is not configured (or the room is gone): no live feed; the port polls.
        if (r.status === 404) return null;
        if (r.status !== 200) throw new Error(`token: ${r.status}`);
        const channel = (r.body as { channel: string }).channel;
        count++;
        const off = realtime.subscribe(channel, (m) => on.message(m.data));
        const fail = () => on.error();
        errors.add(fail);
        queueMicrotask(on.open);
        return {
          close() {
            off();
            errors.delete(fail);
          },
        };
      },
    };
    return controls;
  };
  return { transport: as(me), server, as, principal, live, get ready() { return ready; } };
}

/** The rooms a preview opens on: people and agents already there, threads already going. */
async function seed(c: Pick<MemoryCollab, "server" | "principal"> & { at(minutesAgo: number): void }, me: Principal, scenario: Scenario) {
  const { server } = c;
  const ben = c.principal("usr_ben", "person", "Ben Ito");
  const cleo = c.principal("usr_cleo", "person", "Cleo Park");
  const scout = c.principal("agt_01scout", "agent", "Scout");
  const atlas = c.principal("agt_06atlas", "agent", "Atlas");
  const ledger = c.principal("agt_02ledger", "agent", "Ledger");
  const org = scenario === "org";
  const room = async (s: Subject) => {
    const id = roomIdFor(s);
    await server.createRoom(me, { id, metadata: { kind: s.kind, ref: s.id, title: s.title } });
    return id;
  };
  const join = (p: Principal, r: string, n: number) => server.message(p, r, { t: "join", connectionId: `seed_${p.id}_${n}`, presence: {} });

  c.at(60 * 5);
  const deploy = await room({ kind: "approval", id: "apr_01jq8x2m4n6p8r0t2v4x6z8b0f", title: "Deploy northwind/web to production after all 214 checks passed" });
  await join(atlas, deploy, 1);
  if (org) await join(ben, deploy, 2);
  c.at(16);
  const t1 = await server.createThread(atlas, deploy, { body: `All 214 checks passed on the release branch. ${mentionToken(me.name!, me.id)} this needs your approval before I promote it.` });
  if (org) {
    c.at(9);
    await server.addComment(ben, t1.id, `Looks good to me. ${mentionToken("Atlas", atlas.id)} hold the promote until 4pm so support is around.`);
    await server.react(me, t1.comments[0]!.id, "👍", true);
  }

  const emails = await room({ kind: "approval", id: "apr_01jq8x2m4n6p8r0t2v4x6z8b0c", title: "Send 40 follow-up emails to the Q4 trade show list" });
  await join(scout, emails, 3);
  c.at(5);
  const t2 = await server.createThread(me, emails, { body: `${mentionToken("Scout", scout.id)} can you drop anyone who already replied?` });
  c.at(3);
  await server.addComment(scout, t2.id, "Done. 3 people had replied, so it is 37 emails now.");
  await server.setResolved(me, t2.id, true);

  const work = await room({ kind: "work", id: "urn:admetos:operate:task:tk_9912", title: "Reconcile November card spend" });
  await join(ledger, work, 4);
  if (org) await join(cleo, work, 5);
  c.at(52);
  await server.createThread(ledger, work, { body: "Two charges have no receipt yet. I left them open rather than guess." });

  const agent = await room({ kind: "agent", id: "agt_01scout", title: "Scout" });
  if (org) {
    await join(ben, agent, 6);
    c.at(24);
    await server.createThread(ben, agent, { body: `${mentionToken(me.name!, me.id)} Scout's reply rate doubled this week. Worth raising its budget?` });
  }

  c.at(40);
  await server.triggerNotification({ orgId: ORG, recipientId: me.id, kind: "$approval.requested", data: { kind: "approval", ref: "apr_01jq8x2m4n6p8r0t2v4x6z8b0d", title: "Archive 6 invoices marked paid in the Finance project" }, by: ledger.id });
}
