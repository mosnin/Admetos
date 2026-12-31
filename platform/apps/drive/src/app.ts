import { visitorRequest } from "./visitor.js";
import { Hono, type Context } from "hono";
import { routePath } from "hono/route";
import { fileDiagnostic } from "./diagnostics.js";
import { DRIVE_APP_SCOPE, DRIVE_INDEX_TEXT_BYTES, DRIVE_PART_BYTES, DriveFileId, DriveFolderId, DriveVersionId, DriveName, DriveSpace, TeamId, isAgentToken, parseScopes, parseUrn, type AccessTokenClaims, type AgentTokenClaims } from "@admetos/contracts";
import { withSecurityHeaders } from "@admetos/sdk/headers";
import { addressBucket, memoryLimiter, type Limit, type RateLimiter } from "@admetos/sdk/ratelimit";
import { createLogger, setLogFields } from "@admetos/sdk/trace";
import { z } from "zod";
import { DriveError, type Drive } from "./core/context.js";
import { canRead, type Principal } from "./core/identity.js";
import { listActivity } from "./items/activity.js";
import { readContent, readSigned, signedUrl, streamContent } from "./items/content.js";
import { createFolder } from "./items/folders.js";
import { listFolder, search } from "./items/list.js";
import { getFile } from "./items/metadata.js";
import { purge, trash } from "./items/trash.js";
import { readZip } from "./items/zip.js";
import { memoryFiles, memoryFileText } from "./jobs/memory.js";
import { editLink, startEditUpload } from "./sharing/edits.js";
import { abortRequestUpload, completeRequestUpload, fileRequest, readLink, requestPutPart, requestUploadStatus, startRequestUpload } from "./sharing/requests.js";
import { readThumbnail } from "./storage/previews.js";
import { usage } from "./storage/usage.js";
import { startUpload } from "./uploads/begin.js";
import { completeUpload } from "./uploads/complete.js";
import { abortUpload, putPart, uploadStatus } from "./uploads/parts.js";
import { library } from "./library.js";
import { handleRpc } from "./mcp.js";
import { DEFAULT_REQUEST_LIMITS, takeRequest, type RequestLimits } from "./request-limits.js";
import { THUMBNAIL_TYPE } from "./preview.js";
import { findSelectionProperties,selectionProperties,setSelectionProperties } from "./properties.js";
import { receivedAppCopy } from "./app-receipts.js";
import { openFileAction, selectedContent, selectedFile, selectedUpload, selectionChanges } from "./connections.js";
import { contentResponse, parseRange } from "./content.js";
import { currentActor } from "./current.js";
import { activityTarget } from "./service.js";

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
  verifyAgent(token: string): Promise<AgentTokenClaims>;
  /** A person's or an installed app's token for Drive's audience. Throws if invalid. */
  verifyAccess(token: string): Promise<AccessTokenClaims>;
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
  preserved:409,
  upload_closed: 409,
  blocked: 451,
  inspection_held: 503,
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
    baseVersionId: DriveVersionId.optional(),
  })
  .strict();

/** A URN or a bare id, to the id. */
function idFrom(v: string | undefined): string | undefined {
  if (!v) return undefined;
  return v.startsWith("urn:") ? parseUrn(v)?.id : v;
}

function checkedId(value: string, kind: "folder" | "file"): string {
  const parsed = value.startsWith("urn:") ? parseUrn(value) : null;
  const id = parsed?.id ?? value;
  if ((parsed && (parsed.app !== "drive" || parsed.kind !== kind)) ||
    !(kind === "folder" ? DriveFolderId : DriveFileId).safeParse(id).success)
    throw new DriveError("invalid", "Invalid " + kind + " id");
  return id;
}

function listingSpace(p: Principal, space?: string): DriveSpace | undefined {
  if (!space || space === "workspace") return undefined;
  if (p.kind === "person" && space === "private") return { kind: "private", userId: p.userId };
  if (p.kind !== "app" && space.startsWith("team:")) {
    const team = TeamId.safeParse(space.slice(5));
    if (team.success) return { kind: "team", teamId: team.data };
  }
  throw new DriveError("invalid", "Unknown space");
}

export { parseRange } from "./content.js";

