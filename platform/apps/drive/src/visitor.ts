import { DRIVE_WRITE_SCOPE } from "@admetos/contracts";
import { z } from "zod";
import { currentActor } from "./current.js";
import { forRecipient, restricted } from "./access/delivery.js";
import { sharingControls } from "./access/review.js";
import type { Drive } from "./core/context.js";
import { auditStmt } from "./core/journal.js";
import type { VisitorService } from "./core/ports.js";
import { streamVersion } from "./items/content.js";
import { recipientKey } from "./visitor-mail.js";
import { constantTimeEqual, hmacSha256Hex, randomText } from "./util.js";
import { landing, visitorPreview } from "./visitor-view.js";

const check = "__Host-FilesCheck",
  access = "__Host-FilesVisitor";
const minute = 60_000,
  challengeLife = 10 * minute,
  sessionLife = 30 * minute;
const baseHeaders = { "cache-control": "private, no-store", "cross-origin-resource-policy": "same-origin" };
const denied = () => new Response("This visit is unavailable.", { status: 404, headers: baseHeaders });
const redirect = (path: string, cookie?: string) =>
  new Response(null, { status: 303, headers: { ...baseHeaders, location: path, ...(cookie ? { "set-cookie": cookie } : {}) } });
const cookie = (name: string, token: string, ms: number) =>
  name + "=" + token + "; Secure; HttpOnly; Path=/; SameSite=Strict; Max-Age=" + Math.floor(ms / 1000);
const keyed = (config: VisitorService, ...parts: string[]) => hmacSha256Hex(config.secret, JSON.stringify(["files.visit", ...parts]));

function readCookie(req: Request, name: string) {
  const values = (req.headers.get("cookie") ?? "")
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.startsWith(name + "="));
  const value = values[0]?.slice(name.length + 1);
  return values.length === 1 && value && /^[a-zA-Z0-9]{36}$/.test(value) ? value : undefined;
}
function newCode() {
  let code = "";
  do {
    for (const b of crypto.getRandomValues(new Uint8Array(12))) if (b < 250 && code.length < 8) code += b % 10;
  } while (code.length < 8);
  return code;
}

async function parameters(req: Request) {
  if (
    !/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers.get("content-type") ?? "") ||
    Number(req.headers.get("content-length")) > 2048
  )
    return;
  const reader = req.body?.getReader();
  if (!reader) return;
  const data = new Uint8Array(2048);
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (size + chunk.value.length > data.length) {
        await reader.cancel();
        return;
      }
      data.set(chunk.value, size);
      size += chunk.value.length;
    }
  } finally {
    reader.releaseLock();
  }
  const values = new URLSearchParams(new TextDecoder().decode(data.subarray(0, size)));
  for (const key of values.keys()) if (!["action", "email", "code"].includes(key) || values.getAll(key).length !== 1) return;
  return values;
}

type FileVisit = {
  org_id: string;
  sender_id: string;
  target_id: string;
  recipient_email: string;
  visitor_until: number;
  expires_at: number;
  space_kind: string;
  name: string;
  version_id: string;
  object_key: string;
  media_type: string;
  bytes: number;
};

// Reused at issue, verification, and every read including video seeks.
// A visitor can never act as a workspace principal or address a sibling,
// folder, earlier revision, rendition, archive, or another invitation.
const available = `FROM file_invitation i
 JOIN files_policy p ON p.org_id=i.org_id AND p.allow_visitor=1 AND p.allow_external=1
 JOIN org_usage u ON u.org_id=i.org_id AND u.deleting=0
 JOIN file f ON f.org_id=u.org_id AND f.id=i.target_id AND f.trashed_at IS NULL AND f.scan='clean'
 JOIN file_version v ON v.file_id=f.id AND v.id=f.version_id AND v.scan='clean' AND v.org_id=u.org_id
 WHERE i.id=?1 AND i.role='viewer' AND i.state='pending' AND i.spam_by IS NULL
 AND i.accepted_by IS NULL AND i.expires_at>?2 AND i.visitor_until>?2 AND (?3=0 OR v.inspection='managed')
 AND f.space_kind<>'app' AND (f.space_kind<>'team' OR EXISTS(
   SELECT 1 FROM team t WHERE t.org_id=f.org_id AND t.team_id=f.space_ref AND t.deleted_at IS NULL))
 AND NOT EXISTS(SELECT 1 FROM departed WHERE org_id=i.org_id AND user_id=i.sender_id)
 AND NOT EXISTS(SELECT 1 FROM file_deletion WHERE target_id=f.id)
 AND NOT EXISTS(SELECT 1 FROM files_limited WHERE id=f.id)`;

