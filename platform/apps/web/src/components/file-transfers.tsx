import { RowAction } from "./actions";
import { TransferProgress, ChevronDown, ChevronUp } from "../../.apollo/build/controls";
import { FileArt, FolderArt } from "./file-art";
import { createViewChoices, FilesViewChoices } from "./file-preferences";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { type AdmetosClient, ClientError, type FilesActor } from "../client/port";
import { Button, ERROR_COPY } from "./ui";
import { useClient } from "../lib/data";
import { useShell } from "../lib/shell-context";
import { type UploadTarget, uploadFile, PrivateIdentityError } from "../lib/upload";
import { checkSources, type SourceEntry } from "../lib/file-drop";
import { entryApproval } from "../lib/folder-transfer";
import { displayBytes } from "../lib/file-format";
import { TransferRate, timeRemaining, type Sending } from "../lib/transfer-rate";
import "./file-transfers.css";

type State = "queued" | "waiting" | "sending" | "pausing" | "paused" | "failed" | "done";
type Progress = {
  key: string;
  name: string;
  folder?: true;
  size: number;
  state: State;
  sent: number;
  sending?: Sending;
  error?: string;
  expiresAt?: string;
  retry?: boolean;
  inspection?: true;
  /** Only the completed reference is retained. Resolve it again before attaching. */
  saved?: { id: string; version: string };
};
type Transfer = {
  receipt?: { id: string; revision: number; slot: number };
  file?: File;
  destination: () => Promise<UploadTarget>;
  reviewed?: boolean;
  handle?: string;
  recovered?: boolean;
  waiting?: boolean;
  stop?: AbortController;
};

/** Scope the folder map to a single upload. Never merge into a pre-existing
 * share just because it happens to have the same name. */
export function destinations(client: AdmetosClient, target: UploadTarget) {
  const dirs = new Map<string, Promise<UploadTarget>>();
  const resolve = (path: string[]): Promise<UploadTarget> => {
    if (!path.length) return Promise.resolve(target);
    const key = path.join("/");
    if (!dirs.has(key)) {
      const pending = resolve(path.slice(0, -1))
        .then(async (parent) => {
          const folder = await client.driveNewFolder({
            name: path.at(-1)!,
            parent: parent.folder,
            space: parent.space,
            actor: parent.actor,
            ...(parent.drop ? { drop: entryApproval(parent.drop, target.slots?.folders.get(key))! } : {}),
          });
          return { folder: folder.id, space: parent.space, actor: parent.actor, ...(parent.drop ? { drop: parent.drop } : {}) };
        })
        .catch((e) => {
          dirs.delete(key);
          throw e;
        });
      dirs.set(key, pending);
    }
    return dirs.get(key)!;
  };
  return resolve;
}

/** A single shell session owns this queue. Only the tray and an active
 * device picker subscribe to part progress. The Files page reloads its current directory on batched changes.
 * Dropping completed File objects promptly also releases local file handles. */
export class TransferQueue {
  private readonly rows = new Map<string, Progress>();
  private readonly jobs = new Map<string, Transfer>();
  private readonly observers = new Set<() => void>();
  private warning = "";
  private value: { rows: Progress[]; open: boolean; warning?: string } = { rows: [], open: true };
  private timer?: ReturnType<typeof setTimeout>;
  private progressTimer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private online = true;
  readonly changes = new EventTarget();
  constructor(
    private readonly client: AdmetosClient,
    private readonly actor: FilesActor,
  ) {}

