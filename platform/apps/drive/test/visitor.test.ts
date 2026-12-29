import { describe, expect, it } from "vitest";
import type { DriveCaller, FilesCommand, FilesReplies } from "@admetos/contracts";
import { person, text, http, world, ADA, BOB, ORG, OTHER_ORG } from "./harness.js";
import { createFolder, writeFile, trash, restore, sweep } from "../src/drive.js";
import { visitorService } from "../src/visitor-mail.js";
const origin = "https://drive.test",
  email = "bob@example.test",
  day = 86400_000,
  secret = "only-used-inside-this-visitor-test".repeat(2);
const policy = { external: true, links: false, privateStart: false, externalEdits: false, visitorCodes: true };
const owner: DriveCaller = { orgId: ORG, userId: ADA, role: "owner", personal: true };
const recipient: DriveCaller = { orgId: OTHER_ORG, userId: BOB, role: "member", personal: false };
const pick = (r: Response) => r.headers.get("set-cookie")?.split(";")[0] ?? "";
const contents = "A private note <script>document.write('oops')</script>";
async function setup(bytes = text(contents)) {
  const w = world(),
    d = w.drive,
    p = person(ADA, "owner", ORG, { personal: true });
  const mailbox: { to: string; code: string }[] = [];
  const h = await http(w);
  const folder = await createFolder(d, p, { parentId: null, name: "Private folder" });
  const file = await writeFile(d, p, { name: "Draft.txt", bytes, folderId: folder.id });
  d.visitor = {
    origin,
    secret,
    async send(to, code) {
      mailbox.push({ to, code });
    },
  };
  d.filePrincipal = async (who) => ({ kind: "person", role: who.id === ADA ? "owner" : "member", personal: who.org === ORG });
  const action = async <C extends FilesCommand>(command: C, from = owner) => {
    const result = await w.service.command(from, command, { verifiedEmail: from === owner ? "ada@example.test" : email });
    if (!result.ok) throw new Error(result.message);
    return result.value as FilesReplies[C["op"]];
  };
  const expiresAt = new Date(d.now() + 20 * day).toISOString();
  const invite = {
    op: "invite",
    id: file.id,
    role: "viewer",
    email: "Bob@example.test",
    note: "Message inside Files only",
    expiresAt,
    visitor: true,
  } as const;
  const open = async () => {
    await action({ op: "policy", value: policy });
    const result = await action(invite);
    expect(result.visitor).toEqual({ url: origin + "/visit/" + result.id, expiresAt: new Date(d.now() + 7 * day).toISOString() });
    return "/visit/" + result.id;
  };
  const post = (path: string, body: Record<string, string>, cookie = "", headers: Record<string, string> = {}) =>
    h.req(path, { method: "POST", headers: { cookie, origin, ...headers }, body: new URLSearchParams(body) });
  const send = (path: string, to = email) => post(path, { action: "send", email: to });
  const verify = (path: string, key: string, code = mailbox.at(-1)!.code) => post(path, { action: "verify", code }, key);
  const visit = async (path: string) => {
    const issued = await send(path);
    expect(mailbox.at(-1)).toMatchObject({ to: email, code: expect.stringMatching(/^\d{8}$/) });
    const session = await verify(path, pick(issued));
    expect(pick(session)).toMatch(/^__Host-FilesVisitor=/);
    return pick(session);
  };
  const get = (path: string, cookie = "", other: Record<string, string> = {}) => h.req(path, { headers: { cookie, ...other } });
  return { ...w, d, h, action, invite, mailbox, open, post, send, verify, get, visit, folder, file, p };
}

