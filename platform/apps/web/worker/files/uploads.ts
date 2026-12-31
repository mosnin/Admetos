import { DRIVE_PART_BYTES, DRIVE_UPLOAD_TTL_SECONDS, DropApproval, SyncUpload, FileCreationApproval } from "@admetos/contracts";
import { readBodyBytes } from "@admetos/sdk/body";
import type { DriveUploadState, DriveUploadTicket } from "../../src/client/types";
import { open, seal, sealKey } from "../seal";
import { toDriveFileItem } from "../shapes";
import { spaceOf } from "./member";
import type { MemberRoute } from "./scope";
import { answer, badBody, idOk, json, str, type Input } from "./wire";

/** The handle the page names an upload by: the upload's id and credential, sealed and bound to this person. */
async function sealHandle(secret: string, sub: string, upload: { id: string; token: string }): Promise<string> {
  return seal(await sealKey(secret), `drive-upload:${sub}`, upload, DRIVE_UPLOAD_TTL_SECONDS);
}
async function openHandle(secret: string, sub: string, handle: string): Promise<{ id: string; token: string } | null> {
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(handle) || handle.length > 1024) return null;
  return open<{ id: string; token: string }>(await sealKey(secret), `drive-upload:${sub}`, handle);
}

/** Member upload credentials stay behind the Worker boundary. The
 * credential for a public link uses a separate purpose in links.ts. */
