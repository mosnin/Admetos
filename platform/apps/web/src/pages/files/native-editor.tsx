import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Input, Modal, ERROR_COPY } from "../../components/ui";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { useClient, useOnline } from "../../lib/data";
import { uploadFile, type UploadTarget } from "../../lib/upload";
import { useShell } from "../../shell";
import type { Draft } from "./draft";
import { isValidName } from "./formats";
import type { Review } from "./intake";
import { useTogether } from "./coedit/controls";
import type { SharedEditor } from "./coedit/channel";
import { FilesWindow } from "./window";
import { useWorkingDraft, DraftStatus } from "./working-drafts";

export type EditorProps = {
  draft: Draft;
  offline?: import("./draft").OfflineEditing;
  target: UploadTarget;
  review?: Review | undefined;
  onClose: () => void;
  onRevoked?: () => void;
  onSaved: (item: DriveItem, cleanupFailed?: boolean) => void;
};
export function withExtension(input: string, extension: string) {
  let value = input.trim();
  while (value.toLowerCase().endsWith(extension)) value = value.slice(0, -extension.length).trimEnd();
  return value + extension;
}
type Props = EditorProps & {
  collaboration: SharedEditor;
  label: string;
  extension: string;
  mime: string;
  dirty: boolean;
  ready: boolean;
  serialize: () => string;
  renderFile: () => Promise<ArrayBuffer>;
  children: (busy: boolean) => ReactNode;
};
export function NativeFrame(props: Props) {
  return props.offline ? <OfflineFrame {...props} offline={props.offline} /> : <OnlineFrame {...props} />;
}

// Keep the private draft and live collaboration hooks out of offline
// editors. These bytes only leave the tab through a separate review.
function OfflineFrame({
  draft,
  onClose,
  label,
  offline,
  dirty,
  ready,
  renderFile,
  children,
}: Props & {
  offline: import("./draft").OfflineEditing;
}) {
  const [busy, hold] = useState(false);
  const [confirm, ask] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const cancel = () => {
    if (busy) return;
    if (dirty) ask(true);
    else onClose();
  };
  const save = async () => {
    if (!ready || !dirty || busy) return;
    hold(true);
    fail("");
    try {
      await offline.queue(await renderFile());
    } catch (e) {
      fail(e instanceof Error ? e.message : "Couldn’t queue this draft. Your changes are still open.");
    } finally {
      hold(false);
    }
  };
  return (
    <FilesWindow title={label + " offline · " + draft.name} onClose={cancel} editor>
      <div className="files-window-head">
        <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <h2>{draft.name}</h2>
        <div className="files-head-actions">
          <Button size="sm" variant="primary" loading={busy} disabled={!ready || !dirty} onClick={() => void save()}>
            Queue changes
          </Button>
        </div>
      </div>
      <div className="files-offline-strip">
        <span>Offline editor · Only in this tab</span>
        <span>Review and save to Files after reconnecting.</span>
      </div>
      {error && (
        <p role="alert" className="files-warning">
          {error}
        </p>
      )}
      <div
        className="files-edit-body"
        aria-busy={busy}
        inert={busy}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            void save();
          }
        }}
      >
        {children(busy)}
      </div>
      {confirm && (
        <Modal
          open
          title="Leave without queuing changes?"
          onClose={() => ask(false)}
          footer={
            <>
              <Button onClick={() => ask(false)}>Keep editing</Button>
              <Button variant="danger" onClick={() => onClose()}>
                Discard changes
              </Button>
            </>
          }
        >
          <p>Any previously queued edits will stay in this tab. These new changes will be lost.</p>
        </Modal>
      )}
    </FilesWindow>
  );
}