async function eligible(d: Drive, id: string, cond: { email: string } | { version: string } | { session: string }) {
  if (!d.filePrincipal) return;
  const condition =
    "email" in cond
      ? "i.recipient_email=?4"
      : "version" in cond
        ? "v.id=?4"
        : "EXISTS(SELECT 1 FROM files_visitor x WHERE x.invitation=i.id AND x.version_id=v.id AND x.session=?4 AND x.session_until>?2)";
  const row = await d.db
    .prepare(
      `SELECT i.org_id,i.sender_id,i.target_id,i.recipient_email,i.visitor_until,i.expires_at,
 f.name,f.space_kind,f.version_id,v.object_key,v.media_type,v.bytes ${available} AND ${condition}`,
    )
    .bind(id, d.now(), +!!d.requireScanner, "email" in cond ? cond.email : "version" in cond ? cond.version : cond.session)
    .first<FileVisit>();
  if (!row) return;
  const sender = await currentActor(d, {
    kind: "person",
    orgId: row.org_id,
    userId: row.sender_id,
    role: "owner",
    personal: false,
    scopes: [DRIVE_WRITE_SCOPE],
  });
  if (sender?.kind !== "person" || (row.space_kind === "team" && sender.role === "member")) return;
  const controls = await sharingControls(d, sender, row.target_id);
  if (!controls.manager || controls.limited) return;
  if ((await restricted(d, forRecipient(null), row.org_id, [row.target_id], ["share", "external", "download", "copy", "print"])).size) return;
  const key = await recipientKey(d.urlSecret, row.recipient_email);
  return { row, key };
}

const stillEligible = `EXISTS (SELECT 1 ${available} AND v.id=?4 AND NOT EXISTS (
 SELECT 1 FROM file_block b WHERE b.sender_id=i.sender_id AND b.recipient_key=?5))`;

async function withinLimit(d: Drive, cfg: VisitorService, id: string, row: FileVisit) {
  const limits = [
    ["invitation", id, 4],
    ["address", row.recipient_email, 8],
    ["sender", row.sender_id, 20],
    ["org", row.org_id, 80],
  ] as const;
  const window = Math.floor(d.now() / 3600000);
  const counters = await Promise.all(
    limits.map(async ([kind, value]) =>
      d.db
        .prepare(
          `INSERT INTO files_throttle(user_id,operation,window,uses)
 VALUES(?,?,?,1) ON CONFLICT(user_id,operation) DO UPDATE SET window=excluded.window,
 uses=CASE WHEN window<>excluded.window THEN 1 ELSE uses+1 END RETURNING uses`,
        )
        .bind(await keyed(cfg, "budget", kind, value), "visitor." + kind, window),
    ),
  );
  const results = await d.db.batch<{ uses: number }>(counters);
  return limits.every(([, , max], i) => (results[i]?.results[0]?.uses ?? Infinity) <= max);
}

// The caller always receives the same page, even for a non-existent
// invitation or a rejected delivery. Only the recorded recipient gets mail.
async function issue(d: Drive, cfg: VisitorService, id: string, email: string, token: string) {
  const entry = await eligible(d, id, { email });
  if (!entry) return;
  const { row, key } = entry;
  const code = newCode(),
    challenge = await keyed(cfg, "challenge", id, token);
  const proof = await keyed(cfg, "proof", id, row.version_id, challenge, code);
  const now = d.now(),
    expires = Math.min(row.visitor_until, row.expires_at, now + challengeLife);
  const saved = await d.db
    .prepare(
      `INSERT INTO files_visitor(invitation,version_id,issued,challenge,proof,expires)
 SELECT ?1,?4,?2,?6,?7,?8 WHERE ${stillEligible}
 ON CONFLICT(invitation) DO UPDATE SET challenge=excluded.challenge,proof=excluded.proof,
 attempts=0,issued=excluded.issued,expires=max(coalesce(session_until,0),excluded.expires)
 WHERE version_id=excluded.version_id AND issued+60000<=excluded.issued RETURNING invitation`,
    )
    .bind(id, now, +!!d.requireScanner, row.version_id, key, challenge, proof, expires)
    .first();
  if (!saved) return;
  let delivered = false;
  try {
    if (!(await withinLimit(d, cfg, id, row))) return;
    await cfg.send(row.recipient_email, code);
    delivered = true;
  } finally {
    if (!delivered)
      await d.db.prepare("UPDATE files_visitor SET proof=NULL,challenge=NULL WHERE invitation=? AND challenge=?").bind(id, challenge).run();
  }
}