export function uploads(
  {
    drive,
    c,
    viewer,
    seg,
  }: MemberRoute<
    | "confirmLegacyUpload"
    | "uploadStatus"
    | "putPart"
    | "abortUpload"
    | "completeUpload"
    | "startUpload"
    | "discardTransfer"
    | "resumeTransfer"
  >,
  sessionKey: string,
) {
  // A person may switch workspaces in another tab. Never resume a sealed
  // upload against a different workspace even if their account id matches.
  const owner = JSON.stringify([c.orgId, c.userId]);
  const signedUpload = async (handle: string) => {
    const current = await openHandle(sessionKey, owner, handle);
    if (current) return current;
    // A tab opened before Files may still be uploading with an unexpired
    // person-bound handle. Never use it from the person match alone. The
    // authenticated storage Worker must confirm this exact workspace, user,
    // credential and destination for each request, including cancellation.
    const previous = await openHandle(sessionKey, c.userId, handle);
    if (!previous) return null;
    // An unavailable binding is retryable. Do not tell an older tab to
    // discard its existing reservation and start another one.
    try {
      const confirmed = await drive.confirmLegacyUpload?.(c, previous.id, previous.token);
      if (!confirmed || (!confirmed.ok && confirmed.code === "unavailable")) return json({ error: "unavailable" }, 503);
      return confirmed.ok && confirmed.value === true ? previous : null;
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  };

  async function status() {
    const u = await signedUpload(seg[1]!);
    if (u instanceof Response) return u;
    if (!u) return json({ error: "not_found" }, 404);
    const r = await drive.uploadStatus(u.id, u.token);
    if (!r.ok) return answer(r, () => null);
    // Finished, its answer lost on the way back: the page finishes it again (the same file) and resends nothing.
    if (r.value.status === "completed" && r.value.versionId)
      return json({ state: "completed", received: [], versionId: r.value.versionId } satisfies DriveUploadState);
    if (r.value.status === "open")
      return json({ state: "open", received: r.value.received, expiresAt: r.value.expiresAt } satisfies DriveUploadState);
    // Being finished right now: the page asks again shortly. Aborted or expired: it starts over.
    return r.value.status === "completing" ? json({ error: "unavailable" }, 503) : json({ error: "conflict" }, 409);
  }
  async function write(req: Request) {
    // An upload's parts carry bytes, not JSON.
    if (seg[0] === "uploads" && seg.length === 4 && seg[2] === "parts") {
      const u = await signedUpload(seg[1]!);
      if (u instanceof Response) return u;
      const n = Number(seg[3]);
      if (!u || !Number.isInteger(n) || n < 1) return json({ error: "not_found" }, 404);
      const part = await readBodyBytes(req, DRIVE_PART_BYTES);
      if (!part.ok) return badBody(part.error);
      return answer(await drive.putPart(u.id, u.token, n, part.value), (r) => ({ n: r.n }));
    }
    if (seg[0] === "uploads" && seg.length === 3 && (seg[2] === "complete" || seg[2] === "abort")) {
      const u = await signedUpload(seg[1]!);
      if (u instanceof Response) return u;
      if (!u) return json({ error: "not_found" }, 404);
      if (seg[2] === "abort") return answer(await drive.abortUpload(u.id, u.token), () => ({}));
      const result = await drive.completeUpload(u.id, u.token);
      if (result.ok ? result.value.scan === "blocked" : result.code === "blocked") return json({ error: "blocked" }, 451);
      return answer(result, (f) => toDriveFileItem(f, viewer));
    }

    return json({ error: "not_found" }, 404);
  }
  async function resume(b: Input) {
    const { id, revision, proof } = b;
    if (
      typeof id !== "string" ||
      !/^upl_[a-zA-Z0-9]{16,40}$/.test(id) ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision < 0
    )
      return json({ error: "invalid" }, 400);
    if (seg[1] === "discard") return answer(await drive.discardTransfer(c, id, revision), () => ({}));
    if (seg[1] !== "resume" || typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof)) return json({ error: "invalid" }, 400);
    const review = b.review;
    if (typeof review !== "string" || !/^[a-f0-9]{64}$/.test(review)) return json({ error: "invalid" }, 400);
    const resumed = await drive.resumeTransfer(c, { id, revision, proof, review });
    if (!resumed.ok) return answer(resumed, () => null);
    const t = resumed.value;
    return json({
      handle: await sealHandle(sessionKey, owner, { id: t.uploadId, token: t.token }),
      parts: t.parts,
      partBytes: t.partBytes,
      expiresAt: t.expiresAt,
    } satisfies DriveUploadTicket);
  }
  async function start(b: Input) {
    const name = str(b.name);
    const bytes = b.bytes;
    const folder = b.folder === null || b.folder === undefined ? null : str(b.folder, 64);
    const replace = b.replace === undefined || b.replace === null ? undefined : str(b.replace, 64);
    if (
      !name ||
      !name.trim() ||
      typeof bytes !== "number" ||
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      (folder !== null && !idOk(folder, "fld_")) ||
      (replace !== undefined && !idOk(replace ?? undefined, "fil_"))
    )
      return json({ error: "invalid" }, 400);
    if (b.baseVersionId !== undefined && (!replace || typeof b.baseVersionId !== "string" || !idOk(b.baseVersionId, "ver_")))
      return json({ error: "invalid" }, 400);
    if (
      b.checkoutToken !== undefined &&
      (!b.actor ||
        !b.baseVersionId ||
        b.sync !== undefined ||
        b.product !== undefined ||
        typeof b.checkoutToken !== "string" ||
        !/^lck_[0-9a-f]{32}$/.test(b.checkoutToken))
    )
      return json({ error: "invalid" }, 400);
    const drop = b.drop === undefined ? null : DropApproval.safeParse(b.drop);
    if (
      drop &&
      (!drop.success ||
        !b.actor ||
        b.sync !== undefined ||
        b.product !== undefined ||
        b.checkoutToken !== undefined ||
        !!replace !== !!drop.data.replace ||
        (replace && !b.baseVersionId))
    )
      return json({ error: "invalid" }, 400);
    const sync = b.sync === undefined ? null : SyncUpload.safeParse(b.sync);
    if (sync && (!sync.success || !b.actor || b.product !== undefined)) return json({ error: "invalid" }, 400);
    const reviewed = b.product === undefined ? null : FileCreationApproval.safeParse(b.product);
    if (reviewed && (!b.actor || !reviewed.success || replace)) return json({ error: "invalid" }, 400);
    const startIntent = b.startIntent;
    if (
      startIntent !== undefined &&
      (!b.actor ||
        replace ||
        b.product !== undefined ||
        b.sync !== undefined ||
        b.mediaType === "application/x-age" ||
        typeof startIntent !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(startIntent))
    )
      return json({ error: "invalid" }, 400);
    const r = await drive.startUpload(c, {
      ...(startIntent ? { startIntent } : {}),
      ...(drop ? { drop: drop.data } : {}),
      ...(b.checkoutToken ? { checkoutToken: b.checkoutToken } : {}),
      ...(sync ? { sync: sync.data } : reviewed ? { product: reviewed.data } : b.actor && !replace ? { resumable: true } : {}),
      ...(b.baseVersionId ? { baseVersionId: b.baseVersionId } : {}),
      space: spaceOf(b.space, c),
      folderId: folder,
      name,
      bytes,
      ...(typeof b.mediaType === "string" && b.mediaType ? { mediaType: b.mediaType.slice(0, 100) } : {}),
      ...(replace ? { replaceFileId: replace } : {}),
    });
    if (!r.ok) return answer(r, () => null);
    const ticket: DriveUploadTicket = {
      handle: await sealHandle(sessionKey, owner, { id: r.value.uploadId, token: r.value.token }),
      parts: r.value.parts,
      partBytes: r.value.partBytes,
      expiresAt: r.value.expiresAt,
    };
    return json(ticket, 201);
  }
  return { status, write, resume, start };
}