  snapshot = () => this.value;
  subscribe = (observer: () => void) => {
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  };
  private publish(open = this.value.open) {
    clearTimeout(this.progressTimer);
    this.progressTimer = undefined;
    this.value = { rows: Array.from(this.rows.values(), (r) => ({ ...r })), open, ...(this.warning ? { warning: this.warning } : {}) };
    for (const observer of this.observers) observer();
  }
  private progress() {
    // Only the tray and picker need provisional byte counts. Bound the
    // updates across all six possible network requests.
    this.progressTimer ??= setTimeout(() => this.publish(), 180);
  }
  private changed() {
    if (this.timer === undefined)
      this.timer = setTimeout(() => {
        this.timer = undefined;
        this.changes.dispatchEvent(new Event("change"));
      }, 300);
  }
  hasUnfinished() {
    return this.jobs.size > 0;
  }
  toggle() {
    this.publish(!this.value.open);
  }
  add(sources: SourceEntry[], target: UploadTarget): string[] {
    if (this.closed) return [];
    const keys: string[] = [];
    const dirs = destinations(this.client, { ...target, actor: this.actor });
    for (const { file, path } of sources) {
      const key = crypto.randomUUID();
      keys.push(key);
      this.rows.set(key, {
        key,
        state: "queued",
        name: file?.name ?? path.at(-1)!,
        size: file?.size ?? 0,
        ...(!file ? { folder: true as const } : {}),
        sent: 0,
      });
      const destination = async () => {
        const at = await dirs(path);
        return file && at.drop?.tree ? { ...at, drop: entryApproval(at.drop, target.slots?.files.get(file))! } : at;
      };
      const slot = file ? target.slots?.files.get(file) : target.slots?.folders.get(path.join("/"));
      const tree = target.drop?.tree;
      this.jobs.set(key, {
        file,
        destination,
        reviewed: !!target.drop,
        ...(tree && slot !== undefined ? { receipt: { id: tree.id, revision: tree.revision, slot } } : {}),
      });
    }
    this.pump(true);
    return keys;
  }
  resume(file: File, handle: string) {
    if (this.closed) return false;
    const key = crypto.randomUUID();
    this.rows.set(key, { key, name: file.name, size: file.size, state: "queued", sent: 0 });
    // The existing handle fixes the destination. A stale recovered job must
    // never fall back to beginning an unrelated upload at the workspace root.
    this.jobs.set(key, { file, handle, recovered: true, destination: async () => ({ folder: null, actor: this.actor }) });
    this.pump(true);
    return true;
  }
  private cancel(key: string) {
    const job = this.jobs.get(key);
    job?.stop?.abort();
    if (job?.handle) void this.client.driveAbortUpload(job.handle).catch(() => undefined);
    this.jobs.delete(key);
    this.rows.delete(key);
  }
  /** A network interruption drains in-flight parts. On reconnect only
   * network-paused jobs resume, using the original ticket or start intent.
   * A user pause remains a pause through any number of network changes. */
  connection(online: boolean) {
    if (this.closed || online === this.online) return;
    this.online = online;
    for (const row of this.rows.values()) {
      if (online && row.state === "waiting") row.state = "queued";
      if (!online && row.state === "sending") {
        const job = this.jobs.get(row.key);
        if (job?.file && job.stop) {
          job.waiting = true;
          row.state = "pausing";
          job.stop.abort();
        }
      }
    }
    this.pump();
  }
  private pump(open = this.value.open) {
    if (this.closed) return;
    if (!this.online) {
      for (const row of this.rows.values()) if (row.state === "queued") row.state = "waiting";
      this.publish(open);
      return;
    }
    // Two files in parallel, up to three parts per file.
    const all = Array.from(this.rows.values());
    const free = 2 - all.filter((r) => r.state === "sending" || r.state === "pausing").length;
    for (const row of all.filter((r) => r.state === "queued").slice(0, free)) {
      const job = this.jobs.get(row.key)!;
      job.waiting = false;
      row.state = "sending";
      row.error = undefined;
      delete row.sending;
      const rate = new TransferRate();
      const stop = (job.stop = new AbortController());
      void job
        .destination()
        .then((destination) => {
          if (!job.file) return;
          stop.signal.throwIfAborted();
          return uploadFile(this.client, job.file, destination, {
            handle: job.handle,
            ...(!job.recovered &&
            !destination.replace &&
            !destination.sync &&
            !destination.product &&
            !destination.checkoutToken &&
            job.file.type !== "application/x-age"
              ? { startIntent: row.key }
              : {}),
            retainPaused: () => !this.closed && this.jobs.get(row.key) === job,
            onExpiry: (expiresAt) => {
              row.expiresAt = expiresAt;
            },
            signal: stop.signal,
            onHandle: (h) => {
              job.handle = h;
              this.changed();
            },
            onSending: (confirmed, inFlight) => {
              if (row.state !== "sending" || this.closed || this.jobs.get(row.key) !== job) return;
              row.sending = rate.update(Math.min(row.size, confirmed + inFlight));
              this.progress();
            },
            onProgress: (sent) => {
              // A late success while pausing still counts. The old worker
              // drains before a retry can start. Ignore removed jobs only.
              if (!this.closed && this.jobs.get(row.key) === job) {
                row.sent = sent;
                this.publish();
              }
            },
          });
        })
        .then((result) => {
          if (result?.versionId) row.saved = { id: result.id, version: result.versionId };
          row.state = "done";
          row.sent = row.size;
          this.jobs.delete(row.key);
        })
        .catch((e: unknown) => {
          if (stop.signal.aborted) {
            row.state = job.waiting ? (this.online ? "queued" : "waiting") : "paused";
            return;
          }
          row.state = "failed";
          row.error =
            e instanceof PrivateIdentityError
              ? "This looks like a private age key. Keep it outside Files."
              : job.reviewed && e instanceof ClientError && e.code === "conflict"
                ? "The file, sharing or destination changed. Choose, drop or paste it again to review."
                : e instanceof ClientError
                  ? ERROR_COPY[e.code]
                  : "Upload failed. Try again.";
          if (e instanceof ClientError && e.code === "inspection_held") {
            // Storage owns the sealed reservation now. Clear the local File
            // and never cancel it by dismissing the tray or closing the tab.
            row.retry = false;
            row.inspection = true;
            this.jobs.delete(row.key);
          } else if (e instanceof PrivateIdentityError || (e instanceof ClientError && e.code === "blocked")) {
            row.retry = false;
          } else if (e instanceof ClientError && ["not_found", "conflict"].includes(e.code)) {
            if (job.handle || job.recovered || (job.reviewed && e.code === "conflict")) {
              // Never restart a retired ticket as a fresh upload without
              // the user's explicit selection and a new audience check.
              if (!(job.reviewed && e.code === "conflict"))
                row.error = "This transfer changed or expired. Review unfinished uploads in Storage or select the file again.";
              row.retry = false;
            }
          }
        })
        .finally(() => {
          if (!this.rows.has(row.key)) return;
          delete row.sending;
          job.stop = undefined;
          this.changed();
          this.pump();
        });
    }
    this.publish(open);
  }
  pause(key: string) {
    this.hold(key);
    this.publish();
  }
  private hold(key: string) {
    const row = this.rows.get(key);
    const job = this.jobs.get(key);
    if (job && row?.state === "pausing") job.waiting = false;
    if (row?.state === "queued" || row?.state === "waiting") row.state = "paused";
    if (row?.state === "sending") {
      row.state = "pausing";
      this.jobs.get(key)?.stop?.abort();
    }
  }
  pauseAll() {
    for (const key of this.jobs.keys()) this.hold(key);
    this.publish();
  }
  resumeAll() {
    for (const row of this.rows.values()) if (row.state === "paused") row.state = "queued";
    this.pump();
  }
  retryAll() {
    for (const row of this.rows.values()) if (row.state === "failed" && row.retry !== false) row.state = "queued";
    this.pump();
  }
  retry(key: string) {
    const row = this.rows.get(key);
    if ((row?.state !== "failed" && row?.state !== "paused") || row.retry === false) return;
    row.state = "queued";
    this.pump();
  }
  private dismissEntries(keys: Iterable<string>) {
    const groups = new Map<string, { id: string; revision: number; files: number[]; empty: number[] }>();
    for (const key of keys) {
      const job = this.jobs.get(key);
      if (!job?.receipt || job.handle) continue;
      const { id, revision, slot } = job.receipt;
      const groupKey = id + "/" + revision;
      const group = groups.get(groupKey) ?? { id, revision, files: [], empty: [] };
      (job.file ? group.files : group.empty).push(slot);
      groups.set(groupKey, group);
    }
    for (const group of groups.values()) {
      void this.client.files({ op: "cancelFolderEntries", ...group }).then(
        () => {
          if (!this.closed) this.changed();
        },
        () => {
          if (!this.closed) {
            this.warning = "Canceled here. Check unfinished folders in Storage before resuming on another device.";
            this.publish(true);
          }
        },
      );
    }
  }
  clearWarning() {
    this.warning = "";
    this.publish();
  }
  remove(key: string) {
    this.dismissEntries([key]);
    this.cancel(key);
    this.changed();
    this.pump();
  }
  clear(keys?: ReadonlySet<string>) {
    for (const row of this.rows.values()) if (row.state === "done" && (!keys || keys.has(row.key))) this.rows.delete(row.key);
    this.publish();
  }
  clearChecks() {
    let changed = false;
    for (const row of this.rows.values()) if (row.inspection) {
      this.rows.delete(row.key);
      changed = true;
    }
    if (changed) this.publish();
  }
  cancelAll(keys: readonly string[] = [...this.jobs.keys()]) {
    const pending = keys.filter((key) => this.jobs.has(key));
    this.dismissEntries(pending);
    for (const key of pending) this.cancel(key);
    this.pump();
    this.changed();
  }
  activate() {
    this.closed = false;
  }
  dispose() {
    this.closed = true;
    this.warning = "";
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    for (const key of this.jobs.keys()) this.cancel(key);
    this.rows.clear();
    this.publish();
  }
}

