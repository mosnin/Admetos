import { buildPushPayload, type PushSubscription, type VapidKeys } from "@block65/webcrypto-web-push";
import { fileIdOfRoom } from "@admetos/collab/files";
import { z } from "zod";
import type { DriveService, DriveCaller, FilesInbox, ApprovalReplies, RecordReplies } from "@admetos/contracts";
import { driveCallerOf, collabPrincipalOf } from "./shapes";
import { randomToken } from "./seal";
import type { SessionRecord } from "./vault";
import type { CollabBinding } from "./collab-binding";
import type { FilePushAction, FilePushDevice, FilePushTopics } from "../src/client/port";

const hour = 3600000,
  day = 24 * hour;
export const DEVICE_POLL = 15 * 60 * 1000;
const key = "files:device";
const testKey = "files:device-check";
export interface PushCheck {
  attempts: number[];
  generation: string;
  ticket?: string;
}
type TestResult = NonNullable<FilePushDevice["test"]>;
export interface FilePushEnv {
  FILES_PUSH_PUBLIC_KEY?: string;
  FILES_PUSH_PRIVATE_KEY?: string;
  FILES_PUSH_SUBJECT?: string;
}
type WorkerEnv = FilePushEnv & {
  DRIVE?: Pick<DriveService, "command">;
  COLLAB?: Pick<CollabBinding, "request">;
};
export interface DeviceState {
  org: string;
  sub: string;
  until: number;
  generation: string;
  subscription: PushSubscription;
  settings: FilePushTopics;
  // Keep the last set of opaque signal ids only, never names, file content,
  // collaboration excerpts, email addresses, or alert text.
  seen: string[];
  last: number;
  sent: number[];
  tickets: { ticket: string; at: number; focus: Focus }[];
}
export interface PushStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: DeviceState | PushCheck): Promise<void>;
  delete(key: string): Promise<unknown>;
  deleteAlarm(): Promise<void>;
  setAlarm(at: number): Promise<void>;
}
type Focus = "records" | "approvals" | "comments" | "attention";
export type Membership = DriveCaller["role"] | "retry" | "gone";
type Authorize = (s: SessionRecord) => Promise<Membership>;
const urlKey = (size: number) => z.string().regex(new RegExp("^[A-Za-z0-9_-]{" + size + "}$"));
const topics = z.strictObject({
  mentions: z.boolean(),
  requests: z.boolean(),
  deadlines: z.boolean(),
  zone: z.string().max(100),
  quiet: z.boolean(),
});
const actor = z.strictObject({ workspace: z.string().max(120), person: z.string().max(120) });
const parseSubscription = z.strictObject({
  endpoint: z.string().min(32).max(2048),
  expirationTime: z.number().finite().positive().nullable(),
  keys: z.strictObject({ auth: urlKey(22), p256dh: urlKey(87) }),
});
const deviceRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("enable"), actor, settings: topics, subscription: parseSubscription }),
  z.strictObject({ action: z.literal("disable"), actor }),
  z.strictObject({ action: z.literal("test"), actor }),
]);
export function credentials(env: FilePushEnv): VapidKeys | null {
  const { FILES_PUSH_PUBLIC_KEY: publicKey, FILES_PUSH_PRIVATE_KEY: privateKey, FILES_PUSH_SUBJECT: subject } = env;
  return urlKey(87).safeParse(publicKey).success &&
    publicKey?.startsWith("B") &&
    urlKey(43).safeParse(privateKey).success &&
    subject &&
    /^mailto:[^@\s]+@[^@\s]+$/.test(subject)
    ? { publicKey, privateKey, subject }
    : null;
}

/** Only the dedicated delivery paths of supported browser providers. Never
 * use a browser-supplied arbitrary destination, a proxy or a redirect. */
export function pushProvider(raw: string) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.port || u.username || u.password || u.hash || u.search || u.href !== raw) return false;
    switch (u.hostname) {
      case "fcm.googleapis.com":
        return /^\/(?:wp|fcm)\/send\/[A-Za-z0-9_:\-]{20,1800}$/.test(u.pathname);
      case "updates.push.services.mozilla.com":
        return /^\/wpush\/v[12]\/[A-Za-z0-9_\-=]{20,1800}$/.test(u.pathname);
      case "web.push.apple.com":
        return /^\/[A-Za-z0-9_\-]{20,1800}$/.test(u.pathname);
      default:
        return false;
    }
  } catch {
    return false;
  }
}
function quiet(s: FilePushTopics, now: number) {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: s.zone, hourCycle: "h23", hour: "2-digit" }).format(now));
  return s.quiet && (hour < 8 || hour >= 22);
}
function subscriptionValid(action: Extract<FilePushAction, { action: "enable" }>, now: number) {
  const { subscription: t, settings: s } = action;
  try {
    quiet(s, now); // Validate the time zone even if quiet hours are currently off.
    return (
      (s.mentions || s.deadlines || s.requests) &&
      t.keys.p256dh.startsWith("B") &&
      pushProvider(t.endpoint) &&
      (!t.expirationTime || t.expirationTime > now)
    );
  } catch {
    return false;
  }
}