function OnlineFrame({
  draft,
  target,
  onSaved,
  onClose,
  onRevoked,
  review,
  label,
  collaboration,
  extension,
  mime,
  dirty,
  ready,
  serialize,
  renderFile,
  children,
}: Props) {
  const client = useClient();
  const { viewer } = useShell();
  const [asCopy, copy] = useState(!!draft.recovery?.changed);
  const [name, type] = useState(asCopy ? "Copy of " + draft.name : draft.name);
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [confirm, ask] = useState(false);
  const [latest, openLatest] = useState(false);
  const replacing = !!draft.item && !asCopy;
  const edited = dirty || name !== draft.name || !!draft.recovery;
  const filename = withExtension(name, extension);
  const valid = name.trim() !== "" && filename.length > extension.length && isValidName(filename);
  const shared = useTogether(draft, collaboration, serialize, ready && !edited && replacing, busy, useOnline(), fail);
  const store = useWorkingDraft(draft, target, name, serialize, edited && !shared.denied, busy);
  const blocked = busy || shared.disabled;
  const canSave = ready && valid && store.online && !blocked && (!replacing || edited) && shared.canPublish;
  const select = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (shared.denied || !edited || store.status === "ready") return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edited, store.status, shared.denied]);
  const save = async (reviewed?: number) => {
    if (!canSave || !viewer) return;
    const room = shared.channel.current;
    if (room && reviewed === undefined) {
      if (shared.session) shared.ask(shared.session.at);
      return;
    }
    if (!room && reviewed !== undefined) return;
    let lease: string | undefined;
    wait(true);
    fail("");
    let handle: string | undefined;
    try {
      if (room) lease = await room.freeze(reviewed!);
      if (draft.derived) {
        const current = await client.driveFile(draft.derived.file);
        if (
          current.external ||
          current.item.trashedAt ||
          current.item.readOnly ||
          current.delivery?.denied.some((a) => a === "copy" || a === "download")
        )
          throw new ClientError("forbidden");
      }
      if (draft.item) {
        const current = await client.driveFile(draft.item.id);
        if (
          current.external ||
          current.delivery?.denied.includes("download") ||
          (current.delivery?.denied.includes("copy") && (asCopy || !!room)) ||
          current.item.readOnly
        )
          throw new ClientError("forbidden");
        if (replacing && current.item.versionId !== draft.item.versionId) throw new ClientError("conflict");
      }
      const file = new File([await renderFile()], filename, { type: mime });
      const destination = {
        ...target,
        ...(replacing ? { replace: draft.item!.id, baseVersionId: draft.item!.versionId } : {}),
        actor: { workspace: viewer.workspace.id, person: viewer.person.id },
      };
      const checked = review ? await review(file, destination) : { file, target: destination };
      if (!checked) return;
      const item = await uploadFile(client, checked.file, checked.target, {
        onHandle: (h) => {
          handle = h;
        },
      });
      if (room && lease) {
        const token = lease;
        lease = undefined;
        // Upload completion is authoritative even when a confirmation is
        // lost or a scanner requires more time before the revision is visible.
        await room.finish(token, item.versionId).catch(() => room.close());
      }
      onSaved(item, !(await store.discard()));
    } catch (e) {
      if (handle) void client.driveAbortUpload(handle).catch(() => {});
      if (room && e instanceof ClientError && e.code === "conflict") {
        fail("Changes arrived or are still syncing. Review the latest contents before saving.");
      } else if (replacing && e instanceof ClientError && e.code === "conflict") {
        copy(true);
        type("Copy of " + draft.name);
        fail("The original changed. Save a separate copy to keep your changes.");
      } else
        fail(e instanceof ClientError ? ERROR_COPY[e.code] : "The file couldn’t be generated. Check its contents or keep a private draft.");
    } finally {
      if (room && lease) await room.finish(lease).catch(() => {});
      wait(false);
    }
  };
  const loadLatest = async (keep: boolean) => {
    if (!draft.item || busy) return;
    wait(true);
    fail("");
    try {
      const current = await client.driveFile(draft.item.id);
      if (!current.item.versionId || current.item.versionId === draft.item.versionId || current.item.trashedAt)
        throw new ClientError("conflict");
      if (keep && edited && !(await store.keep())) {
        fail("The private draft couldn’t be saved. Try again or save a separate copy.");
        return;
      }
      const cleaned = keep || (await store.discard());
      onSaved(current.item, !cleaned);
    } catch (e) {
      fail(e instanceof ClientError ? ERROR_COPY[e.code] : "Couldn’t open the latest version. Please try again.");
    } finally {
      wait(false);
      openLatest(false);
    }
  };
  const saveCopy = () => {
    copy(true);
    type("Copy of " + draft.name);
    requestAnimationFrame(() => select.current?.focus());
  };
  const close = () => {
    if (!busy && !shared.starting) {
      if (edited && !shared.denied) ask(true);
      else onClose();
    }
  };
  const finish = async (keep: boolean) => {
    if (busy) return;
    wait(true);
    try {
      if (keep ? await store.keep() : await store.discard()) onClose();
      else fail("The draft changed or is unavailable. Check your connection and try again.");
    } finally {
      wait(false);
      ask(false);
    }
  };
  // Unmount editable controls, open slide shows and review dialogs together.
  // Visibility alone cannot suppress content rendered in the top layer.
  if (shared.denied)
    return (
      <FilesWindow title="Editing access ended" onClose={onRevoked ?? onClose} editor>
        <div className="files-window-head">
          <Button size="sm" variant="primary" onClick={() => (onRevoked ?? onClose)()}>
            Back to files
          </Button>
        </div>
        {shared.strip}
      </FilesWindow>
    );
  return (
    <FilesWindow title={label + " · " + name} onClose={close} editor>
      <div className="files-window-head">
        <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
          Cancel
        </Button>
        {replacing ? (
          <h2>{name}</h2>
        ) : (
          <Input
            className="files-name"
            ref={select}
            autoFocus
            aria-label="File name"
            value={name}
            maxLength={255}
            disabled={busy}
            aria-invalid={!valid}
            onFocus={(e) =>
              e.target.setSelectionRange(
                0,
                Math.max(0, name.toLowerCase().endsWith(extension) ? name.length - extension.length : name.length),
              )
            }
            onBlur={() => {
              if (name.trim()) type(withExtension(name, extension));
            }}
            onChange={(e) => type(e.target.value)}
          />
        )}
        <div className="files-head-actions">
          {shared.trigger}
          {edited && !shared.denied && <DraftStatus store={store} shared={!!shared.session} />}
          {replacing && (
            <Button
              size="sm"
              disabled={busy || shared.starting || shared.denied || shared.session?.phase === "saving"}
              onClick={() => (shared.session ? shared.ask("copy") : saveCopy())}
            >
              Save as…
            </Button>
          )}
          {shared.session?.phase === "changed" ? (
            <Button size="sm" variant="primary" disabled={!store.online || busy} onClick={() => openLatest(true)}>
              Open latest
            </Button>
          ) : (
            <Button size="sm" variant="primary" loading={busy} disabled={!canSave} onClick={() => void save()}>
              {replacing ? "Save version" : asCopy || draft.imported ? "Save copy" : "Create " + label.toLowerCase()}
            </Button>
          )}
        </div>
      </div>
      {shared.strip}
      <SharedDialogs render={shared.dialogs} save={save} copy={saveCopy} canSave={canSave} />
      {!valid && <p className="files-warning">Choose a valid name for this {extension} file.</p>}
      {error && (
        <p className="files-warning" role="alert">
          {error}
        </p>
      )}
      {draft.recovery && (
        <p className="files-notice">
          {draft.recovery.changed
            ? "A newer version exists. Save this draft as a separate copy."
            : "Recovered a private draft. Save to publish it."}
        </p>
      )}
      {asCopy && (
        <p className="files-notice">
          Separate file in {target.space === "private" ? "Only me" : "My files"} · The original remains unchanged.
        </p>
      )}
      <div
        className="files-edit-body"
        aria-busy={busy || shared.starting}
        inert={blocked}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            (document.activeElement as HTMLElement | null)?.blur();
            if (canSave) void save();
          }
        }}
      >
        {children(blocked)}
      </div>
      <Modal
        open={latest}
        title="Open the latest version?"
        onClose={() => !busy && openLatest(false)}
        footer={
          <>
            <Button disabled={busy} onClick={() => openLatest(false)}>
              Cancel
            </Button>
            {edited && (
              <Button disabled={busy} onClick={() => void loadLatest(false)}>
                Discard local draft
              </Button>
            )}
            <Button variant="primary" loading={busy} onClick={() => void loadLatest(true)}>
              {edited ? "Keep draft and open" : "Open version"}
            </Button>
          </>
        }
      >
        {edited
          ? "The new file may not include every edit you made. You can keep your current contents in a private draft for seven days."
          : "A new version has been saved. Open it in Files to review the changes."}
      </Modal>
      <Modal
        open={confirm}
        title="Finish editing?"
        onClose={() => !busy && ask(false)}
        footer={
          <>
            <Button disabled={busy} onClick={() => ask(false)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void finish(false)}>
              Discard edits
            </Button>
            <Button disabled={!store.online} loading={busy} variant="primary" onClick={() => void finish(true)}>
              Keep draft
            </Button>
          </>
        }
      >
        Keep a private draft in Files for seven days or discard the changes in this editor.
        {shared.session && (
          <p>
            Leaving keeps any synced changes visible to editors still in the session. If you are the last editor, leaving ends the session
            without saving a new version.
          </p>
        )}
      </Modal>
    </FilesWindow>
  );
}
export function InvalidSource({ close }: { close: () => void }) {
  return (
    <Modal open title="Editor unavailable" onClose={close} footer={<Button onClick={close}>Back to Files</Button>}>
      This document exceeds the editor’s limits or has incompatible content. The original is unchanged.
    </Modal>
  );
}

function SharedDialogs({render, save, copy, canSave}: {
  render: ReturnType<typeof useTogether>["dialogs"];
  save: (revision: number) => void;
  copy: () => void;
  canSave: boolean;
}) {
  return render(save, copy, canSave);
}