const TransferContext = createContext<TransferQueue | null>(null);
export const useTransferQueue = () => useContext(TransferContext);

// A host with sticky controls can reserve space for this same queue.
// Unmounting the host puts the transfer controls back in the shell.
const SlotContext = createContext<((node: HTMLDivElement | null) => void) | null>(null);
export function InlineTransfers() {
  const mount = useContext(SlotContext);
  return mount ? <div className="files-transfer-slot" ref={mount} /> : null;
}

export function FileTransferProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  const { viewer } = useShell();
  const person = viewer?.person.id,
    workspace = viewer?.workspace.id;
  const [slot, mount] = useState<HTMLDivElement | null>(null);
  const viewChoices = useMemo(createViewChoices, [client, person, workspace]);
  const queue = useMemo(() => (person && workspace ? new TransferQueue(client, { person, workspace }) : null), [client, person, workspace]);
  useEffect(() => {
    if (!queue) return;
    queue.activate();
    const network = () => queue.connection(navigator.onLine);
    network();
    window.addEventListener("online", network);
    window.addEventListener("offline", network);
    const leave = (e: BeforeUnloadEvent) => {
      if (queue.hasUnfinished()) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("beforeunload", leave);
      window.removeEventListener("online", network);
      window.removeEventListener("offline", network);
      queue.dispose();
    };
  }, [queue]);
  return (
    <TransferContext.Provider value={queue}>
      <FilesViewChoices.Provider value={viewChoices}>
        <SlotContext.Provider value={mount}>{children}</SlotContext.Provider>
      </FilesViewChoices.Provider>
      {queue && (slot ? createPortal(<Uploads queue={queue} />, slot) : <Uploads queue={queue} />)}
    </TransferContext.Provider>
  );
}