const mentions = z.object({
  notifications: z.array(
    z.object({
      id: z.string().max(150),
      roomId: z.string().optional(),
      threadId: z.string().optional(),
      updatedAt: z.number(),
      readAt: z.number().nullish(),
      activity: z.array(z.object({ reason: z.string() })),
    }),
  ),
});
/** Only the authenticated, access-filtered queues participate. Combining
 * several changes yields one generic notification and a safe inbox link. */
export async function signals(env: WorkerEnv, s: SessionRecord, opts: FilePushTopics, now: number) {
  const d = env.DRIVE,
    c = driveCallerOf(s),
    person = collabPrincipalOf(s);
  if (!d || !c || !person) throw new Error("Unavailable");
  const items = new Map<string, Focus>();
  if (opts.requests) {
    const r = await d.command(c, { op: "inbox" }, s.emailVerified ? { verifiedEmail: s.email } : {});
    if (!r.ok) throw new Error("Unavailable");
    const box = r.value as FilesInbox;
    for (const a of box.requests) items.set(a.id, "attention");
  }
  if (opts.deadlines && !c.personal) {
    const records = await d.command(c, { op: "recordQueue", view: "mine" });
    if (!records.ok) throw new Error("Unavailable");
    for (const t of (records.value as RecordReplies["recordQueue"]).items) {
      const due = Date.parse(t.due);
      if (t.mine && due > now && due <= now + day) items.set(t.id, "records");
    }
    const r = await d.command(c, { op: "approvalQueue", view: "mine" });
    if (!r.ok) throw new Error("Unavailable");
    for (const { review } of (r.value as ApprovalReplies["approvalQueue"]).items) {
      const due = Date.parse(review.due);
      if (review.mayVote && due > now && due <= now + day) items.set(review.id, "approvals");
    }
  }
  if (opts.mentions && env.COLLAB) {
    const r = await env.COLLAB.request(person, "GET", "/v1/inbox?limit=50");
    const parsed = mentions.safeParse(r.body);
    if (r.status !== 200 || !parsed.success) throw new Error("Unavailable");
    for (const n of parsed.data.notifications) {
      if (n.readAt != null || !n.roomId || !fileIdOfRoom(n.roomId) || !n.threadId || !n.activity.some((a) => a.reason === "mention"))
        continue;
      items.set(n.id + "/" + n.updatedAt, "comments");
    }
  }
  return items;
}
type Sender = (s: PushSubscription, k: VapidKeys, ticket: string, valid: () => Promise<boolean>, test?: boolean) => Promise<number>;
export async function dispatch(
  s: PushSubscription,
  k: VapidKeys,
  ticket: string,
  valid: () => Promise<boolean>,
  send: typeof fetch = fetch,
  test = false,
) {
  if (!pushProvider(s.endpoint)) return 410;
  const payload = await buildPushPayload(
    {
      data: { ticket, ...(test ? { test: true } : {}) },
      options: { ttl: 300, urgency: "normal", topic: test ? "files-test" : "admetos-files" },
    },
    s,
    k,
  );
  if (!(await valid())) return 409;
  const res = await send(s.endpoint, { ...payload, redirect: "error", signal: AbortSignal.timeout(8000) });
  await res.body?.cancel().catch(() => undefined);
  return res.status;
}

