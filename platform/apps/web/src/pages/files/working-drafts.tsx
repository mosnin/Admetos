import { FileText as JigFileText } from "@orbit/core/icons";
import { InlineAction, RowAction } from "../../components/actions";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DraftSummary, FilesDraft, UnavailableDraft } from "@admetos/contracts";
import { Button, Modal } from "../../components/ui";
import { ClientError } from "../../client/port";
import type { DrivePlace } from "../../client/types";
import { useOnline, useClient, useResource } from "../../lib/data";
import type { UploadTarget } from "../../lib/upload";
import { useShell } from "../../shell";
import { stamp } from "../../lib/format";
import { type Draft, defaults } from "./draft";
import { displayBytes } from "./formats";

const newKey = () => "drf_" + crypto.randomUUID().replaceAll("-", "");
type State = "waiting" | "writing" | "ready" | "error" | "conflict" | "offline" | "full";
export function useWorkingDraft(draft: Draft, target: UploadTarget, name: string, serialize: () => string, dirty: boolean, busy: boolean) {
  const client = useClient(),
    online = useOnline(),
    { viewer } = useShell();
  const [status, show] = useState<State>(draft.recovery ? "ready" : "waiting");
  const [key] = useState(() => draft.recovery?.id ?? newKey());
  const active = useRef(key);
  const revision = useRef(draft.recovery?.revision ?? 0);
  const savedValue = useRef(draft.recovery ? { name, serialize } : undefined);
  const serial = useRef(Promise.resolve(true));
  const stopped = useRef(false),
    generation = useRef(0);
  const person = viewer?.person.id, workspace = viewer?.workspace.id;
  const write = useCallback(
    (explicit = false) => {
      const n = ++generation.current;
      async function next() {
        if (stopped.current || (!explicit && n !== generation.current)) return false;
        if (!person || !workspace || !online) {
          show("offline");
          return false;
        }
        show("writing");
        try {
          const source =
            draft.recovery?.source ??
            draft.derived ??
            (draft.item?.versionId ? { file: draft.item.id, version: draft.item.versionId } : undefined);
          const metadata: FilesDraft = {
            id: active.current,
            revision: revision.current,
            name,
            mode: draft.mode,
            ...(draft.deck ? { editor: "slides" as const } : {}),
            ...(draft.writer ? { editor: "writer" as const } : {}),
            ...(draft.book ? { editor: "workbook" as const } : {}),
            space: target.space ?? "workspace",
            folder: target.folder,
            source,
            imported: draft.imported,
          };
          const saved = await client.files({ op: "saveDraft", actor: {person,workspace}, draft: metadata, text: serialize() });
          revision.current = saved.revision;
          savedValue.current = { name, serialize };
          if (n === generation.current) show("ready");
          return true;
        } catch (e) {
          if (n === generation.current) show(e instanceof ClientError && (e.code === "full" || e.code === "conflict") ? e.code : "error");
          return false;
        }
      }
      serial.current = serial.current.then(next, next);
      return serial.current;
    },
    [workspace, person, online, client, name, draft, serialize, target.space, target.folder],
  );

  useEffect(() => {
    if (!dirty || busy || stopped.current) return;
    const saved = savedValue.current?.name === name && savedValue.current.serialize === serialize;
    const transaction = generation.current;
    // A superseded draft must never announce a stale save status.
    queueMicrotask(() => {
      if (generation.current === transaction && !stopped.current) show(saved ? "ready" : online ? "waiting" : "offline");
    });
    const invalidate = () => { generation.current++; };
    if (saved || !online) return invalidate;
    const timer = setTimeout(() => void write(), revision.current ? 2900 : 1600);
    return () => {
      clearTimeout(timer);
      invalidate();
    };
  }, [dirty, busy, write, online, name, serialize]);

  const discard = async () => {
    stopped.current = true;
    await serial.current;
    if (!revision.current || status === "conflict") return true;
    try {
      await client.files({ op: "discardDraft", id: active.current, revision: revision.current });
      revision.current = 0;
      return true;
    } catch {
      stopped.current = false;
      show("error");
      return false;
    }
  };
  const keep = async () => {
    if (status === "conflict") {
      active.current = newKey();
      revision.current = 0;
    }
    return (savedValue.current?.name === name && savedValue.current.serialize === serialize) || (await write(true));
  };
  return { discard, keep, status, online };
}
export function DraftStatus({ store, shared = false }: { store: ReturnType<typeof useWorkingDraft>; shared?: boolean }) {
  const words = {
    ready: "Private draft saved · 7 days",
    waiting: shared ? "Private draft pending" : "Unsaved changes",
    writing: "Saving draft…",
    offline: "Offline · changes in this tab",
    conflict: "Draft changed in another tab",
    error: "Draft could not be saved",
    full: "Draft storage full · Check Private drafts in Files settings",
  };
  return (
    <div className="files-draft-state" role="status">
      {words[store.status]}
      {store.online && (store.status === "error" || store.status === "conflict") && (
        <InlineAction type="button" className="files-link" onClick={() => void store.keep()}>
          {store.status === "conflict" ? "Keep another draft" : "Retry"}
        </InlineAction>
      )}
    </div>
  );
}