const noTransferSubscription = () => () => undefined;
const noTransferQueue = () => false;
export function useUploads(refresh: () => void, onError: (message: string) => void, maxFileBytes?: number) {
  const queue = useContext(TransferContext);
  const reload = useRef(refresh);
  reload.current = refresh;
  useEffect(() => {
    if (!queue) return;
    const changed = () => reload.current();
    queue.changes.addEventListener("change", changed);
    return () => queue.changes.removeEventListener("change", changed);
  }, [queue]);
  const available = useSyncExternalStore(
    queue?.subscribe ?? noTransferSubscription,
    () => !!queue && !queue.hasUnfinished(),
    noTransferQueue,
  );
  return {
    available,
    resume: (file: File, handle: string) => queue?.resume(file, handle) ?? false,
    add(sources: SourceEntry[], target: UploadTarget) {
      if (!queue) {
        onError("Open a workspace before uploading files.");
        return;
      }
      try {
        checkSources(sources);
      } catch (e) {
        onError((e as Error).message);
        return;
      }
      const selected = sources.filter((s) => !s.file || !maxFileBytes || s.file.size <= maxFileBytes);
      const skipped = sources.length - selected.length;
      if (skipped)
        onError(skipped + (skipped === 1 ? " file exceeds" : " files exceed") + " the " + displayBytes(maxFileBytes!) + " file limit.");
      if (selected.length) queue.add(selected, target);
    },
  };
}

