import { RowAction } from "../../components/actions";
import { useEffect, useMemo, useRef, useState, useEffectEvent } from "react";
import { Button, CheckField, ERROR_COPY, Input, InputField, Modal, Select, TextControl } from "../../components/ui";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { useClient } from "../../lib/data";
import { uploadFile, type UploadTarget } from "../../lib/upload";
import { FilesWindow } from "./window";
import { extension, isValidName, MiB } from "./formats";
import { validField, type FieldModel, type PartField } from "./structured";
import type { Review } from "./intake";
import "./structured.css";

type Props = {
  item: DriveItem;
  close: () => void;
  resume: (draft: import("./draft").Draft) => void;
} & (
  | { offline?: undefined; personal: boolean; review: Review; saved: (item: DriveItem) => void }
  | { offline: import("./draft").OfflineEditing; personal?: never; review?: never; saved?: never }
);

function Control({ field, value, edit, disabled }: { field: PartField; value: string; edit: (s: string) => void; disabled: boolean }) {
  const attrs = { disabled, "aria-label": field.label, "aria-invalid": !validField(field, value), value };
  if (field.kind === "formula")
    return (
      <div className="files-expression">
        <code>{field.value}</code>
        <small>Formula · Read-only</small>
      </div>
    );
  if (field.kind === "choice")
    return (
      <Select {...attrs} onValueChange={(nextValue) => edit(nextValue)}>
        {!field.choices?.some((c) => c.value === field.value) && <option value={field.value}>Select…</option>}
        {field.choices?.map((c, i) => (
          <option key={i} value={c.value}>
            {c.label}
          </option>
        ))}
      </Select>
    );
  if (field.kind === "boolean")
    return (
      <CheckField disabled={disabled}
        aria-label={field.label}
        checked={value === "1"}
        onChange={(e) => edit(e.target.checked ? "1" : "0")} />
    );
  if (field.kind === "number")
    return <InputField {...attrs} inputMode="decimal" type="text" maxLength={64} onChange={(e) => edit(e.target.value)} />;
  return (
    <TextControl
      {...attrs}
      rows={1}
      dir="auto"
      maxLength={field.max ?? 32767}
      onChange={(e) => edit(e.target.value)}
      onKeyDown={(e) => {
        if (!field.multiline && e.key === "Enter") e.preventDefault();
      }}
    />
  );
}

