import { IconAction, InlineAction, RowAction } from "../../components/actions";
import { useShell } from "../../lib/shell-context";
import { personalAudience } from "../../lib/files-destination";
import { useEffect, useRef, useState } from "react";
import { type OfflineFiles, type OfflineItem, type OfflineState, offlineLimits } from "../../lib/offline-files";
import { ClientError } from "../../client/port";
import { Button, Modal, TextControl } from "../../components/ui";
import { useClient } from "../../lib/data";
import { FilesWindow } from "./window";
import { OfflineEditor } from "./offline-edit";
import { displayBytes, format, extension, protectedOffice, offlineMedia } from "./formats";
import { Preview } from "./preview";
import { FileReview } from "../../lib/file-review";
import { downloadLocal, localMedia, needsInlineMedia, releaseLocal } from "./local-media";
import { incrementalCost, dollars } from "./pricing";

type Props = {
  manager: OfflineFiles;
  state: OfflineState;
  row: OfflineItem;
  step: (id: string) => void;
  close: () => void;
  refresh: () => void;
};
type Source = { data: ArrayBuffer; inline: boolean; text?: string; media?: string };
function textOf(data: ArrayBuffer) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    return text.includes("\0") ? undefined : text;
  } catch {
    return;
  }
}
export default function OfflineWindow({ manager, state, row, step, close, refresh }: Props) {
  const personal = !!useShell().viewer?.workspace.personal;
  const client = useClient(),
    { item } = row;
  const { reader } = format(item);
  const [source, ready] = useState<Source>();
  const [edit, change] = useState<string>();
  const [revision, enter] = useState<number>();
  const [error, fail] = useState("");
  const [discard, ask] = useState(false);
  const [busy, set] = useState(false);
  const [confirm, approve] = useState<{ copy: boolean; budget: number; quota: number; monthly: number }>();
  const [original, compare] = useState(false);
  const index = state.entries.findIndex((s) => s.item.id === item.id);
  const previous = state.entries[index - 1]?.item,
    next = state.entries[index + 1]?.item;
  const canStep =
    !state.locked &&
    !busy &&
    revision === undefined &&
    edit === undefined &&
    !discard &&
    !confirm &&
    index >= 0 &&
    state.entries.length > 1;
  const head = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!canStep || reader !== "image") return;
    const navigate = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey ||
        e.repeat ||
        !(e.target instanceof Element) ||
        e.target.closest("dialog") !== head.current?.closest("dialog") ||
        e.target.closest("textarea, input, select, [contenteditable=true]")
      )
        return;
      const target = e.key === "ArrowLeft" ? previous : e.key === "ArrowRight" ? next : undefined;
      if (target) {
        e.preventDefault();
        step(target.id);
      }
    };
    document.addEventListener("keydown", navigate);
    return () => document.removeEventListener("keydown", navigate);
  }, [canStep, reader, previous, next, step]);
  const changed = edit !== undefined && edit !== source?.text;
  const input = useRef<HTMLTextAreaElement>(null);
  const [fileScope, setFileScope] = useState({ manager, id: item.id, reader, mediaType: item.mediaType, revision: row.revision, editing: revision, original, locked: state.locked });
  if (fileScope.manager !== manager || fileScope.id !== item.id || fileScope.reader !== reader || fileScope.mediaType !== item.mediaType || fileScope.revision !== row.revision || fileScope.editing !== revision || fileScope.original !== original || fileScope.locked !== state.locked) {
    setFileScope({ manager, id: item.id, reader, mediaType: item.mediaType, revision: row.revision, editing: revision, original, locked: state.locked });
    ready(undefined);
  }
  useEffect(() => {
    let live = true,
      stored: Source | undefined;
    if (state.locked || revision !== undefined) return;
    void Promise.all([manager.open(item.id, original), needsInlineMedia(true)])
      .then(([data, inline]) => {
        if (!live) {
          new Uint8Array(data).fill(0);
          return;
        }
        const text =
          data.byteLength <= offlineLimits.edit && ["text", "markdown", "code", "table"].includes(reader) ? textOf(data) : undefined;
        const mime = offlineMedia(item.mediaType);
        const media = mime ? localMedia(data, mime, inline) : undefined;
        stored = { data, inline, text, media };
        ready(stored);
      })
      .catch(() => {
        if (live) fail("This copy can’t be opened. Check your access again.");
      });
    return () => {
      live = false;
      if (stored) {
        releaseLocal(stored.media);
        new Uint8Array(stored.data).fill(0);
      }
    };
  }, [manager, item.id, reader, item.mediaType, row.revision, revision, original, state.locked]);
  useEffect(() => {
    if (edit === undefined) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (changed) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [changed, edit]);
  const start = () => {
    change(source?.text);
    requestAnimationFrame(() => input.current?.focus());
  };
  const save = async () => {
    if (edit === undefined || !changed || busy) return;
    set(true);
    fail("");
    try {
      const normalized = source?.text?.includes("\r\n") ? edit.replace(/\r?\n/g, "\r\n") : edit;
      await manager.draft(item.id, normalized, row.revision);
      change(undefined);
      compare(false);
      close();
    } catch (e) {
      fail(e instanceof Error ? e.message : "Couldn’t queue changes.");
    } finally {
      set(false);
    }
  };
  const review = async (copy: boolean) => {
    if (!source || busy || state.locked) return;
    set(true);
    fail("");
    try {
      await manager.verify();
      if (manager.snapshot().locked) throw new Error("Connection unavailable");
      const usage = await client.driveUsage();
      const { amount, monthly } = incrementalCost(usage, source.data.byteLength);
      if (amount > usage.quota || (usage.writesHeld && amount > (usage.freeBytes ?? 0))) {
        fail("Insufficient cloud storage. Your edits are still in this tab.");
        return;
      }
      approve({ copy, budget: amount, monthly, quota: usage.quota });
    } catch {
      fail("Couldn’t check storage or access. Try again after reconnecting.");
    } finally {
      set(false);
    }
  };
  const send = async () => {
    if (!confirm || busy) return;
    set(true);
    fail("");
    try {
      await manager.publish(item.id, confirm.copy, confirm.budget, row.revision);
      refresh();
      close();
    } catch (e) {
      fail(
        e instanceof ClientError
          ? e.code === "conflict"
            ? "The original changed. Keep both by saving a separate copy."
            : e.code === "blocked"
              ? "This version was refused by file inspection."
              : "Couldn’t save this version. Check your connection and access."
          : e instanceof Error
            ? e.message
            : "Check the current version and try again.",
      );
    } finally {
      approve(undefined);
      set(false);
    }
  };
  const exit = () => {
    if (!busy) {
      if (changed) ask(true);
      else close();
    }
  };
  const editable = row.writable && source?.text !== undefined && source.data.byteLength <= offlineLimits.edit && !original && !state.locked;
  const replaced = row.newer || !row.writable;
  const ext = extension(item.name);
  const office =
    row.writable &&
    !original &&
    source &&
    !state.locked &&
    reader === "office" &&
    ["docx", "xlsx", "pptx"].includes(ext) &&
    source.data.byteLength <= offlineLimits.office &&
    !protectedOffice(item.name, source.data);
  const fields = row.writable && !original && !state.locked && reader === "pdf" && ext === "pdf";
  if (revision !== undefined)
    return <OfflineEditor manager={manager} state={state} row={row} revision={revision} cancel={() => enter(undefined)} queued={close} />;
  return (
    <FilesWindow title={item.name + " offline"} onClose={exit}>
      <header className="files-window-head">
        <IconAction type="button" disabled={busy} className="files-glyph" aria-label="Close offline preview" onClick={exit}>
          ×
        </IconAction>
        <h2 ref={head}>{item.name}</h2>
        <div className="files-head-actions">
          {source && !state.locked && (
            <>
              {edit !== undefined ? (
                <Button variant="primary" size="sm" disabled={!changed || !editable || busy} onClick={() => void save()}>
                  Queue changes
                </Button>
              ) : (
                <>
                  {office && (
                    <Button size="sm" onClick={() => enter(row.revision)}>
                      Edit offline
                    </Button>
                  )}
                  {editable && (
                    <Button size="sm" onClick={start}>
                      Edit offline
                    </Button>
                  )}
                  <InlineAction type="button" className="files-link" onClick={() => downloadLocal(source.data, item.name, source.inline)}>
                    Download
                  </InlineAction>
                </>
              )}
            </>
          )}
        </div>
      </header>
      {state.locked ? (
        <div className="files-message">
          <p>{state.notice || "Checking access…"}</p>
          <Button onClick={() => void manager.verify()}>Check again</Button>
        </div>
      ) : (
        <>
          <div className="files-offline-strip">
            <span>
              Offline copy · Version {row.version} · {state.online ? "Connected" : "Disconnected"}
            </span>
            {edit !== undefined && <span>Changes stay in this tab until you review and save them.</span>}
            {row.hasDraft && edit === undefined && (
              <>
                <Button size="sm" onClick={() => compare(!original)}>
                  {original ? "See changes" : "See original"}
                </Button>
                {!original && state.online && (
                  <>
                    {!replaced && (
                      <Button size="sm" variant="primary" disabled={busy} onClick={() => void review(false)}>
                        Save version
                      </Button>
                    )}
                    <Button size="sm" disabled={busy} onClick={() => void review(true)}>
                      {personal ? "Save to My files" : "Save private copy"}
                    </Button>
                  </>
                )}
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => ask(true)}>
                  Discard edits
                </Button>
              </>
            )}
          </div>
          {row.hasDraft && replaced && (
            <p className="files-warning" role="status">
              {row.newer ? "A newer version is online." : "Your edit access changed."} Save a separate copy to keep your changes.
            </p>
          )}
          {error && (
            <p className="files-warning" role="alert">
              {error}
            </p>
          )}
          <div className="files-stage files-offline-stage">
            {edit !== undefined ? (
              <TextControl
                ref={input}
                aria-label="Offline text"
                value={edit}
                onChange={(e) => change(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    void save();
                  }
                }}
              />
            ) : !source ? (
              <p className="files-message">Opening offline copy…</p>
            ) : reader !== "download" ? (
              <FileReview.Provider value={null}>
                <Preview
                  item={{ ...item, sizeBytes: source.data.byteLength }}
                  local={{ data: source.data, media: source.media, manager }}
                  {...(fields ? { onFill: () => enter(row.revision) } : {})}
                />
              </FileReview.Provider>
            ) : (
              <p className="files-message">Download the saved bytes to open this format on your device.</p>
            )}
          </div>
          {canStep && (
            <nav className="files-gallery" aria-label="Offline files">
              <RowAction
                type="button"
                aria-label="Previous offline file"
                title={previous?.name}
                disabled={!previous}
                onClick={() => previous && step(previous.id)}
              >
                ‹
              </RowAction>
              <span role="status" className="tabular">
                {index + 1} of {state.entries.length}
              </span>
              <RowAction
                type="button"
                aria-label="Next offline file"
                title={next?.name}
                disabled={!next}
                onClick={() => next && step(next.id)}
              >
                ›
              </RowAction>
            </nav>
          )}
        </>
      )}
      {discard && !state.locked && (
        <Modal
          open
          title={changed ? "Leave without queuing changes?" : "Discard queued edits?"}
          onClose={() => ask(false)}
          footer={
            <>
              <Button onClick={() => ask(false)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => {
                  try {
                    if (!changed) manager.discard(item.id, row.revision);
                    close();
                  } catch {
                    fail("Check the current draft before discarding.");
                    ask(false);
                  }
                }}
              >
                Discard
              </Button>
            </>
          }
        >
          <p>The version in Files will stay unchanged.</p>
        </Modal>
      )}
      {confirm && !state.locked && (
        <Modal
          open
          title={confirm.copy ? (personal ? "Save to My files?" : "Save a private copy?") : "Save a new version?"}
          onClose={() => !busy && approve(undefined)}
          footer={
            <>
              <Button disabled={busy} onClick={() => approve(undefined)}>
                Cancel
              </Button>
              <Button loading={busy} disabled={!confirm.copy && replaced} variant="primary" onClick={() => void send()}>
                Save to Files
              </Button>
            </>
          }
        >
          <div className="files-offline-info">
            <p>
              {confirm.copy
                ? personal
                  ? personalAudience
                  : "Only you will have access to this separate file."
                : "Everyone with current access to this file will see the new version. The previous version stays in history."}
            </p>
            <p>
              Up to {displayBytes(confirm.budget)} of {displayBytes(confirm.quota)} used after saving.{" "}
              {confirm.monthly > 0
                ? "Estimated storage cost of " + dollars(confirm.monthly) + " over 30 days."
                : "Within included storage."}
            </p>
          </div>
        </Modal>
      )}
    </FilesWindow>
  );
}