export class FilePush {
  constructor(
    private store: PushStorage,
    private env: WorkerEnv,
    private session: () => Promise<SessionRecord | undefined>,
    private authorize: Authorize,
    private send: Sender = (s, k, ticket, valid, test) => dispatch(s, k, ticket, valid, fetch, test),
    private clock: () => number = Date.now,
  ) {}
  private async current() {
    const [d, r] = await Promise.all([this.store.get<DeviceState>(key), this.session()]);
    return d && r?.org && d.sub === r.sub && d.org === r.org.id && d.until > this.clock() ? { d, r } : null;
  }
  private async valid(generation: string) {
    return (await this.current())?.d.generation === generation;
  }
  async clear() {
    await Promise.all([this.store.delete(key), this.store.deleteAlarm()]);
  }
  private checking = false;
  // A voluntary delivery check never changes the scheduled alerts or
  // supplies a destination. Keep its rate budget across opt-out and
  // re-enrollment, until the session is cleared by the vault.
  private async testDevice(keys: VapidKeys): Promise<TestResult> {
    if (this.checking) return { status: "retry" };
    this.checking = true;
    try {
      const state = await this.current();
      if (!state) return { status: "expired" };
      const { d, r } = state;
      const valid = () => this.valid(d.generation);
      const previous = await this.store.get<PushCheck>(testKey);
      const now = this.clock();
      const attempts = (previous?.attempts ?? []).filter((at) => at > now - day);
      const retryAt = Math.max(attempts.length >= 3 ? attempts[0]! + day : 0, attempts.length ? attempts.at(-1)! + DEVICE_POLL : 0);
      if (retryAt > now) return { status: "limited", retryAt };
      const authorized = await this.authorize(r);
      if (!(await valid()) || authorized === "retry") return { status: "retry" };
      if (authorized === "gone") {
        await this.clear();
        return { status: "expired" };
      }
      const ticket = randomToken(18);
      const proof = { generation: d.generation, attempts: [...attempts, now], ticket };
      await this.store.put(testKey, proof);
      if (!(await valid())) return { status: "expired" };
      const code = await this.send(d.subscription, keys, ticket, valid, true);
      if (!(await valid())) return { status: "expired" };
      if (code === 404 || code === 410) {
        await this.clear();
        return { status: "expired" };
      }
      return code >= 200 && code < 300 ? { status: "sent", ticket } : { status: "retry" };
    } catch {
      return { status: "retry" };
    } finally {
      this.checking = false;
    }
  }
  async device(input?: unknown): Promise<FilePushDevice | null> {
    const s = await this.session(),
      now = this.clock();
    if (!s?.org || now >= s.createdAt + 30 * day) return null;
    const k = credentials(this.env);
    const available = !!k && !!this.env.DRIVE;
    const req = input === undefined ? undefined : deviceRequest.safeParse(input);
    let test: TestResult | undefined;
    if (req) {
      if (!req.success || req.data.actor.person !== s.sub || req.data.actor.workspace !== s.org.id) return null;
      if (req.data.action === "disable") await this.clear();
      else if (req.data.action === "test") {
        if (!available || !k) return null;
        test = await this.testDevice(k);
      } else {
        const a = req.data;
        if (!available || !subscriptionValid(a, now)) return null;
        const current = await this.current();
        const expiry = a.subscription.expirationTime ?? Infinity;
        await this.store.put(key, {
          org: s.org.id,
          sub: s.sub,
          until: Math.min(expiry, s.createdAt + 30 * day),
          generation: randomToken(),
          subscription: a.subscription,
          settings: a.settings,
          seen: current?.d.seen ?? [],
          last: current?.d.last ?? 0,
          sent: current?.d.sent ?? [],
          tickets: [],
        });
        await this.store.setAlarm(now + DEVICE_POLL);
      }
    }
    const current = await this.current();
    return {
      available,
      ...(test ? { test } : {}),
      ...(available ? { publicKey: k!.publicKey! } : {}),
      ...(current ? { settings: current.d.settings, until: current.d.until } : {}),
    };
  }
  async target(ticket: string) {
    const state = await this.current();
    if (state && /^[A-Za-z0-9_-]{24}$/.test(ticket)) {
      const proof = await this.store.get<PushCheck>(testKey);
      if (proof?.generation === state.d.generation && proof.ticket === ticket && (proof.attempts.at(-1) ?? 0) > this.clock() - DEVICE_POLL)
        return "/files?" + new URLSearchParams({ workspace: state.d.org, view: "inbox" });
    }
    const match = state?.d.tickets.find((t) => t.ticket === ticket && t.at > this.clock() - day);
    return state && match ? "/files?" + new URLSearchParams({ workspace: state.d.org, view: "inbox", activity: match.focus }) : null;
  }
  async alarm() {
    const state = await this.current(),
      keys = credentials(this.env),
      now = this.clock();
    if (!state || !keys || !this.env.DRIVE) return this.clear();
    const { r, d } = state;
    await this.store.setAlarm(Math.min(d.until, now + DEVICE_POLL));
    if (quiet(d.settings, now) || now - d.last < hour) return;
    d.sent = d.sent.filter((t) => t > now - day);
    if (d.sent.length >= 8) return;
    const valid = () => this.valid(d.generation);
    const role = await this.authorize(r);
    if (!(await valid()) || role === "retry") return;
    if (role === "gone") return this.clear();
    const items = await signals(this.env, { ...r, org: { ...r.org!, role } }, d.settings, now);
    const fresh = new Set([...items].filter(([id]) => !d.seen.includes(id)).map(([, focus]) => focus));
    if (!(await valid())) return;
    if (fresh.size) {
      const ticket = randomToken(18);
      const status = await this.send(d.subscription, keys, ticket, valid);
      if (!(await valid())) return;
      if (status === 410 || status === 404) return this.clear();
      if (status < 200 || status >= 300) return;
      const focus = fresh.size === 1 ? [...fresh][0]! : "attention";
      d.last = now;
      d.sent.push(now);
      d.tickets = [{ ticket, at: now, focus }, ...d.tickets.filter((t) => t.at > now - day)].slice(0, 8);
    }
    d.seen = [...items.keys()];
    await this.store.put(key, d);
  }
}
