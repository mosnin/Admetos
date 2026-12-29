import {
  DesktopAction,
  DesktopId,
  type DesktopSetup,
  type DesktopStatus,
  type DesktopRequest,
  type DriveCaller,
  type DriveService,
} from "@admetos/contracts";
import { open, randomToken, seal, sealKey, sha256url } from "./seal";
import { driveCallerOf } from "./shapes";
import type { SessionRecord } from "./vault";

type Environment = { DRIVE?: DriveService | undefined; APP_ORIGIN: string; SESSION_KEY: string; FILES_DESKTOP?: string | undefined };
type Ticket = { sid: string; org: string; user: string };
type Current = (sid: string) => Promise<DriveCaller | null>;
type Capped = (r: Request, limit: number) => Promise<string | undefined>;
const user = "admetos";
const domain = (id: string) => "files.desktop.v1." + id;
const address = (id: string) => "/api/files-desktop/" + id + "/";
const passwordDigest = (id: string, value: string) => sha256url(JSON.stringify([domain(id), value]));
const sessionScope = (c: DriveCaller, sid: string) => sha256url(JSON.stringify(["files.session.v1", c.orgId, c.userId, sid]));
const safe = {
  "cache-control": "private, no-store",
  "content-security-policy": "default-src 'none'; sandbox",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive",
};
const available = (url: URL, env: Environment) =>
  url.origin === env.APP_ORIGIN &&
  env.FILES_DESKTOP !== "off" &&
  (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"));
const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: safe });
const code = (reason: string) =>
  (({ not_found: 404, forbidden: 403, blocked: 404, invalid: 400, too_large: 507, conflict: 409, rate_limited: 429 }) as Record<string, number>)[
    reason
  ] ?? 503;

/** The only route returning a new desktop password. It is a separate,
 * expiring value. Neither Web nor Files persists it. */
export async function desktopManage(request: Request, url: URL, env: Environment, session: SessionRecord, refresh: Current, read: Capped) {
  const drive = env.DRIVE;
  if (!available(url, env) || !drive?.desktopManage) {
    if (request.method === "GET")
      return answer({ available: false, enabled: false, allowed: false, manager: false, revision: 0, connections: [] });
    return answer({ error: "unavailable" }, 503);
  }
  const known = driveCallerOf(session);
  if (!known || !session.sid) return answer({ error: "forbidden" }, 403);
  let body: unknown = { op: "status" };
  if (request.method === "POST") {
    if (request.headers.get("origin") !== env.APP_ORIGIN) return answer({ error: "forbidden" }, 403);
    const text = await read(request, 4096);
    if (!text) return answer({ error: "invalid" }, 400);
    try {
      body = JSON.parse(text);
    } catch {
      return answer({ error: "invalid" }, 400);
    }
  } else if (request.method !== "GET") return answer({ error: "invalid" }, 405);
  const parsed = DesktopAction.safeParse(body);
  if (!parsed.success) return answer({ error: "invalid" }, 400);
  const action = parsed.data;
  const c = await refresh(session.sid);
  if (!c || known.orgId !== c.orgId || known.userId !== c.userId) return answer({ error: "forbidden" }, 403);
  c.filesSession = await sessionScope(c, session.sid);
  let setup: DesktopSetup | undefined,
    password = "";
  if (action.op === "connect") {
    const id = "mnt_" + randomToken(18);
    password = randomToken();
    const ticket = await seal(
      await sealKey(env.SESSION_KEY),
      domain(id),
      { sid: session.sid, user: c.userId, org: c.orgId },
      action.hours * 3600,
    );
    setup = { id, digest: await passwordDigest(id, password), ticket };
  }
  const result = await drive.desktopManage(c, action, setup);
  if (!result.ok) return answer({ error: result.code }, code(result.code));
  const value: DesktopStatus = result.value;
  if (setup) {
    const row = value.connections.find((entry) => entry.id === setup.id);
    if (!row) return answer({ error: "conflict" }, 409);
    value.setup = { id: row.id, url: env.APP_ORIGIN + address(row.id), username: user, password, expires: row.expires };
  }
  return answer(value);
}

