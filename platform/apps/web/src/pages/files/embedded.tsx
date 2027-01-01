import { Check as JigCheck, ChevronRight as JigChevronRight, Plus as JigPlus, X as JigX } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { personalRoot, personalReaders } from "../../lib/files-destination";
import { useEffect, useId, useRef, useState, useMemo } from "react";
import { Link } from "react-router";
import type { CitationRefs, DropReplies, FileCollision } from "@admetos/contracts";
import { ExistingAudience, NewFileAudience } from "./save-audience";
import type { DriveAt } from "../../client/port";
import type { DriveFileDetail, DriveFolderView, DriveItem, DrivePlace, DriveSpaceChoice } from "../../client/types";
import { Button, Input, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { uploadFile } from "../../lib/upload";
import { searchText } from "../../lib/files-search";
import { useShell } from "../../shell";
import { displayBytes, format, isValidName } from "./formats";
import { linkPath, maxAttachments, type Attachment, type FileLink, type Resolution, type Review } from "./attachments";
import { CollectionCheck } from "./source-check";
import { PickUpload } from "./pick-upload";
import { fitsFilter, type FileFilter } from "./picker-plan";
import { SymbolIcon } from "./symbol";
import "./embedded.css";

type SaveInput =
  | { name: string; product: string; choose: (name: string, to: DrivePlace, destination: string) => void }
  | { name: string; text: string; mime?: string; sources?: CitationRefs }
  | { file: DriveItem };
type PickOptions = {
  picked: Attachment[];
  limit?: number;
  onChoose: (a: Attachment[]) => void;
  action?: string;
  accept?: FileFilter;
};
type Options = { onClose: () => void } & ({ save: SaveInput } | PickOptions);
type Location = DriveSpaceChoice | "matching" | "recent" | "starred" | "shared" | `col_${string}`;
type Selection = { space: Location; folder?: string; cursor?: string };

function EmbeddedBrowser(props: Options) {
  const labels = useId();
  const limit = ("limit" in props && props.limit) || maxAttachments;
  const accept = "accept" in props ? props.accept : undefined;
  const save = "save" in props ? props.save : undefined,
    client = useClient(),
    { viewer } = useShell();
  const actor = { workspace: viewer?.workspace.id ?? "", person: viewer?.person.id ?? "" };
  const personal = viewer?.workspace.personal ?? true;
  const directory = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const profile = useResource("files:profile", (c) => c.files({ op: "profile" }));
  const mine = new Set(directory.data?.members.find((m) => m.id === actor.person)?.teams ?? []);
  const places: { value: Location; name: string }[] = [
    ...(accept ? [{ value: "matching" as const, name: accept.name }] : []),
    { value: "recent", name: "Recent" },
    { value: "starred", name: "Starred" },
    { value: "shared", name: "Shared with me" },
    ...(save ? [] : (profile.data?.collections ?? []).map((c) => ({ value: c.id as Location, name: "Collection · " + c.name }))),
    ...(personal ? [] : [{ value: "private" as const, name: "Only me" }]),
    { value: "workspace", name: personal ? "My files" : "Workspace" },
    ...(directory.data?.teams.filter((t) => mine.has(t.id)).map((t) => ({ value: ("team:" + t.id) as DriveSpaceChoice, name: t.name })) ??
      []),
  ];
  const [location, go] = useState<Selection>({ space: save ? personalRoot(personal) : accept ? "matching" : "recent" });
  const [query, type] = useState(""),
    [filter, search] = useState("");
  const [selected, select] = useState<Attachment[]>("picked" in props ? props.picked : []);
  const [folderName, folderLabel] = useState<string | null>(null);
  const [name, rename] = useState(save ? ("name" in save ? save.name : save.file.name) : "");
  const [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [done, saved] = useState<string>();
  const [clash, conflict] = useState<FileCollision | null>(null);
  const [page, show] = useState<{ key: string; list: DriveFolderView } | null>(null);
  const [failure, missing] = useState<string>(),
    [tick, refresh] = useState(0);
  const { space, folder, cursor } = location;
  const view = space === "recent" || space === "starred" || space === "shared" ? space : undefined;
  const key = JSON.stringify([actor.workspace, actor.person, space, folder, cursor, filter, tick, accept]);
  const data = page?.key === key ? page.list : undefined;
  const failed = failure === key && !data;
  const collection = space.startsWith("col_") ? space : undefined;
  const saving = !!save;
  const extension = accept?.extension, maximumBytes = accept?.maximumBytes;
  const physical = !filter && !view && !collection && space !== "matching";
  const writable = physical && data?.writable !== false && !!data && (!folder || data.folder?.id === folder);
  const to = useMemo<DrivePlace | undefined>(() => writable ? { space: space as DriveSpaceChoice, folder: folder ?? null } : undefined, [writable, space, folder]);
  // Product exports have a separate approval screen. Browser-authored
  // notes and attachment copies must carry this exact destination review.
  const internal = !!save && !("choose" in save);
  const [approval, setApproval] = useState<{ key: string; review?: DropReplies["reviewDrop"] }>();
  const reviewKey = internal && to && !done ? JSON.stringify([actor.workspace, actor.person, to.space, to.folder, tick]) : "";
  const review = reviewKey && approval?.key === reviewKey ? approval.review : undefined;
  useEffect(() => {
    if (!reviewKey || !to) return;
    let live = true;
    void client.files({ op: "reviewDrop", ...to }).then(
      (value) => {
        if (live) setApproval({ key: reviewKey, review: value });
      },
      () => {
        if (live) setApproval({ key: reviewKey });
      },
    );
    return () => {
      live = false;
    };
  }, [client, reviewKey, to]);
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error || clash) notice.current?.scrollIntoView({ block: "nearest" });
  }, [error, clash, review]);
  const canReplace = !!(clash?.matches === 1 && clash.versionId && clash.audience && save && "text" in save);
  const ready = !!to && (!internal || !!review) && isValidName(name) && !query.trim() && folderName === null;
  function visit(next: Selection) {
    go(next);
    type("");
    search("");
    fail("");
    conflict(null);
    folderLabel(null);
  }
  useEffect(() => {
    const debounce = setTimeout(() => {
      if (query.trim() !== filter) {
        search(query.trim());
        go((loc) => ({ ...loc, cursor: undefined }));
        conflict(null);
      }
    }, 200);
    return () => clearTimeout(debounce);
  }, [query, filter]);
  useEffect(() => {
    let live = true;
    // Ask the service to filter before paging. Keep folders navigable
    // when browsing a specific location, and check eligibility there too.
    const at: DriveAt =
      filter || space === "matching"
        ? {
            view: "search",
            query: extension ? searchText(filter, { extension, maximumBytes }) : filter,
          }
        : collection
          ? { view: "collection", collection }
          : view
            ? { view }
            : { space: space as DriveSpaceChoice, folder };
    at.cursor = cursor;
    at.browse = { sort: physical ? "name" : "default", ascending: true, ...(saving ? { filters: { type: "folder" } } : {}) };
    client.drive(at).then(
      (list) => {
        if (live) show({ key, list });
      },
      () => {
        if (live) missing(key);
      },
    );
    return () => {
      live = false;
    };
  }, [client, key, cursor, physical, filter, folder, maximumBytes, extension, collection, view, space, saving]);
  const toggle = (item: DriveItem) => {
    if (item.kind === "folder") {
      if (item.space) visit({ space: item.space, folder: item.id });
      return;
    }
    select((list) =>
      list.some((f) => f.item.id === item.id)
        ? list.filter((f) => f.item.id !== item.id)
        : list.length < limit
          ? [...list, { item, pin: false }]
          : list,
    );
  };
  const onClose = () => {
    if (!busy) props.onClose();
  };
  async function newFolder() {
    if (!to || !folderName || busy || !isValidName(folderName)) return;
    wait(true);
    fail("");
    try {
      const created = await client.driveNewFolder({ name: folderName.trim(), actor, parent: to.folder, space: to.space });
      visit({ space: to.space, folder: created.id });
    } catch {
      fail("Could not create this folder. Check its name and your access.");
    } finally {
      wait(false);
    }
  }
  async function saveHere(policy?: "new" | "replace") {
    if (!to || !save || !viewer || !ready || busy || (policy === "replace" && !canReplace)) return;
    wait(true);
    fail("");
    try {
      if (!policy) {
        const matches = await client.files({
          op: "preflight",
          ...to,
          names: [name.trim()],
          ...("text" in save ? { reviewReplacement: true as const } : {}),
        });
        const hit = matches[0];
        if (hit) {
          conflict(hit);
          return;
        }
      }
      if ("choose" in save) {
        save.choose(name.trim(), to, [here, data?.folder?.name].filter(Boolean).join(" / "));
        return;
      }
      if (!review) throw new Error();
      if ("file" in save) {
        const latest = await client.driveFile(save.file.id);
        if (!save.file.versionId || latest.item.versionId !== save.file.versionId || latest.item.name !== save.file.name) throw new Error();
        const { id } = await client.driveCopy(save.file.id, to, save.file.versionId, review.approval);
        saved(id);
      } else {
        const file = new File([save.text], name.trim(), { type: save.mime ?? "text/markdown" });
        const target = policy === "replace" && clash ? { replace: clash.id, baseVersionId: clash.versionId } : {};
        const drop = {
          ...review.approval,
          ...(save.sources ? { sources: save.sources } : {}),
          ...(policy === "replace" && clash?.audience ? { replace: clash.audience.proof } : {}),
        };
        const item = await uploadFile(client, file, { ...to, actor, ...target, drop });
        saved(item.id);
      }
    } catch {
      conflict(null);
      refresh((n) => n + 1);
      fail(
        save && "text" in save && save.sources
          ? "Couldn’t save these excerpts. Check storage, ask again for current sources and review folder access."
          : "Could not save this version. Check that you still have access and enough storage, then try again.",
      );
    } finally {
      wait(false);
    }
  }
  const here = places.find((p) => p.value === space)?.name ?? "Folder";
  const audience =
    to?.space === "private"
      ? "Only you"
      : to?.space === "workspace"
        ? personal
          ? personalReaders
          : "Workspace members and agents"
        : "Team members and workspace managers";
  const title = done ? "Saved to Files" : save ? "Save to Files" : "Choose from Files";
  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={title}
      footer={
        done ? (
          <>
            <Button onClick={onClose}>Done</Button>
            <Link className="embed-open" to={linkPath({ id: done, workspace: actor.workspace })}>
              Open in Files
            </Link>
          </>
        ) : (
          <>
            <Button disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            {"onChoose" in props ? (
              <Button variant="primary" disabled={!selected.length} onClick={() => props.onChoose(selected)}>
                {props.action ?? "Attach"} {selected.length || ""} {selected.length === 1 ? "file" : "files"}
              </Button>
            ) : clash ? (
              <>
                {canReplace && (
                  <Button disabled={!ready} loading={busy} onClick={() => void saveHere("replace")}>
                    Save new version
                  </Button>
                )}
                <Button variant="primary" disabled={busy || !ready} onClick={() => void saveHere("new")}>
                  Keep both
                </Button>
              </>
            ) : (
              <Button variant="primary" disabled={!ready} loading={busy} onClick={() => void saveHere()}>
                {save && "choose" in save ? "Review save" : "Save here"}
              </Button>
            )}
          </>
        )
      }
    >
      {done ? (
        <p className="embed-success">
          <JigCheck aria-hidden />
          <span>
            {name} · {data?.folder?.name ?? here}
          </span>
        </p>
      ) : (
        <fieldset className="embed-browser" disabled={busy}>
          {!save && (
            <PickUpload
              slots={Math.max(0, limit - selected.length)}
              accept={accept}
              onUse={(items, skipped) => {
                visit({ space: personalRoot(personal) });
                refresh((n) => n + 1);
                select((list) =>
                  [
                    ...list,
                    ...items.filter((item) => !list.some((f) => f.item.id === item.id)).map((item) => ({ item, pin: false })),
                  ].slice(0, limit),
                );
                if (skipped) fail("Some uploads changed or couldn’t be verified. Check the selected files.");
              }}
            />
          )}
          {accept && (
            <p>
              Choose one .{accept.extension} file up to {displayBytes(accept.maximumBytes)}.
            </p>
          )}
          {save && "choose" in save && (
            <p>
              From <strong>{save.product}</strong> · Choose a folder for a separate copy.
            </p>
          )}
          {save && (
            <label>
              File name
              <Input
                value={name}
                readOnly={"file" in save}
                maxLength={255}
                onChange={(e) => {
                  rename(e.target.value);
                  conflict(null);
                }}
              />
            </label>
          )}
          <div className="embed-toolbar">
            <Select aria-label="Look in" value={space} onValueChange={(nextValue) => visit({ space: nextValue as Location })}>
              {places.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Input
              type="search"
              aria-label="Find in Files"
              placeholder={save ? "Find a folder" : "Search Files"}
              value={query}
              onChange={(e) => {
                type(e.target.value);
                conflict(null);
              }}
              maxLength={160}
            />
          </div>
          <div className="embed-path">
            {filter ? (
              <span>Search results</span>
            ) : (
              <>
                <RowAction type="button" onClick={() => visit({ space })}>
                  {here}
                </RowAction>
                {data?.path
                  .filter((p) => p.id !== folder)
                  .map((p) => (
                    <RowAction key={p.id} type="button" onClick={() => visit({ space, folder: p.id })}>
                      <JigChevronRight aria-hidden size={13} />
                      {p.name}
                    </RowAction>
                  ))}
                {data?.folder && (
                  <strong>
                    <JigChevronRight aria-hidden size={13} />
                    {data.folder.name}
                  </strong>
                )}
              </>
            )}
            {save && to && (
              <RowAction type="button" className="ml-auto" onClick={() => folderLabel(folderName === null ? "" : null)}>
                <JigPlus aria-hidden /> New folder
              </RowAction>
            )}
          </div>
          {folderName !== null && (
            <div className="embed-toolbar">
              <Input aria-label="New folder name" maxLength={255} value={folderName} onChange={(e) => folderLabel(e.target.value)} />
              <Button disabled={!isValidName(folderName)} onClick={() => void newFolder()}>
                Create
              </Button>
            </div>
          )}
          {collection && !filter && <CollectionCheck collection={collection} tick={tick} compact />}
          <div className="embed-results" key={key}>
            {failed ? (
              <Button onClick={() => refresh((n) => n + 1)}>Retry loading Files</Button>
            ) : !data ? (
              <p role="status">Loading…</p>
            ) : data.items.length ? (
              data.items.map((item) => {
                const picked = selected.some((f) => f.item.id === item.id);
                const incompatible = !!accept && (!item.versionId || !fitsFilter(item.name, item.sizeBytes, accept));
                const dir = item.kind === "folder",
                  blocked = dir
                    ? !item.space
                    : !!save || incompatible || !!item.limited || item.app !== "drive" || (!picked && selected.length >= limit);
                const info = labels + "-location-" + item.id;
                const size = labels + "-size-" + item.id;
                return (
                  <div className="embed-row" key={item.id}>
                    <SymbolIcon name={dir ? "folder" : picked ? "check" : "file"} size={19} />
                    <RowAction
                      type="button"
                      disabled={blocked}
                      aria-label={(dir ? "Browse " : "Select ") + item.name}
                      aria-describedby={dir ? info : info + " " + size}
                      aria-pressed={dir ? undefined : picked}
                      onClick={() => toggle(item)}
                    >
                      <bdi>{item.name}</bdi>
                    </RowAction>
                    <small id={info}>
                      {item.limited
                        ? "Limited access"
                        : (item.parentName ??
                          (item.space === "private"
                            ? "Only me"
                            : item.space === "workspace"
                              ? personal
                                ? "My files"
                                : "Workspace"
                              : item.sharedSpace
                                ? "Shared"
                                : item.app !== "drive"
                                  ? item.app
                                  : format(item).label))}
                    </small>
                    {dir ? <JigChevronRight aria-hidden size={16} /> : <small id={size}>{displayBytes(item.sizeBytes ?? 0)}</small>}
                  </div>
                );
              })
            ) : (
              <p>
                {filter
                  ? "No matches"
                  : space === "matching"
                    ? "No matching files in this account."
                    : save
                      ? "No subfolders. Save here or create a folder."
                      : "No files here yet"}
              </p>
            )}
            {(cursor || data?.cursor) && (
              <div className="flex justify-between">
                {cursor && (
                  <Button size="sm" onClick={() => go({ ...location, cursor: undefined })}>
                    First page
                  </Button>
                )}
                {data?.cursor && (
                  <Button size="sm" onClick={() => go({ ...location, cursor: data.cursor })}>
                    Next page
                  </Button>
                )}
              </div>
            )}
          </div>
          {selected.length > 0 && (
            <div className="embed-chips">
              {limit < maxAttachments && (
                <small>
                  {selected.length} of {limit} files
                </small>
              )}
              {selected.map((f) => (
                <RowAction type="button" key={f.item.id} onClick={() => toggle(f.item)} aria-label={"Remove " + f.item.name}>
                  <span>{f.item.name}</span>
                  <JigX aria-hidden size={13} />
                </RowAction>
              ))}
            </div>
          )}
          {save && "text" in save && save.sources && (
            <p className="embed-note-scope">
              This note contains excerpts from {save.sources.length} {save.sources.length === 1 ? "file" : "files"} and links to the
              originals. People who can open the note can read the copied text even if the originals are later restricted.
            </p>
          )}
          {internal &&
            to &&
            (review ? (
              <p className="embed-access" role="status">
                <NewFileAudience result={review} workspace={viewer?.workspace.name || "Workspace"} />
              </p>
            ) : approval?.key === reviewKey ? (
              <div>
                <p role="alert">Couldn’t check who can open files here.</p>
                <Button size="sm" onClick={() => refresh((n) => n + 1)}>
                  Check again
                </Button>
              </div>
            ) : (
              <p role="status">Checking who can open files here…</p>
            ))}
          {save && !internal && to && (
            <p>
              {audience}
              {to.folder ? " and anyone who has access to this folder" : ""} can open the saved file.
            </p>
          )}
          {clash && (
            <p role="alert" className="embed-conflict" ref={notice}>
              This name is already in use. Keep both to create a separate file
              {canReplace ? " or save a new version with the existing file’s sharing settings" : ""}.
              {canReplace && clash.audience && <ExistingAudience access={clash.audience} />}
              {save &&
                "text" in save &&
                clash.matches === 1 &&
                clash.versionId &&
                !clash.audience &&
                " Couldn’t verify the sharing settings for a replacement."}
            </p>
          )}
          {error && (
            <p role="alert" ref={notice}>
              {error}
            </p>
          )}
        </fieldset>
      )}
    </Modal>
  );
}