type Recovered = { draft: Draft; target: DrivePlace };
export function useDrafts(resume: (state: Recovered) => void, tick: number, storageChanged: () => void) {
  const client = useClient(),
    { viewer } = useShell();
  const [open, display] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [deleting, confirm] = useState("");
  // Recheck the inventory on every open. A draft whose source was
  // withdrawn can still be discarded without returning its old name.
  const store = useResource(
    "files:draft-storage:" + viewer?.workspace.id + ":" + viewer?.person.id + ":" + open,
    (c) => c.files({ op: "draftStorage" }),
    "fresh",
  );
  const reloadDrafts = store.reload;
  const stats = store.error ? undefined : store.data;
  const list = stats?.available ?? [];
  const unseen = stats?.unavailable ?? [];
  const slots = list.length + unseen.length;
  const used = [...list, ...unseen].reduce((n, r) => n + r.bytes, 0);
  useEffect(() => {
    function visible() {
      if (!document.hidden) reloadDrafts();
    }
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [reloadDrafts]);
  const last = useRef(tick);
  useEffect(() => {
    if (tick !== last.current) {
      last.current = tick;
      reloadDrafts();
    }
  }, [tick, reloadDrafts]);
  function show() {
    display(true);
    confirm("");
    fail("");
  }
  async function recover(row: DraftSummary) {
    wait(true);
    fail("");
    try {
      const { text, ...meta } = await client.files({ op: "readDraft", id: row.id, revision: row.revision });
      const file = meta.source ? await client.driveFile(meta.source.file) : undefined;
      if (file && (file.item.trashedAt || file.item.readOnly || file.external)) throw new Error();
      const changed = !!file && file.item.versionId !== meta.source?.version;
      const original = !!file && !meta.imported;
      const info = { ...meta, changed };
      resume({
        draft: {
          name: original ? file.item.name : meta.name,
          mode: meta.mode,
          ...(meta.editor === "slides" ? { deck: { kind: "blank" as const } } : {}),
          ...(meta.editor === "writer" ? { writer: { kind: "blank" as const } } : {}),
          ...(meta.editor === "workbook" ? { book: { kind: "blank" as const } } : {}),
          text,
          imported: meta.imported,
          ...(original
            ? { item: { ...file.item, versionId: meta.source!.version }, contentType: file.mediaType }
            : meta.source
              ? { derived: meta.source }
              : {}),
          recovery: info,
        },
        target: {
          space: (original ? (viewer?.workspace.personal ? "workspace" : "private") : meta.space) as DrivePlace["space"],
          folder: original ? null : meta.folder,
        },
      });
      display(false);
    } catch {
      store.reload();
      fail("The draft or your access changed. Refresh to see available drafts.");
    } finally {
      wait(false);
    }
  }
  async function remove(row: UnavailableDraft) {
    if (deleting !== row.id) {
      confirm(row.id);
      return;
    }
    wait(true);
    fail("");
    try {
      await client.files({ op: "discardDraft", id: row.id, revision: row.revision });
      store.reload();
      storageChanged();
      confirm("");
      if (slots === 1) display(false);
    } catch {
      fail("This draft could not be discarded. Refresh to check its latest version.");
      store.reload();
    } finally {
      wait(false);
    }
  }
  const discardButtons = (row: UnavailableDraft) => (
    <>
      <Button size="sm" variant={deleting === row.id ? "danger" : "ghost"} disabled={busy} onClick={() => void remove(row)}>
        {deleting === row.id ? "Discard permanently" : "Discard"}
      </Button>
      {deleting === row.id && (
        <Button size="sm" disabled={busy} onClick={() => confirm("")}>
          Cancel
        </Button>
      )}
    </>
  );
  const count = list.length;
  const notice = count ? (
    <div className="files-working">
      <JigFileText aria-hidden size={17} />
      <RowAction type="button" onClick={show}>
        Continue editing · {count} private {count === 1 ? "draft" : "drafts"}
      </RowAction>
      {list[0] && <span>{list[0].name || "Untitled"}</span>}
    </div>
  ) : null;
  const modal = (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) display(false);
      }}
      title="Private drafts"
      footer={
        <>
          <Button
            disabled={busy}
            onClick={() => {
              store.reload();
              fail("");
            }}
          >
            Refresh
          </Button>
          <Button disabled={busy} onClick={() => display(false)}>
            Done
          </Button>
        </>
      }
    >
      <div className="files-working-list">
        <p>
          Only you can see these drafts. They reserve space for seven days after your last edit. Anyone with access to the destination can
          see the file once you publish it.
        </p>
        {stats && (
          <div className="files-draft-usage">
            <strong>
              {slots} of {stats.maxItems} drafts
            </strong>
            <span>
              {displayBytes(used)} of {displayBytes(stats.maxBytes)} reserved
            </span>
            <meter min={0} max={stats.maxBytes} value={used} aria-label="Private draft storage" />
            <small>Up to {displayBytes(stats.limit)} per draft. The workspace storage limit also applies.</small>
          </div>
        )}
        {store.error ? (
          <p role="alert">Could not check drafts.</p>
        ) : store.status === "loading" ? (
          <p>Checking drafts…</p>
        ) : !slots ? (
          <p>No unfinished edits.</p>
        ) : (
          list.map((row) => (
            <section key={row.id}>
              <strong>{row.name || defaults[row.mode][1]}</strong>
              <small>
                {row.editor === "writer"
                  ? "Document"
                  : row.editor === "workbook"
                    ? "Workbook"
                    : row.editor === "slides"
                      ? "Presentation"
                      : defaults[row.mode][0]}{" "}
                · {displayBytes(row.bytes)} · Updated {stamp(row.updated)}
              </small>
              <small>Expires {stamp(row.expires)}</small>
              {row.changed && <p>A newer version exists. Your draft will open as a separate copy.</p>}
              <div>
                <Button size="sm" variant="primary" disabled={busy} onClick={() => void recover(row)}>
                  Resume editing
                </Button>
                {discardButtons(row)}
              </div>
            </section>
          ))
        )}
        {unseen.length > 0 && (
          <p>
            Some drafts are unavailable because the source or your access changed. You can wait for access to return or discard your own
            copy to free space.
          </p>
        )}
        {unseen.map((row, index) => (
          <section key={row.id}>
            <strong>Unavailable draft {index + 1}</strong>
            <small>
              {displayBytes(row.bytes)} · Updated {stamp(row.updated)} · Expires {stamp(row.expires)}
            </small>
            <div>{discardButtons(row)}</div>
          </section>
        ))}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
  return { show, notice, modal, reload: store.reload };
}
