import { DRIVE_TOOLS } from "@admetos/contracts";
import { productAdapter, productRpc } from "@admetos/sdk/mcp-wire";
import { Hono, type Context } from "hono";
import { DRIVE_APP_SCOPE, DRIVE_INDEX_TEXT_BYTES, DRIVE_PART_BYTES, DriveSpace, isAgentToken, parseScopes, parseUrn, type AccessTokenClaims, type AgentTokenClaims } from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { addressBucket, memoryLimiter, type Limit, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, errorFields, setLogFields } from "@admetos/sdk/trace";
import { z } from "zod";
import {
  abortRequestUpload,
  abortUpload,
  completeRequestUpload,
  completeUpload,
  DriveError,
  fileRequest,
  getFile,
  purge,
  putPart,
  readContent,
  readLink,
  editLink,
  startEditUpload,
  listActivity,
  memoryFiles,
  memoryFileText,
  readThumbnail,
  readSigned,
  readZip,
  requestPutPart,
  requestUploadStatus,
  signedUrl,
  startRequestUpload,
  startUpload,
  trash,
  uploadStatus,
  type Drive,
  type Principal,
} from "./drive.js";
import { handleRpc } from "./mcp.js";
import { DEFAULT_REQUEST_LIMITS, takeRequest, type RequestLimits } from "./request-limits.js";
import { THUMBNAIL_TYPE } from "./preview.js";
import { servesInline } from "./sniff.js";
import { activityTarget } from "./service.js";

const mcpAdapter = productAdapter("drive", DRIVE_TOOLS);


const log = createLogger("drive");

/**
 * Drive's HTTP surface: the MCP endpoint the gateway calls, the upload and
 * content routes people, agents and installed apps use with their tokens,
 * the parts an upload credential sends, and the signed and link URLs anyone
 * holding them reads. The Admetos app reaches Drive over its service binding
 * (index.ts `DriveStore`), not here.
 */
export interface Deps {
  drive: Drive;
  verifyAgent(token: string, mcpRequest?: Request): Promise<AgentTokenClaims>;
  /** A person's or an installed app's token for Drive's audience. Throws if invalid. */
  verifyAccess(token: string, mcpRequest?: Request): Promise<AccessTokenClaims>;
  limiter?: RateLimiter;
  limits?: DriveLimits;
  requestLimits?: RequestLimits;
}

/** Per minute. */
export interface DriveLimits {
  principal: number;
  org: number;
  /** Parts, signed URLs and links, per address: each is bytes through the Worker. */
  transfer: number;
  unauthenticated: number;
}
export const DEFAULT_DRIVE_LIMITS: DriveLimits = { principal: 600, org: 3000, transfer: 1200, unauthenticated: 60 };
const WINDOW = 60;
const MAX_JSON = 64 * 1024;
/** An MCP message may carry 1 MiB of base64 content. */
const MAX_MCP = 1_500_000;

const STATUS: Record<DriveError["code"], 400 | 402 | 403 | 404 | 409 | 413 | 429 | 451 | 503> = {
  not_found: 404,
  invalid: 400,
  forbidden: 403,
  quota_exceeded: 413,
  payment_required: 402,
  too_large: 413,
  conflict: 409,
  upload_closed: 409,
  blocked: 451,
  unavailable: 503,
  idempotency_conflict: 409,
  rate_limited: 429,
  copy_widens: 403,
  link_exhausted: 409,
};

/** The consent a reader names to read across workspaces (ADR 0002): the id of the share that grants it. */
export const CONSENT_HEADER = "admetos-consent";

const EditStartBody = z.object({ bytes: z.number().int().min(0), mediaType: z.string().max(100).optional() }).strict();
const RequestStartBody = z.object({ name: z.string().min(1).max(255), bytes: z.number().int().min(0), mediaType: z.string().max(100).optional() }).strict();

