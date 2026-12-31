import { DRIVE_PART_BYTES, DRIVE_UPLOAD_TTL_SECONDS } from "@admetos/contracts";
import { readBodyBytes } from "@admetos/sdk/body";
import type { DriveUploadTicket } from "../../src/client/types";
import { open, seal, sealKey, sha256url } from "../seal";
import type { LinkService } from "./link-service";
import { answer, badBody, body, idOk, json, segments, str } from "./wire";

const REQUEST_TOKEN = /^(dfr|dle|dfv|dlk)_[A-Za-z0-9]{32,64}$/;

/** The handle a request's holder names an upload by: sealed and bound to that one request, never to a person. */
async function sealRequestHandle(secret: string, token: string, upload: { id: string; token: string }): Promise<string> {
  return seal(await sealKey(secret), `drive-request:${await sha256url(token)}`, upload, DRIVE_UPLOAD_TTL_SECONDS);
}
async function openRequestHandle(secret: string, token: string, handle: string): Promise<{ id: string; token: string } | null> {
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(handle) || handle.length > 1024) return null;
  return open<{ id: string; token: string }>(await sealKey(secret), `drive-request:${await sha256url(token)}`, handle);
}

/**
 * /api/requests/<token> and below: a file request's holder, who need not be signed in (ADR 0053 decision 18).
 * They read the folder's name and the note, and send files in through the same resumable upload; nothing
 * else answers here. Drive asks afresh on every call whether the request still stands, and counts every call
 * against the token and the address it came from. Answers null for a path this module does not own.
 */
export async function requestApi(
  req: Request,
  drive: LinkService | undefined,
  url: URL,
  sessionKey: string,
  address: string,
): Promise<Response | null> {
  const p = url.pathname;
  if (!p.startsWith("/api/requests/")) return null;
  const headers = { "referrer-policy": "no-referrer", "x-robots-tag": "noindex", "cache-control": "no-store" };
  const out = (r: Response) => {
    for (const [k, v] of Object.entries(headers)) r.headers.set(k, v);
    return r;
  };
  if (!drive) return out(json({ error: "pending", waitingOn: "Files service binding (ADR 0053)" }, 501));
  const path = p.slice("/api/requests".length);
  const decoded = segments(path);
  // Count a malformed token lookup against the usual anonymous budget.
  // Never dispatch a malformed subpath using the real token.
  if (!decoded && path.split("/").filter(Boolean).length !== 1) return out(json({ error: "not_found" }, 404));
  const seg = decoded ?? [""];
  const token = seg[0] ?? "";
  // A malformed token is refused like an unknown one, and is counted like one by Drive's limiter.
  const at = { token: REQUEST_TOKEN.test(token) ? token : "dfr_" + "0".repeat(32), address };
  const gone = () => out(json({ error: "not_found" }, 404));

  if (at.token.startsWith("dfv_") || at.token.startsWith("dlk_")) {
    if (req.method !== "GET") return gone();
    const q = url.searchParams;
    if (seg.length === 1) {
      return out(answer(await drive.folderLink(at, q.get("folder") ?? undefined, q.get("cursor") ?? undefined), (v) => v));
    }
    const versionId = q.get("v") ?? undefined;
    if (seg.length !== 4 || seg[1] !== "files" || !idOk(seg[2], "fil_") || seg[3] !== "content" || !idOk(versionId, "ver_"))
      return gone();
    const range = req.headers.get("range");
    const result = await drive.folderLinkContent(at, seg[2], {
      versionId,
      download: q.get("download") === "1",
      ...(range ? { range } : {}),
    });
    return out(result.ok ? new Response(result.value.body, result.value) : answer(result, () => null));
  }
  const edit = at.token.startsWith("dle_");
  // An edit link (decision 24) answers its file's name and takes new versions of it, through the same routes.
  if (req.method === "GET" && seg.length === 1 && edit)
    return out(
      answer(await drive.editLink(at), (v) => ({
        folder: v.name,
        note: null,
        expiresAt: v.expiresAt,
        maxFileBytes: v.maxFileBytes,
        edit: true,
      })),
    );
  if (req.method === "GET" && seg.length === 1)
    return out(
      answer(await drive.fileRequest(at), (v) => ({
        folder: v.folderName,
        note: v.note,
        expiresAt: v.expiresAt,
        maxFileBytes: v.maxFileBytes,
      })),
    );
  if (req.method === "GET" && seg[1] === "uploads" && seg.length === 3) {
    const u = await openRequestHandle(sessionKey, token, seg[2]!);
    if (!u) return gone();
    const r = await drive.requestUploadStatus(at, u.id, u.token);
    if (!r.ok) return out(answer(r, () => null));
    if (r.value.status === "completed") return out(json({ state: "completed", received: [] }));
    if (r.value.status === "open") return out(json({ state: "open", received: r.value.received }));
    return out(r.value.status === "completing" ? json({ error: "unavailable" }, 503) : json({ error: "conflict" }, 409));
  }
  if (req.method !== "POST") return gone();

  if (seg[1] === "uploads" && seg.length === 5 && seg[3] === "parts") {
    const u = await openRequestHandle(sessionKey, token, seg[2]!);
    const n = Number(seg[4]);
    if (!u || !Number.isInteger(n) || n < 1) return gone();
    const part = await readBodyBytes(req, DRIVE_PART_BYTES);
    if (!part.ok) return out(badBody(part.error));
    return out(answer(await drive.requestPutPart(at, u.id, u.token, n, part.value), (r) => ({ n: r.n })));
  }
  if (seg[1] === "uploads" && seg.length === 4 && (seg[3] === "complete" || seg[3] === "abort")) {
    const u = await openRequestHandle(sessionKey, token, seg[2]!);
    if (!u) return gone();
    if (seg[3] === "abort") return out(answer(await drive.abortRequestUpload(at, u.id, u.token), () => ({})));
    return out(
      answer(await drive.completeRequestUpload(at, u.id, u.token), (v) => ({
        name: v.name,
        bytes: v.bytes,
        blocked: v.blocked,
        ...(v.pending ? { pending: true } : {}),
      })),
    );
  }
  if (seg[1] === "uploads" && seg.length === 2) {
    const b = await body(req);
    if (b instanceof Response) return out(b);
    const name = str(b.name);
    const bytes = b.bytes;
    if (!name || typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 0) return out(json({ error: "invalid" }, 400));
    const mediaType = typeof b.mediaType === "string" && b.mediaType ? { mediaType: b.mediaType.slice(0, 100) } : {};
    const r = edit
      ? await drive.startEditUpload(at, { bytes, ...mediaType })
      : await drive.startRequestUpload(at, { name, bytes, ...mediaType });
    if (!r.ok) return out(answer(r, () => null));
    const ticket: DriveUploadTicket = {
      handle: await sealRequestHandle(sessionKey, token, { id: r.value.uploadId, token: r.value.token }),
      parts: r.value.parts,
      partBytes: r.value.partBytes,
    };
    return out(json(ticket, 201));
  }
  return gone();
}
