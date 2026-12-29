import { describe, it, expect, vi } from "vitest";
import { fileRoomId } from "@admetos/collab/files";
import {
  credentials,
  dispatch,
  FilePush,
  pushProvider,
  DEVICE_POLL,
  type DeviceState,
  type PushCheck,
  type PushStorage,
  type Membership,
} from "../worker/file-push";
import { randomToken } from "../worker/seal";
import type { SessionRecord } from "../worker/vault";
import type { Env } from "../worker/index";
import type { DriveCaller, FilesCommand } from "@admetos/contracts";
const hour = 3600000;
const endpoint = "https://fcm.googleapis.com/wp/send/" + randomToken(40);
const publicKey = "B" + randomToken(64);
const settings = { zone: "UTC", mentions: true, deadlines: true, requests: true, quiet: true };
const actor = { workspace: "org_studio", person: "usr_test" };
const subscription = { endpoint, expirationTime: null, keys: { p256dh: publicKey, auth: randomToken(16) } };
const enable = { action: "enable", settings, actor, subscription };
function setup() {
  let check: PushCheck | undefined;
  let state: DeviceState | undefined,
    scheduled: number | null = null;
  let now = Date.parse("2026-01-05T10:00Z");
  const store: PushStorage = {
    get: async <T>(key: string) => structuredClone(key === "files:device" ? state : check) as T | undefined,
    put: async (_, value) => {
      if ("attempts" in value) check = structuredClone(value);
      else state = structuredClone(value);
    },
    delete: async () => {
      state = undefined;
    },
    setAlarm: async (t) => {
      scheduled = t;
    },
    deleteAlarm: async () => {
      scheduled = null;
    },
  };
  let active: SessionRecord | undefined = {
    sub: actor.person,
    sid: "sid",
    email: "test@example.test",
    emailVerified: true,
    name: "Person",
    createdAt: now,
    refreshToken: "never share",
    org: { id: actor.workspace, slug: "studio", name: "Private One", personal: false, role: "owner" },
  };
  const requests: { id: string; name: string }[] = [];
  const items: { review: { id: string; mayVote: boolean; due: string; name?: string } }[] = [];
  const records: { id: string; due: string; mine: boolean }[] = [];
  const notifications: {
    id: string;
    roomId: string;
    threadId: string;
    updatedAt: number;
    readAt?: number;
    activity: { reason: string }[];
  }[] = [];
  const roles: string[] = [];
  const env = {
    FILES_PUSH_PUBLIC_KEY: publicKey,
    FILES_PUSH_PRIVATE_KEY: randomToken(32),
    FILES_PUSH_SUBJECT: "mailto:owner@example.test",
    DRIVE: {
      command: async (c: DriveCaller, a: FilesCommand) => {
        roles.push(c.role);
        if (a.op === "recordQueue") return { ok: true, value: { items: records } };
        if (a.op === "inbox") return { ok: true, value: { requests } };
        return { ok: true, value: { items } };
      },
    },
    COLLAB: { request: async () => ({ status: 200, body: { notifications } }) },
  } as unknown as Env;
  let allowed: Membership = "member";
  const authorize = vi.fn(async () => allowed);
  const send = vi.fn(async (_s: unknown, _keys: unknown, _ticket: string, _live: () => Promise<boolean>) => 201);
  const push = new FilePush(
    store,
    env,
    async () => active,
    authorize,
    send,
    () => now,
  );
  const add = (id = "ask_01") => requests.push({ id, name: "Confidential document" });
  const mention = (id = "note1") =>
    notifications.push({
      id,
      roomId: fileRoomId("fil_aaaaaaaaaaaaaaaa")!,
      threadId: "th_aaa",
      updatedAt: now,
      activity: [{ reason: "mention" }],
    });
  return {
    env,
    push,
    send,
    store,
    roles,
    requests,
    records,
    items,
    notifications,
    add,
    mention,
    authorize,
    time: () => now,
    tick: (n: number) => {
      now += n;
    },
    state: () => state,
    alarm: () => scheduled,
    leave: () => {
      active = undefined;
    },
    role: (m: Membership) => {
      allowed = m;
    },
  };
}
describe("Device alerts for Files", () => {
  it("requires server configuration, the current workspace, a supported subscription and an active session", async () => {
    const { env, push, alarm, leave } = setup();
    expect(await push.device()).toEqual({ available: true, publicKey });
    expect(await push.device({ ...enable, actor: { ...actor, workspace: "org_other" } })).toBeNull();
    expect(await push.device({ ...enable, settings: { ...settings, zone: "invalid/time" } })).toBeNull();
    expect(await push.device({ ...enable, subscription: { ...subscription, endpoint: "https://other.example.test/send" } })).toBeNull();
    delete env.FILES_PUSH_PRIVATE_KEY;
    expect(await push.device(enable)).toBeNull();
    expect(alarm()).toBeNull();
    expect(await push.device()).toEqual({ available: false });
    leave();
    expect(await push.device()).toBeNull();
  });
  it("tests only the enrolled device, never replaying or consuming a pending activity", async () => {
    const w = setup();
    const check = { action: "test", actor };
    expect((await w.push.device(check))?.test?.status).toBe("expired");
    expect(w.send).not.toHaveBeenCalled();
    await w.push.device(enable);
    expect(await w.push.device({ ...check, subscription })).toBeNull();
    expect(await w.push.device({ ...check, actor: { ...actor, person: "other" } })).toBeNull();
    expect(w.send).not.toHaveBeenCalled();
    w.add();
    const result = await w.push.device(check);
    if (result?.test?.status !== "sent") throw Error("Expected a delivery check");
    const test = result.test.ticket;
    expect(test).toMatch(/^[a-zA-Z0-9_-]{24}$/);
    expect(await w.push.target(test)).toBe("/files?workspace=org_studio&view=inbox");
    expect(w.send).toHaveBeenCalledWith(subscription, expect.any(Object), test, expect.any(Function), true);
    expect(JSON.stringify(await w.push.device())).not.toContain(test);
    expect(w.state()?.seen).toEqual([]);
    expect(w.roles).toEqual([]);
    expect(w.state()?.tickets).toEqual([]);
    expect(w.state()?.sent).toEqual([]);
    await w.push.alarm();
    expect(w.send).toHaveBeenCalledTimes(2);
    expect(w.state()?.seen).toEqual(["ask_01"]);
    const activity = w.send.mock.calls[1]![2];
    expect(await w.push.target(activity)).toContain("activity=attention");
    w.tick(DEVICE_POLL);
    expect(await w.push.target(test)).toBeNull();
    expect(await w.push.target(activity)).toContain("activity=attention");
  });
  it("limits concurrent checks and preserves the rate budget across re-enrollment", async () => {
    const w = setup();
    const check = { action: "test", actor };
    await w.push.device(enable);
    const batch = await Promise.all([w.push.device(check), w.push.device(check)]);
    expect(batch.map((x) => x?.test?.status).sort()).toEqual(["retry", "sent"]);
    const start = w.time();
    await w.push.device({ action: "disable", actor });
    await w.push.device(enable);
    expect((await w.push.device(check))?.test).toEqual({ status: "limited", retryAt: start + DEVICE_POLL });
    for (const status of ["retry", "sent"]) {
      w.tick(DEVICE_POLL);
      if (status === "retry") w.send.mockResolvedValueOnce(503);
      expect((await w.push.device(check))?.test?.status).toBe(status);
    }
    w.tick(DEVICE_POLL);
    expect((await w.push.device(check))?.test).toEqual({ status: "limited", retryAt: start + 24 * hour });
    expect(w.send).toHaveBeenCalledTimes(3);
    w.tick(24 * hour);
    w.send.mockResolvedValueOnce(410);
    expect((await w.push.device(check))?.test?.status).toBe("expired");
    expect(w.state()).toBeUndefined();
  });
  it("rechecks membership, settings and logout when a request is in flight", async () => {
    for (const op of ["retry", "gone", "logout", "disable", "replace", "offline"]) {
      const w = setup();
      await w.push.device(enable);
      if (op === "retry" || op === "gone") w.role(op);
      else if (op === "offline") w.send.mockRejectedValueOnce(Error("offline"));
      else
        w.authorize.mockImplementationOnce(async () => {
          if (op === "logout") w.leave();
          else if (op === "disable") await w.push.clear();
          else await w.push.device(enable);
          return "owner";
        });
      const reply = await w.push.device({ action: "test", actor });
      expect(reply?.test?.status).not.toBe("sent");
      if (op !== "offline") expect(w.send).not.toHaveBeenCalled();
      if (op === "gone") expect(w.state()).toBeUndefined();
    }
  });
  it("allows only supported HTTPS providers with fixed delivery paths", () => {
    for (const uri of [
      endpoint,
      "https://updates.push.services.mozilla.com/wpush/v2/" + randomToken(),
      "https://web.push.apple.com/" + randomToken(),
    ])
      expect(pushProvider(uri)).toBe(true);
    for (const uri of [
      "https://example.test/",
      endpoint + "?extra=1",
      endpoint + "#x",
      "http://fcm.googleapis.com/wp/send/" + randomToken(),
      endpoint.replace("/wp/", "/other/"),
      endpoint.replace(".com/", ".com.test/"),
    ])
      expect(pushProvider(uri)).toBe(false);
  });
  it("batches events, uses the current role, keeps only ids and follows a one-day link to the active sign-in", async () => {
    const w = setup();
    const { push, add, mention, roles, state, send } = w;
    const status = await push.device(enable);
    expect(status?.settings).toEqual(settings);
    expect(w.alarm()).toBe(w.time() + DEVICE_POLL);
    expect(JSON.stringify(status)).not.toContain(endpoint);
    add();
    mention();
    await push.alarm();
    expect(send).toHaveBeenCalledTimes(1);
    expect(roles.every((r) => r === "member")).toBe(true);
    expect(JSON.stringify(state())).not.toContain("Confidential");
    const ticket = send.mock.calls[0]![2];
    expect(await push.target(ticket)).toBe("/files?workspace=org_studio&view=inbox&activity=attention");
    expect(await push.target("unknown")).toBeNull();
    w.tick(hour);
    await push.alarm();
    expect(send).toHaveBeenCalledTimes(1);
    mention("next");
    await push.alarm();
    expect(send).toHaveBeenCalledTimes(2);
    expect(await push.target(send.mock.calls[1]![2])).toContain("activity=comments");
    w.tick(24 * hour);
    expect(await push.target(ticket)).toBeNull();
    await push.device({ action: "disable", actor });
    expect(w.state()).toBeUndefined();
    expect(w.alarm()).toBeNull();
  });
  it("suppresses unrelated rooms, handled mentions and decisions outside the 24-hour deadline", async () => {
    const w = setup();
    await w.push.device(enable);
    w.mention();
    w.mention("read");
    w.notifications[0]!.roomId = "another-room";
    w.notifications[1]!.readAt = w.time();
    const request = { id: "approval", mayVote: true, due: new Date(w.time() + 25 * hour).toISOString() };
    w.items.push({ review: request });
    await w.push.alarm();
    expect(w.send).not.toHaveBeenCalled();
    w.tick(hour);
    await w.push.alarm();
    expect(w.send).toHaveBeenCalledTimes(1);
    expect(await w.push.target(w.send.mock.calls[0]![2])).toContain("activity=approvals");
    w.tick(hour);
    request.mayVote = false;
    request.id = "done";
    await w.push.alarm();
    expect(w.send).toHaveBeenCalledTimes(1);
  });
  it("routes a named document request approaching its deadline without putting the file in the link", async () => {
    const w = setup();
    await w.push.device(enable);
    w.records.push({ id: "rcd_001", mine: true, due: new Date(w.time() + 2 * hour).toISOString() });
    await w.push.alarm();
    expect(await w.push.target(w.send.mock.calls[0]![2])).toBe("/files?workspace=org_studio&view=inbox&activity=records");
    w.records.length = 0;
    w.tick(hour);
    await w.push.alarm();
    expect(w.state()?.seen).toEqual([]);
  });
  it("handles quiet hours, transient provider errors, rate limits and an expired endpoint", async () => {
    const w = setup();
    await w.push.device(enable);
    w.add();
    w.tick(12 * hour);
    await w.push.alarm();
    expect(w.authorize).not.toHaveBeenCalled();
    w.tick(10 * hour);
    w.send.mockResolvedValueOnce(503);
    await w.push.alarm();
    expect(w.state()?.seen).toEqual([]);
    w.tick(DEVICE_POLL);
    await w.push.alarm();
    expect(w.state()?.seen).toEqual(["ask_01"]);
    w.add("next");
    w.tick(DEVICE_POLL);
    await w.push.alarm();
    expect(w.send).toHaveBeenCalledTimes(2);
    w.send.mockResolvedValueOnce(410);
    w.tick(hour);
    await w.push.alarm();
    expect(w.alarm()).toBeNull();
    expect(w.state()).toBeUndefined();
  });
  it("will not resume monitoring after logout, membership removal or an intervening opt-out", async () => {
    for (const code of ["logout", "expired", "gone", "stop", "retry"]) {
      const w = setup();
      await w.push.device(enable);
      w.add();
      if (code === "logout") w.leave();
      if (code === "expired") w.tick(31 * 24 * hour);
      if (code === "gone" || code === "retry") w.role(code);
      if (code === "stop")
        w.authorize.mockImplementationOnce(async () => {
          await w.push.clear();
          return "member";
        });
      await w.push.alarm();
      expect(w.send).not.toHaveBeenCalled();
      if (code === "retry") expect(w.alarm()).toBeGreaterThan(w.time());
      else expect(w.alarm()).toBeNull();
    }
  });
  it("builds a standard padded Web Push request and checks for opt-out before contacting a provider", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);
    const jwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
    const key = btoa(String.fromCharCode(...raw))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const device = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    const bytes = new Uint8Array((await crypto.subtle.exportKey("raw", device.publicKey)) as ArrayBuffer);
    const p256dh = btoa(String.fromCharCode(...bytes))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const vapid = credentials({
      FILES_PUSH_PUBLIC_KEY: key,
      FILES_PUSH_PRIVATE_KEY: jwk.d!,
      FILES_PUSH_SUBJECT: "mailto:files@example.test",
    })!;
    const target = { ...subscription, keys: { auth: randomToken(16), p256dh } };
    const ticket = randomToken(18);
    let calls = 0;
    const receiver: typeof fetch = async (url, init) => {
      ++calls;
      expect(url).toBe(endpoint);
      expect(init?.redirect).toBe("error");
      const h = new Headers(init?.headers);
      expect(h.get("content-encoding")).toBe("aes128gcm");
      expect(h.get("authorization")).toMatch(/^vapid /);
      expect(h.get("ttl")).toBe("300");
      expect((init?.body as Uint8Array).length).toBe(4096);
      return new Response(null, { status: 201 });
    };
    expect(await dispatch(target, vapid, ticket, async () => false, receiver)).toBe(409);
    expect(await dispatch(target, vapid, ticket, async () => true, receiver)).toBe(201);
    expect(calls).toBe(1);
    expect(
      await dispatch(
        target,
        vapid,
        ticket,
        async () => true,
        async (url, init) => {
          const h = new Headers(init?.headers);
          expect(h.get("topic")).toBe("files-test");
          return receiver(url, init);
        },
        true,
      ),
    ).toBe(201);
  });
});
