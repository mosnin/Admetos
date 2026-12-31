import { FilesBrowseInput, FilesSelectionInput, type FilesView } from "@admetos/contracts";
import { readBodyJson } from "@admetos/sdk/body";
import type { DriveFolderView } from "../../src/client/types";
import { parseSearch } from "../../src/lib/files-search";
import type { ClipboardPort } from "../files-clipboard";
import { folderLocation, toDriveFolderItem, toDriveItems } from "../shapes";
import { spaceOf } from "./member";
import type { MemberRoute, Tasks } from "./scope";
import { answer, badBody, idOk, json } from "./wire";

/** A selection uses the same filters and visibility as the listing.
 * Only the route decides whether a body may specify a selection. */
export async function directory(
  { drive, c, url, viewer, people }: MemberRoute<"library" | "list">,
  req: Request,
  clipboard: ClipboardPort,
  tasks?: Tasks,
): Promise<Response> {
  const selecting = req.method === "POST";
  let selection: FilesSelectionInput | undefined;
  let pasted: Awaited<ReturnType<ClipboardPort["read"]>> = null;
  if (selecting) {
    const input = await readBodyJson(req, 256_000);
    if (!input.ok) return badBody(input.error);
    const raw = input.value;
    if (raw && typeof raw === "object" && "op" in raw && raw.op === "paste") {
      pasted = await clipboard.read(raw);
      if (!pasted) return json({ error: "conflict" }, 409);
    }
    const action = FilesSelectionInput.safeParse(pasted?.refs ?? raw);
    if (!action.success || url.searchParams.has("cursor") || url.searchParams.has("highlights")) return json({ error: "invalid" }, 400);
    selection = action.data;
    if (selection.op !== "start" && url.searchParams.size !== 0) return json({ error: "invalid" }, 400);
  }
  const folder = url.searchParams.get("folder");
  if (folder && !idOk(folder, "fld_")) return json({ error: "not_found" }, 404);
  const trash = url.searchParams.get("trash") === "1";
  const view = url.searchParams.get("view");
  if (
    view &&
    (!["recent", "starred", "shared", "apps", "storage", "search", "collection"].includes(view) || folder || (trash && view !== "apps"))
  )
    return json({ error: "invalid" }, 400);
  const highlights = url.searchParams.get("highlights");
  const collection = url.searchParams.get("collection");
  if (
    (highlights && (view !== "recent" || !["folders", "files"].includes(highlights))) ||
    (view === "collection" && !/^col_[a-zA-Z0-9]{16,40}$/.test(collection ?? ""))
  )
    return json({ error: "invalid" }, 400);
  const raw = url.searchParams.get("browse");
  let parsed: unknown;
  try {
    if (raw) parsed = JSON.parse(raw);
  } catch {
    return json({ error: "invalid" }, 400);
  }
  const state = FilesBrowseInput.optional().safeParse(parsed);
  if (!state.success) return json({ error: "invalid" }, 400);
  if (selection?.op === "start" && !state.data) return json({ error: "invalid" }, 400);
  const browse = { ...(state.data ? { browse: state.data } : {}), ...(selection ? { selection } : {}) };
  const search = view === "search" ? parseSearch(url.searchParams.get("q") ?? "", true) : undefined;
  let taskCandidates: string[] | undefined;
  if (search?.filters?.tasks) {
    if (!tasks?.taskCandidates) return json({ error: "unavailable" }, 503);
    const candidates = await tasks.taskCandidates(c, search.filters.tasks);
    if (!candidates.ok) return answer(candidates, (v) => v);
    taskCandidates = candidates.value;
  }
  const r = view
    ? await drive.library(c, {
        ...browse,
        view: view as FilesView,
        ...(view === "collection" ? { collection: collection! } : {}),
        ...(highlights === "folders" || highlights === "files" ? { highlights } : {}),
        ...(trash ? { trashed: true } : {}),
        ...search,
        ...(taskCandidates ? { taskCandidates } : {}),
        cursor: url.searchParams.get("cursor") ?? undefined,
      })
    : await drive.list(c, {
        ...browse,
        space: spaceOf(url.searchParams.get("space"), c),
        folderId: folder || null,
        ...(trash ? { trashed: true } : {}),
        ...(url.searchParams.has("cursor") ? { cursor: url.searchParams.get("cursor")! } : {}),
      });
  if (selection?.op === "clipboard") {
    if (!r.ok) return answer(r, () => null);
    if (!c.filesSession) return json({ error: "forbidden" }, 403);
    const view = await clipboard.view(r.value, selection, viewer, pasted);
    return view ? json(view) : json({ error: "conflict" }, 409);
  }
  const names =
    r.ok &&
    [...(r.value.folder ? [r.value.folder] : []), ...r.value.folders, ...r.value.files].some(
      (f) => f.createdBy?.type === "user" && f.createdBy.id !== viewer.id,
    )
      ? await people()
      : null;
  return answer(r, (l): DriveFolderView => {
    const path = (l.path ?? []).map(({ id, name }) => ({ id, name }));
    const parent = path.at(-1),
      f = l.folder;
    return {
      total: l.total,
      selection: l.selection,
      suggestion: l.suggestion,
      cursor: l.cursor,
      writable: l.writable,
      path,
      folder: f
        ? {
            id: f.id,
            name: f.name,
            ...(f.meeting ? { meeting: true } : {}),
            ...(f.limited ? { limited: f.limited } : {}),
            ...folderLocation(f.space, viewer.id),
            current: {
              ...toDriveFolderItem(f, false, viewer, names),
              ...(l.writable !== true ? { readOnly: true } : {}),
              ...(l.libraryRoles?.[f.id] ? { libraryRole: l.libraryRoles[f.id] } : {}),
              ...(parent && parent.id === f.parentId
                ? { parentName: parent.name }
                : f.parentId
                  ? { folder: undefined, restrictedParent: true }
                  : {}),
            },
          }
        : null,
      items: toDriveItems(l, viewer, { trash: l.selection?.trash ?? (trash || search?.filters?.in === "trash"), people: names }),
    };
  });
}
