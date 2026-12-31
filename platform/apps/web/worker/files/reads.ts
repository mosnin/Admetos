import { ArchivePart, renditionFormat, viewerMediaType } from "@admetos/contracts";
import type { DriveActivityRow } from "../../src/client/types";
import { toDriveDetail, toDriveFileItem, toDriveShare } from "../shapes";
import { namesFor } from "./member";
import type { MemberRoute, Openers } from "./scope";
import { answer, idOk, json } from "./wire";

export async function readItem(
  {
    drive,
    c,
    url,
    viewer,
    workspace,
    people,
    seg,
  }: MemberRoute<
    | "activity"
    | "archive"
    | "get"
    | "getFolder"
    | "search"
    | "storage"
    | "usage"
    | "content"
    | "contentUrl"
    | "thumbnail"
    | "zipUrl"
    | "display"
    | "pendingTransfers"
  >,
  req: Request,
  openers: Openers,
  verified: boolean,
): Promise<Response> {
  if (seg[0] === "search" && seg.length === 1) {
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
    if (!q) return json([]);
    return answer(await drive.search(c, q), (files) => files.map((f) => toDriveFileItem(f, viewer)));
  }
  if (seg[0] === "storage" && seg.length === 1) return answer(await drive.storage(c), (details) => details);
  if (seg[0] === "usage" && seg.length === 1) {
    const u = await drive.usage(c);
    return json({
      bytes: u.bytes,
      storageLocation: u.storageLocation,
      budgetAlerts: u.budgetAlerts,
      storageRequests: u.storageRequests,
      renderer: u.renderer,
      ocr: u.ocr,
      peakToday: u.peakToday,
      quota: u.quota,
      reservedBytes: u.reservedBytes,
      freeBytes: u.freeBytes,
      maxFileBytes: u.maxFileBytes,
      writesHeld: u.writesHeld,
      microsPerGiBMonth: u.microsPerGiBMonth,
      editLinks: u.editLinks ?? false,
      editLinkCount: u.editLinkCount ?? 0,
    });
  }
  // What happened, from Drive's audit log (ADR 0053 decision 23): a file's, a folder's, or the workspace's for an owner or admin.
  if (seg[0] === "activity" && seg.length === 1) {
    const target = url.searchParams.get("target");
    const cursor = url.searchParams.get("cursor");
    if ((target && !idOk(target)) || (cursor && !/^\d{1,16}\.[a-z]{3}_[A-Za-z0-9]{8,40}$/.test(cursor)))
      return json({ error: "invalid" }, 400);
    const r = await drive.activity(c, { ...(target ? { target } : {}), ...(cursor ? { cursor } : {}) });
    const names = r.ok && r.value.items.some((i) => i.actor.type === "user" && i.actor.id !== viewer.id) ? await people() : null;
    return answer(r, (page) => ({
      items: page.items.map((i): DriveActivityRow => ({
        id: i.id,
        at: i.at,
        action: i.action,
        by:
          i.actor.type === "user"
            ? { kind: "user", name: i.actor.id === viewer.id ? viewer.name : (names?.get(i.actor.id) ?? null) }
            : { kind: i.actor.type, name: null },
        target: i.target,
        targetName: i.targetName,
      })),
      cursor: page.cursor,
    }));
  }
  // "Open with" (ADR 0053 decision 25): the apps whose manifests open this file's type, each with its page for it.
  if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "open-with" && seg.length === 3) {
    const r = await drive.get(c, seg[1]);
    if (!r.ok) return answer(r, () => null);
    if (r.value.external || r.value.delivery?.denied.includes("apps")) return json([]);
    const media = r.value.mediaType;
    const type = viewerMediaType(r.value.name, media);
    return json(
      await openers(r.value.urn, type)
        .then((o) => o ?? [])
        .catch(() => []),
    );
  }
  if (seg[0] === "files" && idOk(seg[1], "fil_") && seg.length === 2) {
    const r = await drive.get(c, seg[1]);
    const names =
      r.ok &&
      !r.value.external &&
      ((r.value.createdBy.type === "user" && r.value.createdBy.id !== viewer.id) ||
        r.value.versions.some((v) => v.editor?.type === "user" && v.editor.id !== viewer.id))
        ? await people()
        : r.ok
          ? await namesFor(r.value.shares, viewer.id, people)
          : null;
    return answer(r, (f) => toDriveDetail(f, viewer, workspace, names));
  }
  if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg.length === 2) {
    const r = await drive.getFolder(c, seg[1]);
    const names = r.ok ? await namesFor(r.value.shares, viewer.id, people) : null;
    return answer(r, (f) => ({ shares: f.shares.map((s) => toDriveShare(s, workspace, names, viewer)) }));
  }
  if (seg[0] === "preservation" && seg.length === 3) {
    const [_, ticket, format] = seg;
    if (!verified || !ticket || !/^xpt_[A-Za-z0-9]{24}$/.test(ticket) || (format !== "zip" && format !== "item" && format !== "manifest"))
      return json({ error: "not_found" }, 404);
    const r = await drive.archive(c, { ticket, format });
    return r.ok ? r.value : answer(r, () => null);
  }
  if (seg[0] === "archive" && seg.length === 3) {
    const ref = ArchivePart.safeParse({ plan: seg[1], part: Number(seg[2]) });
    if (!ref.success) return json({ error: "not_found" }, 404);
    const result = await drive.archive(c, ref.data);
    return result.ok ? result.value : answer(result, () => null);
  }
  if (seg[0] === "archive" && seg.length === 1) {
    const files = url.searchParams.getAll("file");
    const folders = url.searchParams.getAll("folder");
    if (
      (!files.length && !folders.length) ||
      files.length + folders.length > 100 ||
      !files.every((id) => idOk(id, "fil_")) ||
      !folders.every((id) => idOk(id, "fld_"))
    )
      return json({ error: "invalid" }, 400);
    const r = await drive.archive(c, [...files, ...folders]);
    if (!r.ok) return answer(r, () => null);
    if (url.searchParams.get("check") === "1") {
      await r.value.body?.cancel();
      return json({ ready: true });
    }
    return r.value;
  }
  // In-app viewers stream a single version through the session. Long videos
  // can keep seeking without an expiring redirect or cross-origin access.
  if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "content" && seg.length === 3) {
    if (
      (req.headers.has("x-files-person") || req.headers.has("x-files-workspace")) &&
      (req.headers.get("x-files-person") !== c.userId || req.headers.get("x-files-workspace") !== c.orgId)
    )
      return json({ error: "forbidden" }, 403);
    const version = url.searchParams.get("v");
    if (version !== null && !idOk(version, "ver_")) return json({ error: "not_found" }, 404);
    const variant = url.searchParams.get("rendition");
    const rendition = variant === null ? undefined : renditionFormat.safeParse(variant).data;
    if (variant !== null && (!rendition || !version || url.searchParams.getAll("rendition").length !== 1))
      return json({ error: "invalid" }, 400);
    const r = await drive.content(c, seg[1], {
      ...(rendition ? { rendition } : {}),
      versionId: version ?? undefined,
      range: req.headers.get("range") ?? undefined,
      download: url.searchParams.get("download") === "1",
      ...(url.searchParams.get("offline") === "1" ? { offline: true } : {}),
    });
    return r.ok ? r.value : answer(r, () => null);
  }
  // Opening a file is a navigation, not a fetch: a five-minute signed URL on Drive's origin, sandboxed there.
  if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "open" && seg.length === 3) {
    const r = await drive.contentUrl(c, seg[1], { download: url.searchParams.get("download") === "1" });
    if (!r.ok) return answer(r, () => null);
    return new Response(null, {
      status: 302,
      headers: { location: r.value.url, "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  }
  // A folder as one zip (ADR 0053 decision 21): a navigation to a five-minute signed URL on Drive's origin, as a file's.
  if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg[2] === "zip" && seg.length === 3) {
    const r = await drive.zipUrl(c, seg[1]);
    if (!r.ok) return answer(r, () => null);
    return new Response(null, {
      status: 302,
      headers: { location: r.value.url, "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
  }
  // A thumbnail is fetched, not navigated to: the bytes come through this origin, so the page's img-src stays 'self'.
  if (seg[0] === "files" && idOk(seg[1], "fil_") && seg[2] === "thumbnail" && seg.length === 3) {
    const r = await drive.thumbnail(c, seg[1], url.searchParams.get("v") ?? undefined);
    if (!r.ok) return answer(r, () => null);
    return new Response(r.value.bytes.slice(), {
      headers: {
        "content-type": r.value.mediaType,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": "private, no-store",
      },
    });
  }
  if (seg[0] === "display" && seg.length === 1) return answer(await drive.display(c), (value) => value);
  if (seg[0] === "transfers" && seg.length === 1) return answer(await drive.pendingTransfers(c), (list) => list);
  return json({ error: "not_found" }, 404);
}