function Meter({ row }: { row: Progress }) {
  const { name, size, sent, sending } = row;
  const [expired, setExpired] = useState<number>();
  useEffect(() => {
    if (!sending) return;
    const timer = setTimeout(() => setExpired(sending.at), Math.max(0, 15000 + sending.at - performance.now()));
    return () => clearTimeout(timer);
  }, [sending]);
  const through = Math.max(sent, sending?.bytes ?? 0);
  const speed = sending && expired !== sending.at && performance.now() - sending.at < 15000 ? sending.rate : 0;
  const held = displayBytes(sent) + " of " + displayBytes(size) + " confirmed";
  return (
    <>
      <div className="files-transfer-line" title={held}>
        <span aria-hidden style={{ width: (100 * through) / Math.max(1, size) + "%" }} />
        <progress aria-label={name} aria-valuetext={held} value={sent} max={Math.max(1, size)} />
      </div>
      <small className="files-transfer-speed">
        <span className="apollo-progress" data-orbit-bencho="upload-dropzone" aria-hidden="true">
          <TransferProgress value={Math.min(100, through / Math.max(1, size) * 100)} />
        </span>{" "}
        {sent >= size && sending
          ? "Saving…"
          : through >= size && sending
            ? "Waiting for confirmation…"
            : speed > 0
              ? displayBytes(speed) + "/s · " + timeRemaining(size - through, speed)
              : expired !== undefined && expired === sending?.at
                ? "Waiting for progress…"
                : sending
                  ? "Sending…"
                  : "Preparing…"}
      </small>
    </>
  );
}

function BatchActions({ queue, items }: { queue: TransferQueue; items: Progress[] }) {
  const [confirm, request] = useState<Set<string>>();
  const cancel = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  function dismiss() {
    returnFocus.current = true;
    request(undefined);
  }
  useEffect(() => {
    // React can reuse an action button across both states. Do not rely
    // on autoFocus, which only runs when a new element mounts.
    if (confirm) keep.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      cancel.current?.focus();
    }
  }, [confirm]);
  const active = items.filter((row) => row.state !== "done" && !row.inspection);
  const pending = confirm && active.filter((row) => confirm.has(row.key));
  const hold = active.some((row) => ["queued", "waiting", "sending"].includes(row.state));
  const resume = active.some((row) => row.state === "paused");
  const retry = active.some((row) => row.state === "failed" && row.retry !== false);
  if (pending?.length)
    return (
      <div
        className="files-transfer-actions"
        role="group"
        aria-label="Cancel uploads"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            e.preventDefault();
            dismiss();
          }
        }}
      >
        <span>Cancel {pending.length === 1 ? "this upload" : pending.length + " uploads"}? Completed files will stay in Files.</span>
        <Button size="sm" ref={keep} onClick={dismiss}>
          Keep uploads
        </Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            queue.cancelAll(pending.map((r) => r.key));
            request(undefined);
          }}
        >
          Confirm cancellation
        </Button>
      </div>
    );
  if (active.length < 2) return null;
  return (
    <div className="files-transfer-actions" role="group" aria-label="Manage uploads">
      {hold && (
        <Button size="sm" variant="ghost" onClick={() => queue.pauseAll()}>
          Pause all
        </Button>
      )}
      {resume && (
        <Button size="sm" variant="ghost" onClick={() => queue.resumeAll()}>
          Resume all
        </Button>
      )}
      {retry && (
        <Button size="sm" variant="ghost" onClick={() => queue.retryAll()}>
          Retry failed
        </Button>
      )}
      <Button size="sm" variant="ghost" ref={cancel} onClick={() => request(new Set(active.map((r) => r.key)))}>
        Cancel all
      </Button>
    </div>
  );
}

