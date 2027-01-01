import { Folder as JigFolder, Search as JigSearch } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { downloadLocal, needsInlineMedia } from "./local-media";
import { useClient } from "../../lib/data";
import { planUnpack, unpack, type ArchiveDestination, type UnpackPlan } from "./unpack";
import { Button, CheckField, InputField, Modal, Select } from "../../components/ui";
import { displayBytes } from "./formats";
import { browseArchive } from "./browse-archive";
import { archiveNotice, transferableMember, type BrowsableArchive as Archive } from "./archive";
import SaveArchiveMember from "./archive-save";
import type { DriveItem } from "../../client/types";
import { accessLost } from "./read-access";
import { checkArchive } from "./archive-access";
import { archiveDirectory, top, pageSize, type Place, type Sort, type EntryRow } from "./archive-directory";
import { GridFormat } from "./tiles";
import "./archive-view.css";

type Level = { archive: Archive; name: string; back: Place; restore: string; selection: ReadonlySet<string> };
type Member = { entry: EntryRow; bytes: ArrayBuffer };
type Action = "preview" | "download" | "save";
export function ArchiveView({
  archive: root,
  offline,
  origin,
  expired,
  save,
  name: original,
  destination,
  preview,
}: {
  archive: Archive;
  offline?: import("../../lib/offline-files").OfflineFiles;
  origin?: { item: DriveItem; folderToken?: string };
  expired: () => void;
  save?: (file: File) => void;
  name: string;
  destination?: ArchiveDestination;
  preview: (name: string, data: ArrayBuffer) => ReactNode;
}) {
  const client = useClient();
  const entryIds = useId();
  const authorize = async (copy: boolean, signal: AbortSignal) => {
    if (origin) await checkArchive(client, origin.item, copy, origin.folderToken, signal);
    signal.throwIfAborted();
  };
  const [plan, setPlan] = useState<UnpackPlan>();
  const [largePath, transferOne] = useState<string>();
  const [count, setCount] = useState(0);
  const [stack, update] = useState<Level[]>([]);
  const readers = useRef(new Set<Archive>());
  const life = useRef<AbortController | undefined>(undefined);
  const transfer = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const task = new AbortController();
    life.current = task;
    const openReaders = readers.current;
    return () => {
      task.abort();
      transfer.current?.abort();
      for (const reader of openReaders) void reader.close().catch(() => undefined);
      openReaders.clear();
    };
  }, []);
  const level = stack.at(-1),
    archive = level?.archive ?? root,
    name = level?.name ?? original,
    label = archive.label ?? "ZIP";
  const [place, browse] = useState(top);
  const { at, query, sort, page } = place;
  const [selected, pick] = useState<ReadonlySet<string>>(new Set());
  const [member, open] = useState<Member>();
  const [busy, hold] = useState(false);
  const [error, warn] = useState("");
  const [notice, announce] = useState("");
  const begin = () => {
    if (!life.current || life.current.signal.aborted || transfer.current) return;
    const task = new AbortController();
    transfer.current = task;
    hold(true);
    announce("");
    warn("");
    return task.signal;
  };
  const stop = () => {
    if (transfer.current) transfer.current.abort();
    else setPlan(undefined);
  };
  const finish = (signal: AbortSignal, extracting = false) => {
    if (life.current?.signal.aborted || transfer.current?.signal !== signal) return;
    transfer.current = undefined;
    if (extracting) setPlan(undefined);
    if (signal.aborted) announce(extracting ? "Extraction stopped. No files were added." : "Reading stopped.");
    hold(false);
  };
  const [restore, focus] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const directory = useMemo(() => archiveDirectory(archive, place, stack.length), [archive, place, stack.length]);
  const readable = directory.filter((row) => row.canPreview && !row.nested);
  const within = member ? readable.findIndex((row) => row.path === member.entry.path) : -1;
  const prev = within > 0 ? readable[within - 1] : undefined;
  const next = within >= 0 ? readable[within + 1] : undefined;
  const start = page * pageSize;
  const visible = directory.slice(start, start + pageSize);
  const go = (where: Partial<Place>) => {
    announce("");
    browse({ ...place, page: 0, ...where });
    list.current?.scrollTo(0, 0);
    warn("");
  };
  useEffect(() => {
    // Next or Previous may become disabled when landing on an end item.
    // Keep focus in the archive so Escape backs out of the member first.
    if (member || (level && !restore && !at)) backButton.current?.focus({ preventScroll: true });
  }, [member, level, restore, at]);
  useEffect(() => {
    if (!restore || !list.current || member) return;
    const opener = Array.from(list.current.querySelectorAll<HTMLButtonElement>("button[data-archive-path]")).find(
      (el) => el.dataset.archivePath === restore,
    );
    opener?.focus();
    opener?.scrollIntoView({ block: "nearest" });
    focus(undefined);
  }, [restore, member, place]);
  const back = () => {
    if (busy) return;
    warn("");
    if (member) {
      const path = member.entry.path;
      const index = directory.findIndex((row) => row.path === path);
      if (index >= 0) browse({ ...place, page: Math.floor(index / pageSize) });
      open(undefined);
      focus(path);
      return;
    }
    if (at) {
      const parent = at.slice(0, at.lastIndexOf("/", at.length - 2) + 1);
      const where = { ...place, at: parent, query: "", page: 0 };
      const index = archiveDirectory(archive, where, stack.length).findIndex((row) => row.path === at);
      go({ ...where, page: Math.max(0, Math.floor(index / pageSize)) });
      focus(at);
      return;
    }
    if (!level) return;
    readers.current.delete(archive);
    void archive.close().catch(() => undefined);
    update(stack.slice(0, -1));
    pick(level.selection);
    browse(level.back);
    focus(level.restore);
  };
  const select = (path: string) => {
    const changed = new Set(selected);
    if (changed.has(path)) changed.delete(path);
    else changed.add(path);
    pick(changed);
    warn("");
  };
  const read = async (row: EntryRow, action: Action) => {
    if (busy || row.issue || row.folder || (action === "preview" && !row.canPreview)) return;
    const signal = begin();
    if (!signal) return;
    try {
      // A direct ranged member read checks the grant on every request.
      // Recheck before using a buffered member or opening a nested ZIP.
      const cached = member?.entry.path === row.path ? member.bytes : undefined;
      if (cached || !archive.ranged || action === "save") await authorize(action === "save", signal);
      const bytes = cached ?? (await archive.read(row.path, undefined, signal)).buffer;
      signal.throwIfAborted();
      if (action === "preview") {
        if (row.nested) {
          const retained = (root.retained ?? 0) + stack.reduce((n, s) => n + (s.archive.retained ?? 0), 0);
          const child = await browseArchive(row.name, bytes, signal, retained, offline);
          if (signal.aborted) {
            await child.close();
            return;
          }
          readers.current.add(child);
          update([...stack, { archive: child, name: row.name, back: place, restore: row.path, selection: selected }]);
          pick(new Set());
          browse(top);
          list.current?.scrollTo(0, 0);
          return;
        }
        open({ entry: row, bytes });
        return;
      }
      if (action === "save") save?.(new File([bytes], row.name, { type: "application/octet-stream" }));
      else {
        const inline = await needsInlineMedia(!!offline);
        signal.throwIfAborted();
        downloadLocal(bytes, row.name, inline);
      }
    } catch (error) {
      if (!signal.aborted && accessLost(error)) expired();
      else if (!signal.aborted)
        warn(archiveNotice(error) ?? "This entry could not be read or verified. Download the original archive to continue.");
    } finally {
      finish(signal);
    }
  };
  const inspect = () => {
    announce("");
    warn("");
    setCount(0);
    try {
      setPlan(planUnpack(archive, name, selected.size ? selected : undefined));
    } catch (e) {
      warn(e instanceof Error ? e.message : "Cannot extract this archive.");
    }
  };
  const extract = async () => {
    if (!destination || !plan || busy) return;
    const signal = begin();
    if (!signal) return;
    try {
      await authorize(true, signal);
      const usage = await client.driveUsage();
      signal.throwIfAborted();
      const used = usage.bytes + (usage.reservedBytes ?? 0);
      if (usage.writesHeld && used + plan.bytes > (usage.freeBytes ?? 0)) {
        warn("Uploads are paused. Check workspace billing before extracting files.");
        return;
      }
      if (usage.quota - used < plan.bytes) {
        warn("There isn’t enough storage to extract this archive. Free up space or save individual files.");
        return;
      }
      const entries = await unpack(archive, plan, setCount, signal);
      await authorize(true, signal);
      if (!signal.aborted) destination.save(entries);
    } catch (error) {
      if (!signal.aborted && accessLost(error)) expired();
      else if (!signal.aborted)
        warn("Couldn’t prepare the folder. No files were added. Download the original archive or save individual files.");
    } finally {
      finish(signal, true);
    }
  };
  const message = notice ? (
    <p className="files-notice" role="status">
      {notice}
    </p>
  ) : (
    error && (
      <p role="alert" className="files-warning">
        {error}
      </p>
    )
  );
  if (member) {
    const { entry } = member;
    return (
      <div
        className="files-reader files-zip"
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          if (
            e.key === "Escape" &&
            !busy &&
            !(e.target as Element).closest("input,textarea,select,audio,video,[contenteditable=true]") &&
            !document.fullscreenElement
          ) {
            e.preventDefault();
            e.stopPropagation();
            back();
          }
        }}
      >
        <div className="files-zip-bar">
          <Button ref={backButton} size="sm" variant="ghost" onClick={back} disabled={busy}>
            ‹ Back to {label}
          </Button>
          <strong dir="auto" title={entry.path}>
            {entry.name}
          </strong>
          {readable.length > 1 && (
            <div className="files-zip-actions">
              <Button size="sm" aria-label="Previous entry" disabled={busy || !prev} onClick={() => prev && void read(prev, "preview")}>
                ‹
              </Button>
              <span className="tabular">
                {within + 1} / {readable.length}
              </span>
              <Button size="sm" aria-label="Next entry" disabled={busy || !next} onClick={() => next && void read(next, "preview")}>
                ›
              </Button>
            </div>
          )}
          <div className="files-zip-actions">
            {busy && (
              <Button size="sm" onClick={stop}>
                Stop reading
              </Button>
            )}
            <Button size="sm" disabled={busy} onClick={() => void read(entry, "download")}>
              Download
            </Button>
            {save && (
              <Button size="sm" disabled={busy} onClick={() => void read(entry, "save")}>
                Save to Files
              </Button>
            )}
          </div>
        </div>
        {message}
        <div key={entry.path} className="files-zip-content" aria-label={"Preview of " + entry.name} role="region" aria-busy={busy}>
          {preview(entry.name, member.bytes)}
        </div>
      </div>
    );
  }
  return (
    <div className="files-reader files-zip">
      {largePath && origin && destination?.member && !origin.folderToken && archive === root && save && (
        <SaveArchiveMember
          key={largePath}
          source={{ archive, item: origin.item, path: largePath }}
          target={destination.member}
          close={() => {
            focus(largePath);
            transferOne(undefined);
          }}
          expired={expired}
        />
      )}
      {plan && (
        <Modal
          title={selected.size ? "Extract selected items?" : "Extract all files?"}
          open
          onClose={stop}
          footer={
            <>
              <Button onClick={stop}>{busy ? "Stop extraction" : "Cancel"}</Button>
              <Button variant="primary" loading={busy} onClick={() => void extract()}>
                Extract files
              </Button>
            </>
          }
        >
          <p>
            Create <strong className="break-words">{plan.folder}</strong> in {destination?.label} and upload its contents. The original{" "}
            {label}
            stays in place.
          </p>
          <p className="mt-3 text-muted-foreground" role="status">
            {busy
              ? "Preparing " + count + " of " + plan.files.length
              : plan.files.length +
                (plan.files.length === 1 ? " file" : " files") +
                " · " +
                plan.empty.length +
                (plan.empty.length === 1 ? " empty folder" : " empty folders") +
                " · " +
                displayBytes(plan.bytes)}
          </p>
          <p className="mt-2 text-muted-foreground">Folder paths are preserved. Nested archives stay intact.</p>
        </Modal>
      )}
      <div className="files-zip-bar">
        {!!(level || at) && (
          <Button ref={backButton} size="sm" variant="ghost" disabled={busy} onClick={back}>
            ‹ Back
          </Button>
        )}
        <strong dir="auto" title={[original, ...stack.map((s) => s.name), at].filter(Boolean).join(" / ")}>
          {name}
          {at && " / " + at.slice(0, -1)}
        </strong>
        <label className="files-zip-search">
          <JigSearch aria-hidden size={15} />
          <InputField
            type="search"
            aria-label={"Search in " + label}
            placeholder={"Search in " + label}
            value={query}
            maxLength={200}
            disabled={busy}
            onChange={(e) => go({ query: e.target.value })}
          />
        </label>
        <Select
          aria-label={label === "Attachments" ? "Sort attachments" : "Sort archive"}
          value={sort}
          disabled={busy}
          onValueChange={(nextValue) => go({ sort: nextValue as Sort })}
        >
          <option value="name">Name A–Z</option>
          <option value="reverse">Name Z–A</option>
          <option value="largest">Largest first</option>
          <option value="smallest">Smallest first</option>
        </Select>
        {destination && archive.entries.size > 0 && (!!selected.size || (!at && !query.trim())) && (
          <div className="files-zip-actions">
            {!!selected.size && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  pick(new Set());
                  warn("");
                }}
              >
                Clear selection
              </Button>
            )}
            <Button size="sm" disabled={busy} onClick={inspect}>
              {selected.size ? "Extract selected (" + selected.size + ")" : "Extract all"}
            </Button>
          </div>
        )}
      </div>
      {message}
      <div className="files-zip-info">
        <span role="status">
          {busy
            ? label === "Attachments"
              ? "Reading attachment…"
              : "Reading archive…"
            : directory.length.toLocaleString() +
              (query.trim()
                ? directory.length === 1
                  ? " matching item"
                  : " matching items"
                : directory.length === 1
                  ? " item"
                  : " items")}
        </span>
        {busy && !plan && (
          <Button size="sm" onClick={stop}>
            Stop reading
          </Button>
        )}
        {archive.ranged && !busy && <span>Loading in parts · Only selected files are extracted</span>}
        {archive.duplicates.size > 0 && <span>This {label} contains duplicate paths. Only unique items can be opened.</span>}
        {directory.length > pageSize && (
          <div className="files-zip-actions">
            <Button size="sm" disabled={busy || page === 0} onClick={() => go({ page: page - 1 })}>
              Previous
            </Button>
            <span>
              {page + 1} of {Math.ceil(directory.length / pageSize)}
            </span>
            <Button size="sm" disabled={busy || start + pageSize >= directory.length} onClick={() => go({ page: page + 1 })}>
              Next
            </Button>
          </div>
        )}
      </div>
      <div className="files-reader-body" ref={list}>
        <ul className="files-archive">
          {visible.map((row, index) => {
            const entryId = entryIds + "-" + index;
            const { path, relative, type, issue, folder, canPreview, why, size } = row;
            const canStream =
              save &&
              destination?.member &&
              origin &&
              !origin.folderToken &&
              !offline &&
              archive === root &&
              archive.stream &&
              transferableMember(path, archive.entries.get(path), archive.duplicates);
            const label = folder ? relative.slice(0, -1) || "/" : relative;
            const info = (
              <>
                {folder ? <JigFolder aria-hidden /> : <GridFormat {...type} />}
                <bdi id={entryId} dir="auto">
                  {label}
                </bdi>
                {folder && <span aria-hidden>›</span>}
              </>
            );
            return (
              <li key={path}>
                <div className="files-zip-name">
                  {destination && (
                    <CheckField aria-label={"Select " + label}
                      disabled={busy || !!issue}
                      checked={selected.has(path)}
                      onChange={() => select(path)} />
                  )}
                  {!issue && (canPreview || folder) ? (
                    <RowAction
                      type="button"
                      disabled={busy}
                      data-archive-path={path}
                      title={folder ? "Open " + label : "Preview " + label}
                      onClick={() => (folder ? go({ at: path, query: "" }) : void read(row, "preview"))}
                    >
                      {info}
                    </RowAction>
                  ) : (
                    <span>{info}</span>
                  )}
                </div>
                {canStream ? (
                  <>
                    <small className="tabular">{displayBytes(size)}</small>
                    <div className="files-zip-actions">
                      <Button
                        size="sm"
                        aria-describedby={entryId}
                        data-archive-path={path}
                        disabled={busy}
                        onClick={() => transferOne(path)}
                      >
                        Save to Files
                      </Button>
                    </div>
                  </>
                ) : issue ? (
                  <small>{issue}</small>
                ) : (
                  !folder && (
                    <>
                      {why && <small>{why}</small>}
                      <small className="tabular">{displayBytes(size)}</small>
                      <div className="files-zip-actions">
                        <Button size="sm" aria-describedby={entryId} disabled={busy} onClick={() => void read(row, "download")}>
                          Download
                        </Button>
                        {save && (
                          <Button size="sm" aria-describedby={entryId} disabled={busy} onClick={() => void read(row, "save")}>
                            Save to Files
                          </Button>
                        )}
                      </div>
                    </>
                  )
                )}
              </li>
            );
          })}
        </ul>
        {!directory.length && (
          <p className="files-message">
            {label === "Attachments"
              ? "No matching attachments."
              : query.trim()
                ? "No matching files or folders in this " + label + "."
                : "This archive folder is empty."}
          </p>
        )}
      </div>
    </div>
  );
}