const CORS = { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, PUT, POST, DELETE, OPTIONS", "access-control-allow-headers": "authorization, content-type, range", "access-control-max-age": "600" };

export function createApp(deps: Deps) {
  const app = new Hono();
  const d = deps.drive;
  app.use("*", async (c, next) => {
    // Use only the static registered path, even on requests that fail.
    // Links, download tickets, uploads and grants have private segments.
    const pattern = routePath(c, -1);
    setLogFields({ path: pattern === "/*" ? "/:unknown" : pattern });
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
      log.warn("rate limiter unavailable; allowed", { class: cls, failed: "open", ...fileDiagnostic(err) });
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
      log.warn("rate limiter unavailable; allowed", { failed: "open", orgId: p.orgId, ...fileDiagnostic(err) });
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
        const a = await deps.verifyAgent(token);
        return currentActor(d,{ kind: "agent", orgId: a.org.id, agentId: a.agent.id, scopes: parseScopes(a.scope) });
      }
      const t = await deps.verifyAccess(token);
      const scopes = parseScopes(t.scope);
      const personal = t.org.slug.startsWith("p-");
      if (t.org.role === "app") {
        const appId = t.app ?? t.client_id;
        if (t.sub !== t.client_id || t.act || !scopes.includes(DRIVE_APP_SCOPE) || !/^[a-z][a-z0-9-]{1,39}$/.test(appId)) return null;
        return currentActor(d,{ kind: "app", orgId: t.org.id, appId, personal },{client:t.client_id});
      }
      if (t.org.role !== "owner" && t.org.role !== "admin" && t.org.role !== "member") return null;
      return currentActor(d,{ kind: "person", orgId: t.org.id, userId: t.sub, role: t.org.role, personal, scopes, consent: c.req.header(CONSENT_HEADER) }, t.sid?{session:t.sid}:{});
    } catch {
      return null;
    }
  }

  /** The verified caller, or the answer to send instead. */
  async function caller(c: Context): Promise<Principal | Response> {
    let p:Principal|null;
    try { p = await principalOf(c); }
    catch (error) { return failed(c,error); }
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
    return contentResponse(r, range, { ...opts, cors: CORS });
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
    const reply = await handleRpc(d, p, msg);
    if (!reply) return c.body(null, 202);
    c.header("cache-control", "no-store");
    return c.json(reply);
  });
  app.get("/mcp", (c) => c.body(null, 405, { allow: "POST" }));

  // Product selections do not grant rights on /v1/files, listing,
  // history or sharing. An app token, the grant and the installation
  // generation all have to match at the time of each request.
  app.post("/v1/received-files",async c=>{
    const p=await caller(c);if(p instanceof Response)return p;
    try{c.header("cache-control","no-store");return c.json(await receivedAppCopy(d,p,await json(c,1024)))}
    catch(err){return failed(c,err)}
  });
  app.get("/v1/selections",async c=>{
    const p=await caller(c);if(p instanceof Response)return p;
    try{c.header("cache-control","no-store");return c.json(await selectionChanges(d,p,c.req.query("cursor")??"0"))}
    catch(err){return failed(c,err)}
  });
  app.get("/v1/selections/:grant",async c=>{
    const p=await caller(c);if(p instanceof Response)return p;
    try{c.header("cache-control","no-store");return c.json(await selectedFile(d,p,c.req.param("grant")))}
    catch(err){return failed(c,err)}
  });
  app.post("/v1/selections/:grant/open", async c => {
    c.header("cache-control", "no-store");
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      return c.json(await openFileAction(d, p, c.req.param("grant"), await json(c, 2048)));
    } catch (err) {
      return failed(c, err);
    }
  });
  app.get("/v1/selections/:grant/properties",async c=>{
    const p=await caller(c);if(p instanceof Response)return p;
    try{c.header("cache-control","no-store");return c.json(await selectionProperties(d,p,c.req.param("grant")))}
    catch(err){return failed(c,err)}
  });
  app.post("/v1/selections/:grant/properties",async c=>{
    const p=await caller(c);if(p instanceof Response)return p;
    try{c.header("cache-control","no-store");return c.json(await setSelectionProperties(d,p,c.req.param("grant"),await json(c,6144)))}
    catch(err){return failed(c,err)}
  });
  app.post("/v1/selections/properties/search",async c=>{
    const p=await caller(c);if(p instanceof Response)return p;
    try{c.header("cache-control","no-store");return c.json(await findSelectionProperties(d,p,await json(c,4096)))}
    catch(err){return failed(c,err)}
  });
  app.get("/v1/selections/:grant/content",async c=>{
    const p=await caller(c);if(p instanceof Response)return p;
    try{return await selectedContent(d,p,c.req.param("grant"),{range:c.req.header("range"),versionId:c.req.query("version")})}
    catch(err){return failed(c,err)}
  });
  app.post("/v1/selections/:grant/uploads",async c=>{
    const p=await caller(c);if(p instanceof Response)return p;
    try{
      const input=z.strictObject({version:DriveVersionId,bytes:z.number().int().nonnegative(),mediaType:z.string().max(100).optional()}).safeParse(await json(c));
      if(!input.success)throw new DriveError("invalid","A selection save needs a version and byte count");
      c.header("cache-control","no-store");
      return c.json(await selectedUpload(d,p,c.req.param("grant"),input.data),201)
    }catch(err){return failed(c,err)}
  });

  // ---- uploads -----------------------------------------------------------------

  app.post("/v1/uploads", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      const body = StartBody.safeParse(await json(c));
      if (!body.success) throw new DriveError("invalid", "Send { name, bytes, folder?, space?, mediaType?, replace? }");
      const b = body.data;
      const folderId = b.folder === undefined ? null : checkedId(b.folder, "folder");
      const replaceFileId = b.replace === undefined ? undefined : checkedId(b.replace, "file");
      const ticket = await startUpload(d, p, { ...(b.space ? { space: b.space } : {}), folderId, name: b.name, bytes: b.bytes, mediaType: b.mediaType, replaceFileId, baseVersionId: b.baseVersionId });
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
      return c.json(await completeUpload(d, c.req.param("id"), token, "reject"));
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

  // Product APIs use the same principal and visibility rules as MCP. An
  // installation sees its attachment root, never a member's library.
  app.get("/v1/files", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      if (!canRead(p)) throw new DriveError("forbidden", "Files access is required");
      c.header("cache-control", "no-store");
      const folder = c.req.query("folder");
      const q = c.req.query("q");
      const cursor = c.req.query("cursor");
      if (q !== undefined) {
        if (!q.trim() || q.length > 200 || folder !== undefined || c.req.query("space") || c.req.query("trash"))
          throw new DriveError("invalid", "Pass a search string of up to 200 characters");
        if (p.kind === "person") {
          const page = await library(d, p, { view: "search", query: q, cursor });
          // No personal stars, recents or unrelated account settings.
          return c.json({ folder: null, folders: page.folders, files: page.files, order: page.order, cursor: page.cursor, readOnly: page.readOnly });
        }
        if (cursor) throw new DriveError("invalid", "No next page");
        return c.json({ folder: null, folders: [], files: await search(d, p, q, { limit: 50 }) });
      }
      const at = { folderId: folder === undefined ? null : checkedId(folder, "folder"), space: listingSpace(p, c.req.query("space")), trashed: c.req.query("trash") === "1" };
      const listing = await listFolder(d, p, at, { cursor });
      return c.json({ ...listing, files: listing.files.filter((f) => f.scan === "clean") });
    } catch (err) { return failed(c, err); }
  });

  app.post("/v1/folders", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    try {
      const input = z.object({ name: DriveName, parent: z.string().max(256).nullish(), space: z.string().max(80).optional() }).strict().safeParse(await json(c));
      if (!input.success) throw new DriveError("invalid", "Pass a name, optional parent and space");
      const { name, parent, space } = input.data;
      const parentId = parent == null ? null : checkedId(parent, "folder");
      c.header("cache-control", "no-store");
      return c.json(await createFolder(d, p, { name, parentId, space: listingSpace(p, space) }), 201);
    } catch (err) { return failed(c, err); }
  });

  app.get("/v1/usage", async (c) => {
    const p = await caller(c);
    if (p instanceof Response) return p;
    if (p.kind !== "person" || !canRead(p)) return c.json({ error: "forbidden" }, 403);
    const u = await usage(d, p);
    c.header("cache-control", "no-store");
    return c.json({
bytes: u.bytes, reservedBytes: u.reservedBytes, quota: u.quota, maxFileBytes: u.maxFileBytes,
      writesHeld: u.writesHeld, freeBytes: u.freeBytes, microsPerGiBMonth: u.microsPerGiBMonth
});
  });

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
      const version = c.req.query("version");
      if (version !== undefined) {
        if (!DriveVersionId.safeParse(version).success) throw new DriveError("invalid", "Invalid version");
        return await streamContent(d, p, id, { versionId: version, download: c.req.query("download") === "1", range: c.req.header("range") });
      }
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
      const t = await readThumbnail(d, p, idFrom(c.req.param("id")) ?? "",c.req.query("v"));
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

  app.on(["GET", "POST"], ["/visit/:id", "/visit/:id/:part"], async (c) => {
    const limited = await byAddress(c, c.req.param("part") ? "transfer" : "unauthenticated");
    if (limited) {
      limited.headers.set("cache-control", "no-store");
      return limited;
    }
    return visitorRequest(d, c.req.raw);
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
    log.error("request failed", fileDiagnostic(err));
    return c.json({ error: "internal" }, 500);
  });

  return app;
}