function credential(input: string | null) {
  if (!input || input.length > 256 || !/^Basic [a-zA-Z0-9+/]+={0,2}$/i.test(input)) return null;
  try {
    const pair = atob(input.slice(6));
    return /^(?:[^:\\\r\n]{1,48}\\)?admetos:([a-z0-9_-]{43})$/i.exec(pair)?.[1] ?? null;
  } catch {
    return null;
  }
}
const protocol = { ...safe, allow: "OPTIONS, PROPFIND, HEAD, GET", dav: "1", "ms-author-via": "DAV" };
const empty = (status: number, extra: Record<string, string> = {}) => new Response(null, { status, headers: { ...protocol, ...extra } });

/** Native WebDAV. Requests cannot fall through to the cookie-authenticated
 * API or the static SPA. Never log a path, an Authorization field or XML. */
export async function desktopRequest(request: Request, url: URL, env: Environment, refresh: Current, read: Capped) {
  const drive = env.DRIVE;
  if (!available(url, env) || !drive?.desktopRead || !drive.desktopLookup || url.search || url.pathname.length > 8192) return empty(404);
  const [id, ...parts] = url.pathname.slice("/api/files-desktop/".length).split("/");
  if (!id || !DesktopId.safeParse(id).success) return empty(404);
  if (request.headers.has("sec-fetch-mode") || request.headers.has("origin") || request.headers.has("cookie")) return empty(403);
  const method = request.method;
  if (method === "OPTIONS") return empty(200);
  if (method !== "GET" && method !== "HEAD" && method !== "PROPFIND") return empty(405);
  const prompt = () => empty(401, { "www-authenticate": `Basic realm="Admetos Files ${id.slice(-8)}", charset="UTF-8"` });
  const secret = credential(request.headers.get("authorization"));
  if (!secret) return prompt();
  const proof = { id, digest: await passwordDigest(id, secret) };
  const source = await sha256url("files.desktop.limit.v1." + (request.headers.get("cf-connecting-ip") ?? "local"));
  const lookup = await drive.desktopLookup(proof, source);
  if (!lookup.ok)
    return lookup.code === "rate_limited" ? empty(429, { "retry-after": "60" }) : lookup.code === "unavailable" ? empty(503) : prompt();
  const ticket = await open<Ticket>(await sealKey(env.SESSION_KEY), domain(id), lookup.value);
  if (!ticket?.sid) return prompt();
  const caller = await refresh(ticket.sid);
  if (!caller || caller.orgId !== ticket.org || caller.userId !== ticket.user) return prompt();
  caller.filesSession = await sessionScope(caller, ticket.sid);

  if (parts.at(-1) === "") parts.pop();
  let segments: string[];
  try {
    segments = parts.map(decodeURIComponent);
  } catch {
    return empty(400);
  }
  if (segments.some((part) => !part || part === "." || part === ".." || /[/\\\u0000]/.test(part))) return empty(404);
  const h = request.headers;
  const input: DesktopRequest = { ...proof, segments, method, depth: 0 };
  if (method === "PROPFIND") {
    const depth = h.get("depth")?.trim() ?? "infinity";
    if (!["0", "1"].includes(depth))
      return new Response('<d:error xmlns:d="DAV:"><d:propfind-finite-depth/></d:error>', {
        status: 403,
        headers: { ...protocol, "content-type": "application/xml" },
      });
    input.depth = depth === "1" ? 1 : 0;
    const body = await read(request, 8192);
    if (body === undefined) return empty(413);
    input.body = body;
  } else {
    for (const [key, name] of [
      ["match", "if-match"],
      ["noneMatch", "if-none-match"],
      ["range", "range"],
      ["ifRange", "if-range"],
      ["modifiedSince", "if-modified-since"],
    ] as const) {
      const value = h.get(name);
      if (value) {
        if (value.length > 1024) return empty(400);
        input[key] = value;
      }
    }
  }
  const answer = await drive.desktopRead(caller, input);
  if (!answer.ok) return empty(code(answer.code));
  const response = answer.value;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(protocol)) headers.set(key, value);
  return new Response(method === "HEAD" ? null : response.body, { status: response.status, headers });
}