const StartBody = z
  .object({
    space: DriveSpace.optional(),
    folder: z.string().max(256).optional(),
    name: z.string().min(1).max(255),
    bytes: z.number().int().min(0),
    mediaType: z.string().max(100).optional(),
    replace: z.string().max(256).optional(),
  })
  .strict();

/** A URN or a bare id, to the id. */
function idFrom(v: string | undefined): string | undefined {
  if (!v) return undefined;
  return v.startsWith("urn:") ? parseUrn(v)?.id : v;
}

/** `bytes=a-b`, `bytes=a-`, `bytes=-n` for a file of `size`; null when absent or unsatisfiable (the whole file is sent). */
export function parseRange(header: string | undefined, size: number): { offset: number; length: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (!m || (!m[1] && !m[2]) || size === 0) return null;
  let start: number;
  let end: number;
  if (!m[1]) {
    start = Math.max(0, size - Number(m[2]));
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return null;
  return { offset: start, length: end - start + 1 };
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, PUT, POST, DELETE, OPTIONS", "access-control-allow-headers": "authorization, content-type, range", "access-control-max-age": "600" };

export function createApp(deps: Deps) {
  const app = new Hono();
  const d = deps.drive;
  app.use("*", async (c, next) => {
    await next();
    c.res = withSecurityHeaders(c.res);
  });
  const limiter = deps.limiter ?? memoryLimiter({ now: d.now });
  const limits = deps.limits ?? DEFAULT_DRIVE_LIMITS;

  function tooMany(c: Context, retryAfter: number) {
    c.header("retry-after", String(retryAfter));
    return c.json({ error: "rate_limited", message: `retry after ${retryAfter} seconds`, retryAfter }, 429);
  }
  async function byAddress(c: Context, cls: "transfer" | "unauthenticated"): Promise<Response | undefined> {
    const bucket = addressBucket(c.req.header("cf-connecting-ip") ?? "unknown");
    try {
      const r = await limiter.take(`ip:${bucket}`, [{ key: `drive:${cls}:ip:${bucket}`, max: limits[cls], windowSeconds: WINDOW }]);
      return r.ok ? undefined : tooMany(c, r.retryAfterSeconds);
    } catch (err) {
      // Throughput guards: open, like the card vault's per-principal caps.
      log.warn("rate limiter unavailable; allowed", { class: cls, failed: "open", ...errorFields(err) });
      return undefined;
    }
  }
  async function byPrincipal(c: Context, p: Principal): Promise<Response | undefined> {
    const id = p.kind === "agent" ? `agent:${p.agentId}` : p.kind === "person" ? `person:${p.userId}` : `app:${p.appId}`;
    const list: Limit[] = [
      { key: `drive:${p.orgId}:${id}`, max: limits.principal, windowSeconds: WINDOW },
      { key: `drive:${p.orgId}`, max: limits.org, windowSeconds: WINDOW },
    ];
    try {
      const r = await limiter.take(`org:${p.orgId}`, list);
      return r.ok ? undefined : tooMany(c, r.retryAfterSeconds);
    } catch (err) {
      log.warn("rate limiter unavailable; allowed", { failed: "open", orgId: p.orgId, ...errorFields(err) });
      return undefined;
    }
  }

  async function principalOf(c: Context): Promise<Principal | null> {
    const token = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1];
    if (!token) return null;
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(atob((token.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/"))) as Record<string, unknown>;
    } catch {
      return null;
    }
    // Read unverified only to pick the verifier; each verifier checks everything again.
    try {
      if (isAgentToken(payload)) {
        const a = await deps.verifyAgent(token, c.req.path === "/mcp" ? c.req.raw : undefined);
        return { kind: "agent", orgId: a.org.id, agentId: a.agent.id, scopes: parseScopes(a.scope) };
      }
      const t = await deps.verifyAccess(token, c.req.path === "/mcp" ? c.req.raw : undefined);
      const scopes = parseScopes(t.scope);
      const personal = t.org.slug.startsWith("p-");
      if (t.org.role === "app") {
        const appId = t.app ?? t.client_id;
        if (!scopes.includes(DRIVE_APP_SCOPE) || !/^[a-z][a-z0-9-]{1,39}$/.test(appId)) return null;
        return { kind: "app", orgId: t.org.id, appId, personal };
      }
      if (t.org.role !== "owner" && t.org.role !== "admin" && t.org.role !== "member") return null;
      return { kind: "person", orgId: t.org.id, userId: t.sub, role: t.org.role, personal, scopes, consent: c.req.header(CONSENT_HEADER) };
    } catch {
      return null;
    }
  }

  /** The verified caller, or the answer to send instead. */
  async function caller(c: Context): Promise<Principal | Response> {
    const p = await principalOf(c);
    if (!p) {
      const limited = await byAddress(c, "unauthenticated");
      if (limited) return limited;
      c.header("www-authenticate", 'Bearer error="invalid_token"');
      return c.json({ error: "invalid_token" }, 401);
    }
    const limited = await byPrincipal(c, p);
    if (limited) return limited;
    setLogFields({ orgId: p.orgId, principal: p.kind });
    return p;
  }

  async function json(c: Context, max = MAX_JSON): Promise<unknown> {
    if (Number(c.req.header("content-length") ?? "0") > max) throw new DriveError("too_large", "Body too large");
    const text = await c.req.text();
    if (text.length > max) throw new DriveError("too_large", "Body too large");
    try {
      return JSON.parse(text);
    } catch {
      throw new DriveError("invalid", "Send JSON");
    }
  }

  function failed(c: Context, err: unknown) {
    if (!(err instanceof DriveError)) throw err;
    c.header("cache-control", "no-store");
    return c.json({ error: err.code, message: err.message }, STATUS[err.code]);
  }

  /** Bytes out: the stored type only for types a browser shows safely; everything else downloads, sandboxed. */
  function serve(c: Context, r: { file: { name: string }; object: { body: ReadableStream<Uint8Array>; size: number }; mediaType: string; bytes: number }, range: { offset: number; length: number } | null, opts: { download?: boolean; cache: string }) {
    const inline = !opts.download && servesInline(r.mediaType);
    const headers: Record<string, string> = {
      "content-type": inline ? r.mediaType : "application/octet-stream",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(r.file.name)}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "accept-ranges": "bytes",
      "cache-control": opts.cache,
      ...CORS,
    };
    if (range) {
      headers["content-range"] = `bytes ${range.offset}-${range.offset + range.length - 1}/${r.bytes}`;
      headers["content-length"] = String(range.length);
      return new Response(r.object.body, { status: 206, headers });
    }
    headers["content-length"] = String(r.bytes);
    return new Response(r.object.body, { status: 200, headers });
  }

  app.get("/healthz", (c) => c.text("ok"));

  // ---- MCP -----------------------------------------------------------------

  app.post("/mcp", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    if (p.kind === "app") return c.json({ error: "invalid_token", message: "Apps use the HTTP API" }, 403);
    let msg: unknown;
    try {
      msg = await json(c, MAX_MCP);
    } catch (err) {
      if (err instanceof DriveError && err.code === "too_large") return c.json({ error: "too_large" }, 413);
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
    }
    if (Array.isArray(msg)) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Batches are not supported" } }, 400);
    return productRpc(c.req.raw, msg, mcpAdapter, d.db,
      () => handleRpc(d, p, msg), list => handleRpc(d, p, list));
  });
  app.get("/mcp", (c) => c.body(null, 405, { allow: "POST" }));

  // ---- uploads -----------------------------------------------------------------

  app.post("/v1/uploads", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      const body = StartBody.safeParse(await json(c));
      if (!body.success) throw new DriveError("invalid", "Send { name, bytes, folder?, space?, mediaType?, replace? }");
      const b = body.data;
      const ticket = await startUpload(d, p, { ...(b.space ? { space: b.space } : {}), folderId: idFrom(b.folder) ?? null, name: b.name, bytes: b.bytes, mediaType: b.mediaType, replaceFileId: idFrom(b.replace) });
      c.header("cache-control", "no-store");
      return c.json(ticket, 201);
    } catch (err) {
      return failed(c, err);
    }
  });

  const uploadToken = (c: Context) => /^Bearer (dut_[A-Za-z0-9]{32,64})$/.exec(c.req.header("authorization") ?? "")?.[1];

  app.options("/v1/uploads/*", (c) => c.body(null, 204, CORS));

  app.put("/v1/uploads/:id/parts/:n", async (c) => {
    for (const [k, v] of Object.entries(CORS)) c.header(k, v);
    const limited = await byAddress(c, "transfer");
    if (limited) return limited;
    const token = uploadToken(c);
    if (!token) return c.json({ error: "not_found", message: "No such upload" }, 404);
    if (Number(c.req.header("content-length") ?? "0") > DRIVE_PART_BYTES) return c.json({ error: "too_large", message: "A part is at most 8 MiB" }, 413);
    try {
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.length > DRIVE_PART_BYTES) throw new DriveError("too_large", "A part is at most 8 MiB");
      return c.json(await putPart(d, c.req.param("id"), token, Number(c.req.param("n")), bytes));
    } catch (err) {
      return failed(c, err);
    }
  });

  app.get("/v1/uploads/:id", async (c) => {
    for (const [k, v] of Object.entries(CORS)) c.header(k, v);
    const token = uploadToken(c);
    if (!token) return c.json({ error: "not_found", message: "No such upload" }, 404);
    try {
      c.header("cache-control", "no-store");
      return c.json(await uploadStatus(d, c.req.param("id"), token));
    } catch (err) {
      return failed(c, err);
    }
  });

  app.post("/v1/uploads/:id/complete", async (c) => {
    for (const [k, v] of Object.entries(CORS)) c.header(k, v);
    const token = uploadToken(c);
    if (!token) return c.json({ error: "not_found", message: "No such upload" }, 404);
    try {
      return c.json(await completeUpload(d, c.req.param("id"), token));
    } catch (err) {
      return failed(c, err);
    }
  });

  app.delete("/v1/uploads/:id", async (c) => {
    for (const [k, v] of Object.entries(CORS)) c.header(k, v);
    const token = uploadToken(c);
    if (!token) return c.json({ error: "not_found", message: "No such upload" }, 404);
    try {
      await abortUpload(d, c.req.param("id"), token);
      return c.body(null, 204);
    } catch (err) {
      return failed(c, err);
    }
  });

  // ---- files -------------------------------------------------------------------

  app.get("/v1/files/:id", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      const f = await getFile(d, p, idFrom(c.req.param("id")) ?? "");
      c.header("cache-control", "no-store");
      return c.json({ file: f.file, versions: f.versions, shares: f.shares });
    } catch (err) {
      return failed(c, err);
    }
  });

  // What happened to a file or a folder (`?target=`), or across the workspace for an owner or admin (decision 23).
  app.get("/v1/activity", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      c.header("cache-control", "no-store");
      return c.json(await listActivity(d, p, { target: activityTarget(c.req.query("target")), cursor: c.req.query("cursor") }));
    } catch (err) {
      return failed(c, err);
    }
  });

  // Stored's view of remembered folders (decision 26): ids and versions, then each file's text. Stored alone.
  app.get("/v1/memory/files", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      c.header("cache-control", "no-store");
      return c.json(await memoryFiles(d, p, c.req.query("cursor")));
    } catch (err) {
      return failed(c, err);
    }
  });
  app.get("/v1/memory/files/:id/text", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      c.header("cache-control", "no-store");
      return c.json(await memoryFileText(d, p, idFrom(c.req.param("id")) ?? "", DRIVE_INDEX_TEXT_BYTES));
    } catch (err) {
      return failed(c, err);
    }
  });

  app.get("/v1/files/:id/content", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      const id = idFrom(c.req.param("id")) ?? "";
      const meta = await getFile(d, p, id);
      const range = parseRange(c.req.header("range"), meta.file.bytes);
      const r = await readContent(d, p, id, range ? { range } : {});
      return serve(c, r, range, { download: c.req.query("download") === "1", cache: "private, no-store" });
    } catch (err) {
      return failed(c, err);
    }
  });

  /** The current version's thumbnail (WebP), under the same check as its bytes. */
  app.get("/v1/files/:id/thumbnail", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      const t = await readThumbnail(d, p, idFrom(c.req.param("id")) ?? "");
      return new Response(t.object.body, {
        headers: { "content-type": THUMBNAIL_TYPE, "content-length": String(t.object.size), "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cache-control": "private, no-store", ...CORS },
      });
    } catch (err) {
      return failed(c, err);
    }
  });

  app.post("/v1/files/:id/url", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      const body = (await json(c).catch(() => ({}))) as { download?: unknown };
      c.header("cache-control", "no-store");
      return c.json(await signedUrl(d, p, idFrom(c.req.param("id")) ?? "", { download: body?.download === true }));
    } catch (err) {
      return failed(c, err);
    }
  });

  /** Trash; `?forever=1` deletes a trashed file for good (people, and an app in its own space). */
  app.delete("/v1/files/:id", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      const id = idFrom(c.req.param("id")) ?? "";
      await trash(d, p, id);
      if (c.req.query("forever") === "1") await purge(d, p, id);
      return c.body(null, 204);
    } catch (err) {
      return failed(c, err);
    }
  });

  // ---- signed URLs and links -----------------------------------------------------

  app.get("/c/:file/:version", async (c) => {
    const limited = await byAddress(c, "transfer");
    if (limited) return limited;
    try {
      const exp = Number(c.req.query("exp"));
      const first = await readSigned(d, c.req.param("file"), c.req.param("version"), exp, c.req.query("d") ?? "i", c.req.query("sig") ?? "");
      const range = parseRange(c.req.header("range"), first.bytes);
      const r = range ? await readSigned(d, c.req.param("file"), c.req.param("version"), exp, c.req.query("d") ?? "i", c.req.query("sig") ?? "", range) : first;
      if (range) await first.object.body.cancel();
      // A version's bytes never change, so the browser may keep them for as long as the URL lives.
      return serve(c, r, range, { download: r.download, cache: `private, max-age=${Math.max(0, exp - Math.floor(d.now() / 1000))}` });
    } catch (err) {
      return failed(c, err);
    }
  });

  // A folder as one zip (ADR 0053 decision 21), under the same five-minute signature as a file's URL.
  app.get("/z/:ticket", async (c) => {
    const limited = await byAddress(c, "transfer");
    if (limited) return limited;
    try {
      const z = await readZip(d, c.req.param("ticket"), Number(c.req.query("exp")), c.req.query("sig") ?? "");
      return new Response(z.body, {
        headers: {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${z.name}.zip`)}`,
          "x-content-type-options": "nosniff",
          "cache-control": "private, no-store",
        },
      });
    } catch (err) {
      return failed(c, err);
    }
  });

  // ---- file requests (ADR 0053 decision 18) ------------------------------------------
  // Whoever holds a request's token may read the folder's name and the note, and upload new files into it
  // through the same parts as any upload. Each call is counted against the token and the address first, and
  // asks the request afresh; a bad, expired or revoked token, or an ended request, is the same 404.

  /** The limit's answer to send instead, or undefined when there is room. */
  async function holder(c: Context): Promise<Response | undefined> {
    for (const [k, v] of Object.entries(CORS)) c.header(k, v);
    c.header("cache-control", "no-store");
    c.header("referrer-policy", "no-referrer");
    const wait = await takeRequest(limiter, deps.requestLimits ?? DEFAULT_REQUEST_LIMITS, c.req.param("token") ?? "", c.req.header("cf-connecting-ip") ?? "unknown");
    return wait === null ? undefined : tooMany(c, wait);
  }

  app.options("/r/*", (c) => c.body(null, 204, CORS));

  app.get("/r/:token", async (c) => {
    const limited = await holder(c);
    if (limited) return limited;
    try {
      const token = c.req.param("token");
      // An edit link (decision 24) shares the file request's upload routes; its token says which it is.
      return c.json(token.startsWith("dle_") ? await editLink(d, token) : await fileRequest(d, token));
    } catch (err) {
      return failed(c, err);
    }
  });

  app.post("/r/:token/uploads", async (c) => {
    const limited = await holder(c);
    if (limited) return limited;
    try {
      const token = c.req.param("token");
      if (token.startsWith("dle_")) {
        const edit = EditStartBody.safeParse(await json(c));
        if (!edit.success) throw new DriveError("invalid", "Send { bytes, mediaType? }");
        return c.json(await startEditUpload(d, token, edit.data), 201);
      }
      const body = RequestStartBody.safeParse(await json(c));
      if (!body.success) throw new DriveError("invalid", "Send { name, bytes, mediaType? }");
      return c.json(await startRequestUpload(d, token, body.data), 201);
    } catch (err) {
      return failed(c, err);
    }
  });

  app.put("/r/:token/uploads/:id/parts/:n", async (c) => {
    const limited = await holder(c);
    if (limited) return limited;
    const token = uploadToken(c);
    if (!token) return c.json({ error: "not_found", message: "No such upload" }, 404);
    if (Number(c.req.header("content-length") ?? "0") > DRIVE_PART_BYTES) return c.json({ error: "too_large", message: "A part is at most 8 MiB" }, 413);
    try {
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      if (bytes.length > DRIVE_PART_BYTES) throw new DriveError("too_large", "A part is at most 8 MiB");
      return c.json(await requestPutPart(d, c.req.param("token"), c.req.param("id"), token, Number(c.req.param("n")), bytes));
    } catch (err) {
      return failed(c, err);
    }
  });

  app.get("/r/:token/uploads/:id", async (c) => {
    const limited = await holder(c);
    if (limited) return limited;
    const token = uploadToken(c);
    if (!token) return c.json({ error: "not_found", message: "No such upload" }, 404);
    try {
      return c.json(await requestUploadStatus(d, c.req.param("token"), c.req.param("id"), token));
    } catch (err) {
      return failed(c, err);
    }
  });

  app.post("/r/:token/uploads/:id/complete", async (c) => {
    const limited = await holder(c);
    if (limited) return limited;
    const token = uploadToken(c);
    if (!token) return c.json({ error: "not_found", message: "No such upload" }, 404);
    try {
      return c.json(await completeRequestUpload(d, c.req.param("token"), c.req.param("id"), token));
    } catch (err) {
      return failed(c, err);
    }
  });

  app.delete("/r/:token/uploads/:id", async (c) => {
    const limited = await holder(c);
    if (limited) return limited;
    const token = uploadToken(c);
    if (!token) return c.json({ error: "not_found", message: "No such upload" }, 404);
    try {
      await abortRequestUpload(d, c.req.param("token"), c.req.param("id"), token);
      return c.body(null, 204);
    } catch (err) {
      return failed(c, err);
    }
  });

  app.get("/l/:token", async (c) => {
    const limited = await byAddress(c, "transfer");
    if (limited) return limited;
    try {
      const r = await readLink(d, c.req.param("token"));
      return serve(c, r, null, { cache: "private, no-store" });
    } catch (err) {
      return failed(c, err);
    }
  });

  app.onError((err, c) => {
    log.error("request failed", errorFields(err));
    return c.json({ error: "internal" }, 500);
  });

  return app;
}
