import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Input, Modal, ERROR_COPY } from "../../components/ui";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { useClient } from "../../lib/data";
import { uploadFile, type UploadTarget } from "../../lib/upload";
import { useShell } from "../../shell";
import type { Draft } from "./draft";
import { isValidName } from "./formats";
import type { Review } from "./intake";
import { FilesWindow } from "./window";
import { useWorkingDraft, DraftStatus } from "./working-drafts";

export type EditorProps = {
  draft: Draft;
  target: UploadTarget;
  review?: Review | undefined;
  onClose: () => void;
  onSaved: (item: DriveItem, cleanupFailed?: boolean) => void;
};
export function withExtension(input: string, extension: string) {
  let value = input.trim();
  while (value.toLowerCase().endsWith(extension)) value = value.slice(0, -extension.length).trimEnd();
  return value + extension;
}
type Props = EditorProps & {
  label: string;
  extension: string;
  mime: string;
  dirty: boolean;
  ready: boolean;
  serialize: () => string;
  renderFile: () => Promise<ArrayBuffer>;
  children: (busy: boolean) => ReactNode;
};
export function NativeFrame({
  draft,
  target,
  onSaved,
  onClose,
  review,
  label,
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
  const replacing = !!draft.item && !asCopy;
  const edited = dirty || name !== draft.name || !!draft.recovery;
  const store = useWorkingDraft(draft, target, name, serialize, edited, busy);
  const filename = withExtension(name, extension);
  const valid = name.trim() !== "" && filename.length > extension.length && isValidName(filename);
  const canSave = ready && valid && store.online && !busy && (!replacing || edited);
  const select = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!edited || store.status === "ready") return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edited, store.status]);
  const save = async () => {
    if (!canSave || !viewer) return;
    wait(true);
    fail("");
    let handle: string | undefined;
    try {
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
          (current.delivery?.denied.includes("copy") && asCopy) ||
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
      onSaved(item, !(await store.discard()));
    } catch (e) {
      if (handle) void client.driveAbortUpload(handle).catch(() => {});
      if (replacing && e instanceof ClientError && e.code === "conflict") {
        copy(true);
        type("Copy of " + draft.name);
        fail("The original changed. Save a separate copy to keep your changes.");
      } else fail(e instanceof ClientError ? ERROR_COPY[e.code] : "The file couldn’t be generated. Check its contents or keep a private draft.");
    } finally {
      wait(false);
    }
  };
  const close = () => {
    if (!busy) {
      if (edited) ask(true);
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
              e.target.setSelectionRange(0, Math.max(0, name.toLowerCase().endsWith(extension) ? name.length - extension.length : name.length))
            }
            onBlur={() => {
              if (name.trim()) type(withExtension(name, extension));
            }}
            onChange={(e) => type(e.target.value)}
          />
        )}
        <div className="files-head-actions">
          {edited && <DraftStatus store={store} />}
          {replacing && (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                copy(true);
                type("Copy of " + draft.name);
                requestAnimationFrame(() => select.current?.focus());
              }}
            >
              Save as…
            </Button>
          )}
          <Button size="sm" variant="primary" loading={busy} disabled={!canSave} onClick={() => void save()}>
            {replacing ? "Save version" : asCopy || draft.imported ? "Save copy" : "Create " + label.toLowerCase()}
          </Button>
        </div>
      </div>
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
        <p className="files-notice">Separate file in {target.space === "private" ? "Only me" : "My files"} · The original remains unchanged.</p>
      )}
      <div
        className="files-edit-body"
        aria-busy={busy}
        inert={busy}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            (document.activeElement as HTMLElement | null)?.blur();
            if (canSave) void save();
          }
        }}
      >
        {children(busy)}
      </div>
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