export function ChooseFromFiles(props: PickOptions & { onClose: () => void }) {
  return <EmbeddedBrowser {...props} />;
}
export function SaveToFiles({ input, onClose }: { input: SaveInput; onClose: () => void }) {
  return <EmbeddedBrowser save={input} onClose={onClose} />;
}

export function ReviewAudience({
  rows,
  name,
  confirm,
  cancel,
  busy,
  error,
}: {
  rows: Review[];
  name: string;
  confirm: (decisions: Record<string, Resolution>) => void;
  cancel: () => void;
  busy: boolean;
  error: string | null;
}) {
  const [changes, change] = useState<Record<string, Resolution>>({});
  const ready = rows.every((row) => row.check.role !== "none" || !!changes[row.raw]);
  return (
    <Modal
      open
      onClose={() => {
        if (!busy) cancel();
      }}
      title="Check access"
      footer={
        <>
          <Button disabled={busy} onClick={cancel}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!ready} onClick={() => confirm(changes)}>
            Share and send
          </Button>
        </>
      }
    >
      <div className="embed-review">
        <p>Choose what {name} can open. A viewer can read all versions of a file. Choose a copy to share just the selected content.</p>
        {rows.map(({ item, raw, check, version }) => (
          <section key={raw}>
            <b>{item.name}</b>
            {check.role !== "none" ? (
              <p>Already has {check.role} access</p>
            ) : (
              <>
                <p>No access yet</p>
                {check.canShare ? (
                  <Select
                    disabled={busy}
                    aria-label={"Access for " + item.name}
                    value={changes[raw] ?? ""}
                    onValueChange={(nextValue) => change({ ...changes, [raw]: nextValue as Resolution })}
                  >
                    <option disabled value="">
                      Choose access…
                    </option>
                    <option value="share">View original for 7 days</option>
                    {check.canCopy && (!version || version === check.versionId) && (
                      <option value="copy">View an independent copy for 7 days</option>
                    )}
                  </Select>
                ) : (
                  <p>Only a manager can grant access. Remove the file to continue.</p>
                )}
                {changes[raw] === "copy" && <p>The copy stays in Only me after access ends.</p>}
              </>
            )}
          </section>
        ))}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

/** Keep no metadata cache for in-message files. Even when the host has
 * cached the message we must not disclose names, bytes or capabilities. */
export function FileCard({ file }: { file: FileLink }) {
  const { viewer } = useShell(),
    client = useClient();
  const [save, copy] = useState(false);
  const href = linkPath(file),
    active = viewer?.workspace.id === file.workspace;
  const [state, set] = useState<{ key: string; detail?: DriveFileDetail; access?: string }>();
  const key = JSON.stringify([viewer?.person.id, viewer?.workspace.id, href]);
  useEffect(() => {
    if (!active) return;
    let seq = 0;
    function read() {
      const current = ++seq;
      if (document.hidden) return;
      void Promise.all([client.driveFile(file.id), client.files({ op: "access", id: file.id })]).then(
        ([detail, access]) => {
          if (current !== seq) return;
          const safe =
            !detail.item.trashedAt && access.role !== "none" && (!file.version || detail.versions.some((v) => v.id === file.version));
          set(safe ? { key, detail, access: access.manager ? "Manager" : access.role } : { key });
        },
        () => {
          if (current === seq) set({ key });
        },
      );
    }
    read();
    const timer = setInterval(read, 45000);
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => {
      seq++;
      clearInterval(timer);
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", read);
    };
  }, [key, client, active, file.id, file.version]);
  const detail = active && state?.key === key ? state.detail : undefined;
  const current = detail?.item.versionId;
  const pinned = detail?.versions.find((v) => v.id === file.version);
  const live = !!current && (!file.version || file.version === current);
  return (
    <div className="embed-card">
      {detail?.item.thumbnail && live ? (
        <picture className="contents"><img decoding="async"
          loading="lazy"
          alt=""
          src={"/api/drive/files/" + encodeURIComponent(file.id) + "/thumbnail?v=" + encodeURIComponent(current ?? "")}
        /></picture>
      ) : (
        <SymbolIcon name={detail ? "file" : "lock"} size={22} />
      )}
      <span>
        <b>{detail?.item.name ?? (!active ? "Another workspace" : state?.key === key ? "Access needed" : "Checking access…")}</b>
        {detail ? (
          <small>
            {detail.item.app === "drive" ? "Files" : detail.item.app} · {format(detail.item).label} · {state?.access} ·{" "}
            {pinned ? "v" + pinned.version + (live ? " · pinned" : " · newer available") : "Latest · v" + detail.version}
          </small>
        ) : (
          <small>Admetos Files</small>
        )}
      </span>
      <Link to={href}>{detail ? "Open" : !active ? "Switch" : "Check access"}</Link>
      {detail && live && (
        <RowAction type="button" onClick={() => copy(true)}>
          Save a copy
        </RowAction>
      )}
      {save && detail && live && <SaveToFiles input={{ file: detail.item }} onClose={() => copy(false)} />}
    </div>
  );
}