async function verify(d: Drive, cfg: VisitorService, id: string, token: string, code: string) {
  const challenge = await keyed(cfg, "challenge", id, token);
  // Consume one of five attempts before doing anything with the submitted
  // digits. A competing verification cannot reuse a consumed proof.
  const guess = await d.db
    .prepare(
      `UPDATE files_visitor SET attempts=attempts+1 WHERE invitation=? AND challenge=?
 AND proof IS NOT NULL AND attempts<5 AND issued+600000>? RETURNING proof,version_id`,
    )
    .bind(id, challenge, d.now())
    .first<{ proof: string; version_id: string }>();
  if (!guess || !constantTimeEqual(guess.proof, await keyed(cfg, "proof", id, guess.version_id, challenge, code))) return;
  const entry = await eligible(d, id, { version: guess.version_id });
  if (!entry) return;
  const { row, key } = entry;
  const fresh = randomText(36),
    session = await keyed(cfg, "session", id, fresh);
  const now = d.now(),
    end = Math.min(now + sessionLife, row.expires_at, row.visitor_until);
  if (end <= now) return;
  const [accepted] = await d.db.batch([
    d.db
      .prepare(
        `UPDATE files_visitor SET session=?6,session_until=?7,expires=?7,challenge=NULL,proof=NULL
   WHERE invitation=?1 AND version_id=?4 AND challenge=?8 AND proof=?9 AND issued+600000>?2 AND ${stillEligible} RETURNING invitation`,
      )
      .bind(id, now, +!!d.requireScanner, row.version_id, key, session, end, challenge, guess.proof),
    d.db.prepare("UPDATE file_invitation SET visitor_at=? WHERE id=? AND changes()=1").bind(now, id),
    auditStmt(
      d,
      row.org_id,
      { type: "link", id },
      "visitor.verified",
      row.target_id,
      { invite: id, version: row.version_id },
      { when: "changes()=1", args: [] },
    ),
  ]);
  if (accepted?.results.length) return cookie(access, fresh, end - now);
}

async function read(d: Drive, cfg: VisitorService, id: string, token: string, part: string | undefined, request: Request) {
  const session = await keyed(cfg, "session", id, token);
  const entry = await eligible(d, id, { session });
  if (!entry) return;
  const { row, key } = entry;
  const active = await d.db
    .prepare(
      `SELECT session_until FROM files_visitor WHERE invitation=?1 AND session=?6 AND session_until>?2
 AND version_id=?4 AND ${stillEligible}`,
    )
    .bind(id, d.now(), +!!d.requireScanner, row.version_id, key, session)
    .first<{ session_until: number }>();
  if (!active) return;
  if (!part) return visitorPreview(d, id, row, active.session_until);
  const range = request.headers.get("range");
  const result = await streamVersion(d, row, row, { download: part === "download", ...(range ? { range } : {}) });
  if (result.ok && part === "download")
    await auditStmt(d, row.org_id, { type: "link", id }, "visitor.download", row.target_id, { invite: id, version: row.version_id }).run();
  return result;
}

export async function visitorRequest(d: Drive, request: Request) {
  const cfg = d.visitor,
    url = new URL(request.url);
  const match = /^\/visit\/(inv_[A-Za-z0-9]{16,40})(?:\/(content|download))?$/.exec(url.pathname);
  const id = match?.[1],
    part = match?.[2];
  if (!id || !cfg || cfg.origin !== url.origin || !d.filePrincipal) return denied();
  const path = "/visit/" + id,
    token = readCookie(request, access);
  if (request.method === "POST") {
    const site = request.headers.get("sec-fetch-site");
    if (part || request.headers.get("origin") !== cfg.origin || (site && site !== "same-origin" && site !== "none")) return denied();
    const body = await parameters(request).catch(() => undefined);
    switch (body?.get("action")) {
      case "send": {
        const email = z.email().max(254).safeParse(body?.get("email")?.trim().toLowerCase()).data;
        const secret = randomText(36);
        if (email) {
          const work = issue(d, cfg, id, email, secret).catch(() => undefined);
          if (d.defer) d.defer(work);
          else await work;
        }
        return redirect(path + "?code=1", cookie(check, secret, challengeLife));
      }
      case "verify": {
        const challenge = readCookie(request, check),
          code = body?.get("code")?.trim();
        const next =
          challenge && code && /^\d{8}$/.test(code) ? await verify(d, cfg, id, challenge, code).catch(() => undefined) : undefined;
        return redirect(path + (next ? "" : "?code=retry"), next);
      }
      case "leave": {
        if (token)
          await d.db
            .prepare("UPDATE files_visitor SET session=NULL,session_until=NULL WHERE invitation=? AND session=?")
            .bind(id, await keyed(cfg, "session", id, token))
            .run()
            .catch(() => undefined);
        return redirect(path + "?ended=1", cookie(access, "", 0));
      }
      default:
        return denied();
    }
  }
  if (request.method !== "GET" && request.method !== "HEAD") return denied();
  if (token) {
    const response = await read(d, cfg, id, token, part, request).catch(() => undefined);
    if (response) return response;
  }
  if (part) return denied();
  return landing(path, url.searchParams.get("code"), url.searchParams.has("ended"));
}
