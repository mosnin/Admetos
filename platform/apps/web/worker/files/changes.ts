import {
  DRIVE_REQUEST,
  DropApproval,
  type DriveCaller,
  type DriveGrantee,
  type FilesDisplay,
  type FolderColor,
} from "@admetos/contracts";
import type { DriveGranteeInput } from "../../src/client/types";
import { toDriveFolderItem, toDriveShare } from "../shapes";
import { namesFor, spaceOf } from "./member";
import type { MemberRoute } from "./scope";
import { answer, idOk, json, str, type Input } from "./wire";

const LINK_DAYS = [1, 7, 30, 90];
/** A file request ends within 30 days (DRIVE_REQUEST.maxDays). */
const REQUEST_DAYS = [1, 7, 30];
/** An edit link ends within 7 days (DRIVE_MAX_EDIT_LINK_DAYS). */
const EDIT_LINK_DAYS = [1, 7];

function grantee(to: DriveGranteeInput | null, c: DriveCaller): { grantee: DriveGrantee; expiresAt?: string } | null {
  if (!to || typeof to !== "object") return null;
  if (to.kind === "person" && str(to.id, 200)) return { grantee: { kind: "person", userId: to.id } };
  if (to.kind === "team" && typeof to.id === "string" && /^tem_[0-9a-z]{26}$/.test(to.id) && !c.personal)
    return { grantee: { kind: "team", teamId: to.id } };
  if (to.kind === "agent" && typeof to.id === "string" && /^agt_[A-Za-z0-9_]{8,64}$/.test(to.id))
    return { grantee: { kind: "agent", agentId: to.id } };
  if (to.kind === "workspace") return { grantee: { kind: "workspace", orgId: c.orgId } };
  if (to.kind === "link" && LINK_DAYS.includes(to.days))
    return { grantee: { kind: "link" }, expiresAt: new Date(Date.now() + to.days * 86_400_000).toISOString() };
  return null;
}