export default function StructuredEditor({ item, personal, review, close, saved, resume, offline }: Props) {
  const client = useClient();
  const ext = extension(item.name),
    pdf = ext === "pdf";
  const [model, show] = useState<FieldModel>();
  const [changes, write] = useState(new Map<string, string>());
  const [error, fail] = useState(""),
    [loading, load] = useState(true);
  const [busy, hold] = useState(false),
    [copy, choose] = useState(false),
    [conflict, stale] = useState(false);
  const [group, select] = useState(""),
    [query, filter] = useState("");
  const [limit, more] = useState(100),
    [changedOnly, restrict] = useState(false);
  const [name, rename] = useState("Copy of " + item.name.replace(/\.[^.]*$/, "").slice(0, 220) + "." + ext);
  const [prompt, confirm] = useState(false);
  const life = useRef<AbortController | undefined>(undefined);
  const groups = useMemo(() => [...new Set(model?.fields.map((f) => f.group) ?? [])], [model]);
  const resumeNative = useEffectEvent(resume);
  const manager = offline?.manager;
  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    const signal = controller.signal;
    let active: FieldModel | undefined;
    let local: ArrayBuffer | undefined;
    async function initialize() {
      const bytes = manager
        ? await manager.open(item.id)
        : await client.driveRead(item.id, { version: item.versionId, limit: (pdf ? 48 : 24) * MiB, signal });
      if (manager) {
        if (signal.aborted) new Uint8Array(bytes).fill(0);
        else local = bytes;
      }
      signal.throwIfAborted();
      const editor = pdf
        ? await (await import("./pdf-fields")).pdfFields(bytes, signal, manager)
        : await (await import("./office-edit")).officeFields(bytes, ext, signal);
      if ("native" in editor) {
        if (!signal.aborted) resumeNative({ ...editor.native, item, text: "", name: item.name });
        return;
      }
      if (signal.aborted) {
        editor.close();
        return;
      }
      active = editor;
      show(editor);
      select(editor.fields[0]?.group ?? "");
    }
    void initialize()
      .catch(() => {
        if (!signal.aborted) fail("This file needs another editor. Protected, signed, complex or very large files cannot be edited here.");
      })
      .finally(() => {
        if (!signal.aborted) load(false);
      });
    return () => {
      controller.abort();
      active?.close();
      if (local) new Uint8Array(local).fill(0);
    };
  }, [client, item, ext, pdf, manager, offline?.revision]);
  const term = query.trim().toLocaleLowerCase();
  const filtered = useMemo(
    () =>
      model?.fields.filter((f) => {
        if (!changedOnly && f.group !== group) return false;
        if (changedOnly && !changes.has(f.id)) return false;
        return !term || f.label.toLocaleLowerCase().includes(term) || f.value.toLocaleLowerCase().includes(term);
      }) ?? [],
    [model, term, group, changes, changedOnly],
  );
  const invalid = model?.fields.filter((f) => changes.has(f.id) && !validField(f, changes.get(f.id)!)) ?? [];
  const saveable =
    model && !invalid.length && changes.size > 0 && changes.size <= 1000 && (!copy || (isValidName(name) && extension(name) === ext));
  const dirty = changes.size > 0;
  useEffect(() => {
    if (!dirty) return;
    function warn(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = "";
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const cancel = () => {
    if (!busy) {
      if (dirty) confirm(true);
      else close();
    }
  };
  const change = (field: PartField, value: string) => {
    write((old) => {
      const next = new Map(old);
      if (value === field.value) next.delete(field.id);
      else next.set(field.id, value);
      return next;
    });
  };
  const save = async () => {
    const signal = life.current?.signal;
    if (!model || !item.versionId || busy || !saveable || !signal) return;
    hold(true);
    fail("");
    let handle: string | undefined;
    try {
      if (offline) {
        const bytes = await model.build(changes, signal);
        signal.throwIfAborted();
        await offline.queue(bytes);
        return;
      }
      const now = await client.driveFile(item.id);
      if (
        now.external ||
        now.item.readOnly ||
        now.item.trashedAt ||
        now.delivery?.denied.includes("download") ||
        (copy && now.delivery?.denied.includes("copy"))
      )
        throw new ClientError("forbidden");
      const bytes = await model.build(changes, signal);
      signal.throwIfAborted();
      const file = new File([bytes], copy ? name.trim() : item.name, { type: item.mediaType || "application/octet-stream" });
      const target: UploadTarget = copy
        ? { folder: null, space: personal ? "workspace" : "private" }
        : { folder: item.folder ?? null, replace: item.id, baseVersionId: item.versionId };
      const checked = await review(file, target);
      if (!checked) return;
      if (!copy && (checked.target.replace !== item.id || checked.target.baseVersionId !== item.versionId))
        throw new ClientError("conflict");
      signal.throwIfAborted();
      const changed = await uploadFile(client, checked.file, checked.target, {
        onHandle: (h) => {
          handle = h;
        },
      });
      if (!signal.aborted) saved(changed);
    } catch (e) {
      if (handle) void client.driveAbortUpload(handle).catch(() => undefined);
      if (offline) fail(e instanceof Error && e.message ? e.message : "Couldn’t queue this draft. Check the fields and try again.");
      else if (e instanceof ClientError && e.code === "conflict" && !copy) {
        stale(true);
        choose(true);
      } else
        fail(
          e instanceof ClientError
            ? ERROR_COPY[e.code]
            : "The changes could not be verified. The original is unchanged. Review the fields and try again.",
        );
    } finally {
      hold(false);
    }
  };
  return (
    <FilesWindow title={"Edit " + item.name} onClose={cancel} editor>
      <div className="files-window-head">
        <Button size="sm" variant="ghost" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <h2>{item.name}</h2>
        <div className="files-head-actions">
          {!offline && (
            <Button size="sm" aria-pressed={copy} disabled={busy || conflict} onClick={() => choose(!copy)}>
              {copy ? "Save as version" : "Make a copy"}
            </Button>
          )}
          <Button size="sm" variant="primary" disabled={!saveable || busy} onClick={() => void save()}>
            {busy ? "Saving…" : offline ? "Queue changes" : copy ? "Save copy" : "Save version"}
          </Button>
        </div>
      </div>
      {offline && (
        <div className="files-offline-strip">Offline editor · Only in this tab. Review and save to Files after reconnecting.</div>
      )}
      {error && (
        <div role="alert" className="files-warning">
          {error}
        </div>
      )}
      {conflict && (
        <div role="alert" className="files-warning">
          A newer version exists. Your changes are still here. Save a separate copy to keep both.
        </div>
      )}
      {copy && (
        <div className="files-reader-tools">
          <span>{personal ? "My files" : "Only me"} · Copy name</span>
          <Input aria-label="Copy name" value={name} onChange={(e) => rename(e.target.value)} disabled={busy} />
          {(!isValidName(name) || extension(name) !== ext) && <span>Choose a file name ending in .{ext}</span>}
        </div>
      )}
      {loading && (
        <p role="status" className="files-message">
          Checking editable fields…
        </p>
      )}
      {model && (
        <>
          <header className="files-field-head">
            <h3>{model.title}</h3>
            <p>{model.guidance}</p>
          </header>
          <div className="files-reader-tools files-field-tools">
            {groups.length > 1 && (
              <Select
                aria-label="Section"
                value={group}
                onValueChange={(nextValue) => {
                  select(nextValue);
                  restrict(false);
                  more(100);
                  filter("");
                }}
              >
                {groups.map((g) => (
                  <option key={g}>{g}</option>
                ))}
              </Select>
            )}
            <Input
              type="search"
              aria-label="Filter fields"
              value={query}
              placeholder="Find a field or original value"
              onChange={(e) => {
                filter(e.target.value);
                more(100);
              }}
            />
            <Button
              size="sm"
              aria-pressed={changedOnly}
              onClick={() => {
                restrict(!changedOnly);
                more(100);
                filter("");
              }}
            >
              {changedOnly ? "Show all fields" : "Review changes"} · {changes.size}
            </Button>
          </div>
          <div className="files-reader-body files-fields">
            <div key={group}>
              {!filtered.length && <p className="files-message">{changedOnly ? "No edits match this filter." : "No fields match."}</p>}
              {filtered.slice(0, limit).map((field) => {
                const value = changes.get(field.id) ?? field.value;
                return (
                  <section key={field.id} data-changed={changes.has(field.id)}>
                    <strong>
                      {changedOnly ? field.group + " · " : ""}
                      {field.label}
                    </strong>
                    <div>
                      <Control field={field} value={value} edit={(value) => change(field, value)} disabled={busy} />
                      {changes.has(field.id) && (
                        <div className="files-previous">
                          <span>Original · {field.value || "Empty"}</span>
                          <RowAction
                            type="button"
                            onClick={() => change(field, field.value)}
                            disabled={busy}
                            aria-label={"Undo " + field.label}
                          >
                            Undo
                          </RowAction>
                        </div>
                      )}
                      {changes.has(field.id) && !validField(field, value) && (
                        <small role="alert">
                          {field.kind === "number"
                            ? "Enter a number with at most 15 significant digits."
                            : "Check the text and line breaks."}
                        </small>
                      )}
                    </div>
                  </section>
                );
              })}
              {filtered.length > limit && (
                <Button size="sm" onClick={() => more(limit + 100)}>
                  Show more fields
                </Button>
              )}
            </div>
          </div>
          <div className="files-edit-foot" role="status">
            {invalid.length
              ? invalid.length + " fields need attention."
              : changes.size > 1000
                ? "Save up to 1,000 changes at once."
                : dirty
                  ? "Unsaved changes · This window only"
                  : "Select an editable value to begin."}
          </div>
        </>
      )}
      {prompt && (
        <Modal
          open
          title="Discard unsaved changes?"
          onClose={() => confirm(false)}
          footer={
            <>
              <Button onClick={() => confirm(false)}>Keep editing</Button>
              <Button variant="primary" onClick={close}>
                Discard changes
              </Button>
            </>
          }
        >
          <p>Your original file is unchanged. These edits only exist in this window.</p>
        </Modal>
      )}
    </FilesWindow>
  );
}