function Uploads({ queue }: { queue: TransferQueue }) {
  const u = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  const [count, setCount] = useState(8);
  const done = u.rows.filter((r) => r.state === "done").length;
  const failed = u.rows.filter((r) => r.state === "failed" && !r.inspection).length;
  const held = u.rows.filter((r) => r.inspection).length;
  if (!u.rows.length && !u.warning) return null;
  const folders = u.rows.some((row) => row.folder);
  const order = { failed: 0, sending: 1, pausing: 1, paused: 2, waiting: 3, queued: 4, done: 5 };
  const waiting = u.rows.filter((r) => r.state === "waiting").length;
  const rows = [...u.rows].sort((a, b) => order[a.state] - order[b.state]);
  return (
    <aside className="files-transfers" aria-label="Uploads">
      {u.warning && (
        <div className="files-transfer-heading">
          <span role="alert">{u.warning}</span>
          <Button size="sm" onClick={() => queue.clearWarning()}>
            Dismiss
          </Button>
        </div>
      )}
      {!!u.rows.length && (
        <div className="files-transfer-heading">
          <RowAction type="button" onClick={() => queue.toggle()} aria-expanded={u.open}>
            <span role="status">
              {held === u.rows.length
                ? held === 1 ? "Safety check needed" : held + " safety checks needed"
                : done === u.rows.length
                ? done + (folders ? (done === 1 ? " item added" : " items added") : done === 1 ? " file uploaded" : " files uploaded")
                : done + " of " + u.rows.length + " uploaded"}
              {failed > 0 ? " · " + failed + " failed" : ""}
              {held > 0 && held < u.rows.length ? " · " + held + " awaiting a check" : ""}
              {waiting > 0 ? " · Offline" : ""}
            </span>
            {u.open ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </RowAction>
          {done > 0 && (
            <Button size="sm" variant="ghost" onClick={() => queue.clear()}>
              Clear
            </Button>
          )}
        </div>
      )}
      {u.open && <BatchActions queue={queue} items={u.rows} />}
      {u.open && !!u.rows.length && (
        <ul>
          {rows.slice(0, count).map((row) => (
            <li key={row.key}>
              {row.folder ? <FolderArt /> : <FileArt name={row.name} />}
              <div>
                <div className="truncate" title={row.name}>
                  {row.name}
                </div>
                {row.state === "waiting" ? (
                  <small>Resumes when online</small>
                ) : row.state === "failed" ? (
                  row.inspection ? (
                    <small>
                      All parts arrived.{" "}
                      <Link to="/files?view=storage">Review safety check</Link>
                    </small>
                  ) : <span role="alert">{row.error}</span>
                ) : (
                  <small>
                    {row.folder
                      ? row.state === "done"
                        ? "Folder created"
                        : row.state === "paused"
                          ? "Paused"
                          : "Creating folder…"
                      : row.state === "queued"
                        ? "Queued"
                        : row.state === "pausing"
                          ? "Pausing…"
                          : row.state === "paused"
                            ? "Paused · " + displayBytes(row.sent) + " of " + displayBytes(row.size)
                            : row.state === "done"
                              ? "Uploaded · " + displayBytes(row.size)
                              : displayBytes(row.sent) + " of " + displayBytes(row.size) + " confirmed"}
                  </small>
                )}
                {!row.folder && (row.state === "waiting" || row.state === "paused" || (row.state === "failed" && row.retry !== false)) && (
                  <small className="files-transfer-left">
                    {row.size > 0 && row.sent >= row.size
                      ? "Ready to finish saving"
                      : displayBytes(Math.max(0, row.size - row.sent)) + " remaining"}
                    {row.expiresAt && <time dateTime={row.expiresAt}>Expires {new Date(row.expiresAt).toLocaleString()}</time>}
                  </small>
                )}
                {row.state === "sending" && !row.folder && <Meter row={row} />}
              </div>
              {(row.state === "queued" || row.state === "waiting" || row.state === "sending") && (
                <Button size="sm" onClick={() => queue.pause(row.key)}>
                  Pause
                </Button>
              )}
              {row.state === "paused" && (
                <Button size="sm" onClick={() => queue.retry(row.key)}>
                  Resume
                </Button>
              )}
              {row.state === "failed" && row.retry !== false && (
                <Button size="sm" onClick={() => queue.retry(row.key)}>
                  Retry
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => queue.remove(row.key)}>
                {row.state === "done" || row.state === "failed" ? "Dismiss" : "Cancel"}
              </Button>
            </li>
          ))}
          {rows.length > count && (
            <li>
              <Button variant="ghost" onClick={() => setCount(count + 20)}>
                Show more
              </Button>
            </li>
          )}
        </ul>
      )}
    </aside>
  );
}