export async function changeItem(
  {
    seg,
    drive,
    c,
    viewer,
    workspace,
    url,
    people,
  }: MemberRoute<
    | "display"
    | "deleteTrash"
    | "setQuota"
    | "applyPlan"
    | "copy"
    | "createFolder"
    | "move"
    | "planBulk"
    | "planCopy"
    | "preference"
    | "purge"
    | "purgeCheck"
    | "rename"
    | "requestFiles"
    | "restore"
    | "restoreVersion"
    | "setEditLinks"
    | "share"
    | "trash"
    | "unshare"
    | "versionAction"
  >,
  b: Input,
): Promise<Response> {
  if (seg[0] === "display" && seg.length === 1) {
    const { layout, sort, ascending } = b;
    if (
      (layout !== "list" && layout !== "grid") ||
      typeof ascending !== "boolean" ||
      typeof sort !== "string" ||
      !["name", "type", "size", "updated", "default"].includes(sort)
    )
      return json({ error: "invalid" }, 400);
    return answer(await drive.display(c, { layout, sort: sort as FilesDisplay["sort"], ascending }), (value) => value);
  }
  if (seg[0] === "trash" && seg[1] === "delete" && seg.length === 2) {
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 100) return json({ error: "invalid" }, 400);
    const items: { id: string; trashedAt: string }[] = [];
    for (const item of b.items) {
      if (
        !item ||
        typeof item.id !== "string" ||
        (!idOk(item.id, "fil_") && !idOk(item.id, "fld_")) ||
        typeof item.trashedAt !== "string" ||
        item.trashedAt.length > 30
      )
        return json({ error: "invalid" }, 400);
      items.push({ id: item.id, trashedAt: item.trashedAt });
    }
    return answer(await drive.deleteTrash(c, items), (result) => result);
  }

  if (seg[0] === "quota" && seg.length === 1) {
    if (typeof b.bytes !== "number" || !Number.isSafeInteger(b.bytes) || b.bytes < 0) return json({ error: "invalid" }, 400);
    if (b.expected !== undefined) {
      if (typeof b.expected !== "number" || !Number.isSafeInteger(b.expected) || b.expected < 0) return json({ error: "invalid" }, 400);
      return answer(await drive.setQuota(c, b.bytes, b.expected), () => ({}));
    }
    return answer(await drive.setQuota(c, b.bytes), () => ({}));
  }
  if (seg[0] === "folders" && idOk(seg[1], "fld_") && seg[2] === "requests" && seg.length === 3) {
    const days = b.days;
    const note = b.note === undefined || b.note === null || b.note === "" ? undefined : str(b.note, 200);
    if (typeof days !== "number" || !REQUEST_DAYS.includes(days) || note === null) return json({ error: "invalid" }, 400);
    const { maxFiles, maxBytes } = b;
    if (
      (maxFiles !== undefined &&
        (typeof maxFiles !== "number" || !Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > DRIVE_REQUEST.files.max)) ||
      (maxBytes !== undefined &&
        (typeof maxBytes !== "number" || !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DRIVE_REQUEST.bytes.max))
    )
      return json({ error: "invalid" }, 400);
    const r = await drive.requestFiles(c, seg[1], {
      expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
      ...(note ? { note } : {}),
      ...(maxFiles !== undefined ? { maxFiles } : {}),
      ...(maxBytes !== undefined ? { maxBytes } : {}),
    });
    // The link is the app's own page for it: shown once here, never again.
    return answer(r, (v) => ({
      share: toDriveShare(
        {
          id: v.shareId,
          target: { kind: "folder", id: seg[1]! },
          grantee: { kind: "link" },
          role: "upload",
          expiresAt: v.expiresAt,
          createdAt: new Date().toISOString(),
        },
        workspace,
      ),
      linkUrl: `${url.origin}/r/${v.token}`,
    }));
  }
  if (seg[0] === "folders" && seg.length === 1) {
    const name = str(b.name);
    const parent = b.parent === null || b.parent === undefined ? null : str(b.parent, 64);
    if (!name || (parent !== null && !idOk(parent, "fld_"))) return json({ error: "invalid" }, 400);
    const drop = b.drop === undefined ? null : DropApproval.safeParse(b.drop);
    if (drop && (!drop.success || !b.actor || drop.data.sources || drop.data.replace)) return json({ error: "invalid" }, 400);
    return answer(
      await drive.createFolder(c, { ...(drop ? { drop: drop.data } : {}), space: spaceOf(b.space, c), parentId: parent, name }),
      (f) => toDriveFolderItem(f, false, viewer),
    );
  }
  if (seg[0] === "items" && idOk(seg[1]) && seg.length === 3) {
    const id = seg[1];
    if (!id.startsWith("fil_") && !id.startsWith("fld_")) return json({ error: "not_found" }, 404);
    switch (seg[2]) {
      case "preference": {
        const { action } = b;
        if (action && typeof action === "object" && id.startsWith("fld_") && "color" in action) {
          const { color } = action;
          if (
            color !== null &&
            (typeof color !== "string" || !["blue", "teal", "green", "amber", "coral", "pink", "violet", "slate"].includes(color))
          )
            return json({ error: "invalid" }, 400);
          return answer(await drive.preference(c, id, { color: color as FolderColor | null }), () => ({}));
        }
        if (action !== "open" && action !== "star" && action !== "unstar" && action !== "forget") return json({ error: "invalid" }, 400);
        return answer(await drive.preference(c, id, action), () => ({}));
      }
      case "trash":
        return answer(await drive.trash(c, id), () => ({}));
      case "restore":
        return answer(await drive.restore(c, id), () => ({}));
      case "purge":
        return id.startsWith("fil_")
          ? answer(await drive.purge(c, id), (v) => ({ lastCopy: v.lastCopy }))
          : json({ error: "not_found" }, 404);
      case "purge-check":
        return id.startsWith("fil_")
          ? answer(await drive.purgeCheck(c, id), (v) => ({ lastCopy: v.lastCopy }))
          : json({ error: "not_found" }, 404);
      case "copy": {
        // A file is copied at once; a folder answers a plan, made only when the page hands it back (decision 20).
        const folder = b.folder === null || b.folder === undefined ? null : str(b.folder, 64);
        if (folder !== null && !idOk(folder, "fld_")) return json({ error: "invalid" }, 400);
        const into = { space: spaceOf(b.space, c), folderId: folder };
        if (b.versionId !== undefined && (typeof b.versionId !== "string" || !idOk(b.versionId, "ver_")))
          return json({ error: "invalid" }, 400);
        const drop = b.drop === undefined ? null : DropApproval.safeParse(b.drop);
        if (
          drop &&
          (!drop.success ||
            drop.data.sources ||
            drop.data.replace ||
            drop.data.tree ||
            (id.startsWith("fil_") ? !b.versionId : b.versionId !== undefined))
        )
          return json({ error: "invalid" }, 400);
        if (id.startsWith("fil_"))
          return answer(
            await drive.copy(c, id, {
              ...into,
              ...(drop ? { drop: drop.data } : {}),
              ...(typeof b.versionId === "string" ? { versionId: b.versionId } : {}),
            }),
            (f) => ({ id: f.id }),
          );
        return answer(await drive.planCopy(c, id, { ...into, ...(drop ? { drop: drop.data } : {}) }), (p) => ({
          plan: p.plan,
          digest: p.digest,
          count: p.count,
          folders: p.folders,
          files: p.files,
          left: p.left,
        }));
      }
      case "rename": {
        const name = str(b.name);
        if (!name || !name.trim()) return json({ error: "invalid" }, 400);
        return answer(await drive.rename(c, id, name), () => ({}));
      }
      case "move": {
        const folder = b.folder === null ? null : str(b.folder, 64);
        if ((folder !== null && !idOk(folder, "fld_")) || (folder === null && b.folder !== null)) return json({ error: "invalid" }, 400);
        return answer(await drive.move(c, id, folder), () => ({}));
      }
      case "shares": {
        const g = grantee(b.to as DriveGranteeInput | null, c);
        const role = b.role === "editor" || b.role === "viewer" || b.role === "commenter" ? b.role : null;
        // An edit link (decision 24) ends within 7 days; Drive refuses a longer one too.
        if (g?.grantee.kind === "link" && role === "editor" && !EDIT_LINK_DAYS.includes((b.to as { days?: number }).days ?? 0))
          return json({ error: "invalid" }, 400);
        // Only file links allow replacements. A folder has separate view and upload links.
        if (!g || !role || (g.grantee.kind === "link" && role === "editor" && !id.startsWith("fil_")))
          return json({ error: "invalid" }, 400);
        if (b.message !== undefined && (g.grantee.kind !== "person" || typeof b.message !== "string" || b.message.length > 500))
          return json({ error: "invalid" }, 400);
        if (g.grantee.kind === "person" && b.message !== undefined && !(await people())?.has(g.grantee.userId))
          return json({ error: "not_found" }, 404);
        if (b.expiresAt !== undefined) {
          if (
            !["person", "agent", "team"].includes(g.grantee.kind) ||
            typeof b.expiresAt !== "string" ||
            b.expiresAt.length > 32 ||
            !Number.isFinite(Date.parse(b.expiresAt)) ||
            Date.parse(b.expiresAt) <= Date.now()
          )
            return json({ error: "invalid" }, 400);
          g.expiresAt = new Date(b.expiresAt).toISOString();
        }
        const r = await drive.share(c, id, {
          grantee: g.grantee,
          role,
          ...(g.expiresAt ? { expiresAt: g.expiresAt } : {}),
          ...(typeof b.message === "string" ? { message: b.message } : {}),
        });
        const names = r.ok ? await namesFor([g], viewer.id, people) : null;
        return answer(r, (v) => ({
          share: toDriveShare(
            {
              id: v.shareId,
              target: { kind: id.startsWith("fil_") ? "file" : "folder", id },
              grantee: g.grantee,
              role,
              expiresAt: g.expiresAt ?? null,
              createdAt: new Date().toISOString(),
            },
            workspace,
            names,
            viewer,
          ),
          // Browser links open the Admetos reader. Keep the content origin for the API.
          linkUrl: v.linkUrl?.startsWith("/r/dfv_")
            ? url.origin + v.linkUrl
            : v.linkUrl?.includes("/l/dle_") || v.linkUrl?.includes("/l/dlk_")
              ? `${url.origin}/r/${v.linkUrl.split("/l/")[1]}`
              : (v.linkUrl ?? null),
        }));
      }
    }
    return json({ error: "not_found" }, 404);
  }
  if (
    seg[0] === "files" &&
    idOk(seg[1], "fil_") &&
    seg[2] === "versions" &&
    idOk(seg[3], "ver_") &&
    seg.length === 5 &&
    (seg[4] === "keep" || seg[4] === "release" || seg[4] === "delete")
  )
    return answer(await drive.versionAction(c, seg[1], seg[3], seg[4]), () => ({}));
  if (
    seg[0] === "files" &&
    idOk(seg[1], "fil_") &&
    seg[2] === "versions" &&
    idOk(seg[3], "ver_") &&
    seg[4] === "restore" &&
    seg.length === 5
  ) {
    return answer(await drive.restoreVersion(c, seg[1], seg[3]), () => ({}));
  }
  if (seg[0] === "plans" && seg[1] === "bulk" && seg.length === 2) {
    const { op, files, folder } = b;
    if (
      (op !== "move" && op !== "trash" && op !== "restore") ||
      !Array.isArray(files) ||
      files.length < 1 ||
      files.length > 100 ||
      !files.every((f) => typeof f === "string" && idOk(f, "fil_"))
    )
      return json({ error: "invalid" }, 400);
    if (op === "move" && folder !== null && (typeof folder !== "string" || !idOk(folder, "fld_"))) return json({ error: "invalid" }, 400);
    return answer(await drive.planBulk(c, { op, files, ...(op === "move" ? { folderId: folder as string | null } : {}) }), (v) => v);
  }
  if (seg[0] === "plans" && seg[1] === "apply" && seg.length === 2) {
    const plan = str(b.plan, 64);
    const digest = str(b.digest, 64);
    if (!plan || !/^bpl_[A-Za-z0-9]{16,40}$/.test(plan) || !digest || !/^[0-9a-f]{64}$/.test(digest) || !Number.isInteger(b.count))
      return json({ error: "invalid" }, 400);
    return answer(await drive.applyPlan(c, { plan, digest, count: b.count as number }), (v) => v);
  }
  if (seg[0] === "shares" && idOk(seg[1], "shr_") && seg[2] === "revoke" && seg.length === 3)
    return answer(await drive.unshare(c, seg[1]), () => ({}));
  if (seg[0] === "settings" && seg[1] === "edit-links" && seg.length === 2 && typeof b.on === "boolean")
    return answer(await drive.setEditLinks(c, b.on), () => ({}));
  return json({ error: "not_found" }, 404);
}