describe("Single-file visitor access", () => {
  it("requires both opt-ins, and only works for a viewer with a current sender", async () => {
    const { action, invite, d, folder, open, mailbox, h } = await setup();
    await expect(action(invite)).rejects.toThrow();
    const path = await open();
    expect(mailbox).toHaveLength(0);
    await expect(action({ ...invite, id: folder.id })).rejects.toThrow();
    await expect(action({ ...invite, email: "lee@example.test", role: "commenter" })).rejects.toThrow();
    const [entry] = await action({ op: "invitations", id: invite.id });
    expect(entry?.visitor?.url).toBe(origin + path);
    const incoming = await action({ op: "inbox" }, recipient);
    expect(incoming.incoming[0]?.visitor).toBeUndefined();
    d.filePrincipal = undefined;
    expect((await h.req(path)).status).toBe(404);
    d.visitor = undefined;
    await expect(action({ op: "policy", value: policy })).rejects.toThrow();
  });
  it("checks mandatory scan evidence before offering a guest link", async () => {
    const { action, invite, d } = await setup();
    await action({ op: "policy", value: policy });
    d.requireScanner = true;
    await expect(action(invite)).rejects.toThrow("inspection");
  });
  it("does not disclose file or recipient metadata and ignores forged forms, origins and missing cookies", async () => {
    const { h, post, open, mailbox, send, get } = await setup();
    const path = await open(),
      other = "/visit/inv_" + "a".repeat(32);
    const r = await h.req(path);
    expect(r.headers.get("cache-control")).toContain("no-store");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    const html = await r.text();
    for (const name of ["bob@", "ada@", "Draft.txt", "Message inside Files", "private note"]) expect(html).not.toContain(name);
    expect((await h.app.request("https://other.test" + path)).status).toBe(404);
    expect((await get(path + "/content")).status).toBe(404);
    for (const headers of [
      { origin: "null" },
      { origin: "https://other.test" },
      { "sec-fetch-site": "cross-site" },
      { "content-type": "text/plain" },
    ] as Record<string, string>[])
      expect((await post(path, { action: "send", email }, "", headers)).status).toBe(404);
    expect((await post(path, { action: "send", email: "a".repeat(3000) })).status).toBe(404);
    expect(
      (
        await h.req(path, {
          method: "POST",
          headers: { origin },
          body: new URLSearchParams("email=bob%40example.test&action=send&action=verify"),
        })
      ).status,
    ).toBe(404);
    for (const r of [await send(other), await send(path, "carol@example.test")]) {
      expect(r.status).toBe(303);
      expect(r.headers.get("location")).toMatch(/\?code=1$/);
      expect(pick(r)).toMatch(/^__Host-FilesCheck=/);
    }
    expect(mailbox).toHaveLength(0);
  });
  it("binds each one-time code to its requesting browser and invitation, verifies once under contention, and never stores bearer values", async () => {
    const { send, get, open, verify, mailbox, raw, action, invite, audit } = await setup();
    const path = await open(),
      issued = await send(path),
      key = pick(issued);
    expect(issued.headers.get("set-cookie")).toContain("Secure; HttpOnly; Path=/; SameSite=Strict; Max-Age=600");
    const challenge = raw.prepare("SELECT * FROM files_visitor").get();
    expect(JSON.stringify(challenge)).not.toContain(key.split("=")[1]!);
    expect(challenge?.proof).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(challenge)).not.toContain(email);
    expect(pick(await verify(path, ""))).toBe("");
    expect(pick(await verify(path, key + "; " + key))).toBe("");
    expect(pick(await verify("/visit/inv_" + "a".repeat(32), key))).toBe("");
    const outcomes = await Promise.all([verify(path, key), verify(path, key)]);
    const sessions = outcomes.map(pick).filter(Boolean);
    expect(sessions).toHaveLength(1);
    const session = sessions[0]!;
    expect(pick(await verify(path, key))).toBe("");
    const stored = raw.prepare("SELECT * FROM files_visitor").get();
    expect(stored).toMatchObject({ challenge: null, proof: null });
    expect(JSON.stringify(stored)).not.toContain(session.split("=")[1]!);
    expect((await action({ op: "invitations", id: invite.id }))[0]?.visitor?.verifiedAt).toBeTruthy();
    const html = await (await get(path, session)).text();
    expect(html).toContain("A private note &lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain(email);
    expect(html).not.toContain(mailbox[0]!.code);
    const content = await get(path + "/download", session, { range: "bytes=2-8" });
    expect(content.status).toBe(206);
    expect(content.headers.get("content-disposition")).toContain("attachment");
    expect(content.headers.get("access-control-allow-origin")).toBeNull();
    expect(await content.text()).toBe("private");
    expect(audit().filter((x) => x.action === "visitor.verified")).toHaveLength(1);
    expect(audit().some((x) => x.action === "visitor.download")).toBe(true);
  });
  it("applies retry, single-address delivery and code lifetime limits and fails closed after mail failure", async () => {
    const { d, send, open, clock, verify, mailbox, raw } = await setup();
    const path = await open(),
      key = pick(await send(path));
    await send(path);
    expect(mailbox.length).toBe(1);
    const wrong = mailbox[0]!.code === "12345678" ? "12345679" : "12345678";
    for (let i = 0; i < 5; i++) expect(pick(await verify(path, key, wrong))).toBe("");
    expect(pick(await verify(path, key))).toBe("");
    clock.t += 60001;
    const old = pick(await send(path));
    clock.t += 600001;
    expect(pick(await verify(path, old))).toBe("");
    const failed = d.visitor!.send;
    d.visitor!.send = async () => {
      throw new Error("unavailable");
    };
    expect((await send(path)).status).toBe(303);
    expect(raw.prepare("SELECT proof FROM files_visitor").get()?.proof).toBeNull();
    d.visitor!.send = failed;
    for (let i = 0; i < 6; i++) {
      clock.t += 60001;
      await send(path);
    }
    expect(mailbox.length).toBe(3);
    clock.t += 3600000;
    await sweep(d);
    await send(path);
    expect(mailbox.length).toBe(4);
  });
  it("refreshes after a second verification, handles sign out and expires browser and invitation separately", async () => {
    const { visit, send, get, open, post, clock, mailbox } = await setup();
    const path = await open(),
      first = await visit(path);
    clock.t += 60001;
    const second = await visit(path);
    expect((await get(path + "/download", first)).status).toBe(404);
    expect((await get(path + "/download", second)).status).toBe(200);
    const leave = await post(path, { action: "leave" }, second);
    expect(leave.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await get(path + "/download", second)).status).toBe(404);
    clock.t += 60001;
    const third = await visit(path);
    clock.t += 30 * 60000;
    expect((await get(path + "/download", third)).status).toBe(404);
    clock.t += 7 * day;
    await send(path);
    expect(mailbox.length).toBe(3);
  });
  it.each([
    "accept",
    "revoke",
    "endVisit",
    "spam",
    "decline",
    "block",
    "report",
    "edit",
    "policy",
    "replace",
    "trash",
    "scanner",
    "departed",
    "hide",
    "restrict",
  ] as const)("rechecks a visitor when access changes through %s", async (mode) => {
    const { action, d, p, file, folder, open, invite, visit, get, send, mailbox, clock, raw } = await setup();
    const path = await open(),
      id = path.split("/")[2]!,
      session = await visit(path);
    expect(await (await get(path + "/download", session)).text()).toBe(contents);
    switch (mode) {
      case "edit":
        await action({ op: "inviteUpdate", id, role: "commenter", expiresAt: invite.expiresAt });
        break;
      case "policy":
        await action({ op: "policy", value: { ...policy, visitorCodes: false } });
        await action({ op: "policy", value: policy });
        break;
      case "replace":
        await writeFile(d, p, { bytes: text("Next version"), name: file.name, replaceFileId: file.id, folderId: folder.id });
        break;
      case "trash":
        await trash(d, p, file.id);
        await restore(d, p, file.id);
        break;
      case "scanner":
        d.requireScanner = true;
        break;
      case "hide":
        raw.prepare("UPDATE file SET scan='blocked' WHERE id=?").run(file.id);
        break;
      case "departed":
        d.filePrincipal = async () => null;
        break;
      case "restrict":
        await action({ op: "delivery", id: folder.id, set: { scope: "readers", revision: 0, actions: ["download"] } });
        break;
      default:
        await action({ op: "inviteDecision", id, action: mode }, ["revoke", "endVisit"].includes(mode) ? owner : recipient);
    }
    expect((await get(path + "/content", session, { range: "bytes=1-3" })).status).toBe(404);
    expect((await get(path + "/download", session)).status).toBe(404);
    expect(await (await get(path, session)).text()).not.toContain("Draft.txt");
    if (mode === "endVisit") await action({ op: "inviteDecision", action: "accept", id }, recipient);
    if (mode === "spam") await action({ op: "inviteDecision", action: "restore", id }, recipient);
    if (mode === "replace") expect(await (await get(path + "/download", await visit(path))).text()).toBe("Next version");
    if (mode === "block" || mode === "report") {
      clock.t += 60001;
      const next = await action(invite);
      await send("/visit/" + next.id);
      expect(mailbox).toHaveLength(1);
    }
  });
  it("keeps range delivery and inline safe media separate from active documents", async () => {
    for (const [data, type] of [
      [text("OggS---"), "audio/ogg"],
      [text("<svg xmlns='x'></svg>"), "application/octet-stream"],
    ] as const) {
      const { visit, open, get } = await setup(data);
      const path = await open(),
        session = await visit(path);
      const r = await get(path + "/content", session, { range: "bytes=0-3" });
      expect(r.headers.get("content-type")).toBe(type);
      expect(r.headers.get("content-disposition")).toContain(type === "audio/ogg" ? "inline" : "attachment");
      expect(r.headers.get("content-security-policy")).toContain("sandbox");
      expect(new Uint8Array(await r.arrayBuffer())).toEqual(data.slice(0, 4));
    }
  });
  it("requires an explicit TLS mail service and keeps sensitive fields out of mail", async () => {
    const config = { PUBLIC_URL: origin, FILES_VISITOR_SECRET: secret };
    const deliveries: string[] = [];
    const port = {
      fetch: async (_u: unknown, init?: RequestInit) => {
        deliveries.push(String(init?.body));
        return new Response(null, { status: 202 });
      },
    };
    const ok = { ...config, FILES_VISITOR_MAIL: port };
    for (const options of [
      { PUBLIC_URL: "http://unsafe.test" },
      { FILES_VISITOR_SECRET: "tiny" },
      { DRIVE_URL_SECRET: secret },
      { FILES_STORAGE_JURISDICTION: "eu" },
    ])
      expect(visitorService({ ...ok, ...options })).toBeUndefined();
    expect(visitorService(config)).toBeUndefined();
    await visitorService(ok)!.send(email, "73234581");
    expect(JSON.parse(deliveries[0]!)).toEqual({ to: email, subject: expect.any(String), text: expect.stringContaining("73234581") });
    expect(deliveries[0]).not.toContain("https://");
    const provider = visitorService(
      { ...config, FILES_VISITOR_FROM: "mail@example.test", FILES_VISITOR_POSTMARK_TOKEN: "test" },
      async (input, init) => {
        expect(input).toBe("https://api.postmarkapp.com/email");
        expect(JSON.parse(String(init?.body))).toMatchObject({ To: email, TrackOpens: false, TrackLinks: "None" });
        return new Response(null, { status: 502 });
      },
    );
    await expect(provider!.send(email, "73234581")).rejects.toThrow("Delivery unavailable");
  });
});
