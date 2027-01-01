import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, ERROR_COPY, InputField, Modal, TextControl, inputCls } from "../../components/ui";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { useClient } from "../../lib/data";
import { type UploadTarget, uploadFile } from "../../lib/upload";
import { extension, isValidName, limits } from "./formats";
import { readDelimited, delimitedText } from "./table";
import { SheetGrid } from "./grid";
import { TextView } from "./text";
import { FilesWindow } from "./window";
import { codeLayout, codeName } from "./source-tools";
import { FormatBar } from "./format-bar";
import { type Format, markdownEdit, replaceText } from "./markdown";

import { defaults, type Draft } from "./draft";
import { DraftStatus, useWorkingDraft } from "./working-drafts";
import { useShell } from "../../shell";

const SourceEditor = lazy(() => import("./source-editor"));
const LiveEditor = lazy(() => import("./live"));
const SlidesEditor = lazy(() => import("./slides/editor"));
const DocumentEditor = lazy(() => import("./writer/editor"));
const WorkbookEditor = lazy(() => import("./workbook/editor"));
export function Editor(props: import("./native-editor").EditorProps) {
  if (props.draft.deck)
    return (
      <Suspense fallback={<p role="status">Opening slides…</p>}>
        <SlidesEditor {...props} />
      </Suspense>
    );
  if (props.draft.writer)
    return (
      <Suspense fallback={<p role="status">Opening document…</p>}>
        <DocumentEditor {...props} />
      </Suspense>
    );
  if (props.draft.book)
    return (
      <Suspense fallback={<p role="status">Opening workbook…</p>}>
        <WorkbookEditor {...props} />
      </Suspense>
    );
  return <PlainEditor {...props} />;
}
function PlainEditor({
  review,
  draft,
  target,
  onClose,
  onSaved,
}: {
  draft: Draft;
  review?: import("./intake").Review | undefined;
  target: UploadTarget;
  onClose: () => void;
  onSaved: (item: DriveItem, cleanupFailed?: boolean) => void;
}) {
  const client = useClient();
  const { viewer } = useShell();
  const [name, setName] = useState(draft.recovery?.changed ? "Copy of " + draft.name : draft.name);
  const initialFocus = useRef(true);
  const field = useRef<HTMLTextAreaElement>(null);
  const source = useMemo(() => (draft.mode === "code" ? codeLayout(draft.text) : undefined), [draft]);
  const [text, setText] = useState(source?.content ?? draft.text);
  const [collaborate, join] = useState<"start" | "live">();
  const [dirty, setDirty] = useState(!!draft.recovery);
  const canJoin =
    draft.item?.app === "drive" &&
    !!draft.item.versionId &&
    !!viewer &&
    !draft.item.readOnly &&
    !dirty &&
    !draft.recovery &&
    (draft.mode === "text" || draft.mode === "markdown") &&
    /\.(txt|md|markdown|mdown)$/i.test(name) &&
    (draft.item.sizeBytes ?? Infinity) <= 128 * 1024;
  const [preview, setPreview] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(!!draft.recovery?.changed);
  const sheet = useMemo(() => (draft.mode === "table" ? readDelimited(draft.text, extension(draft.name) === "tsv") : null), [draft]);
  const [rows, setRows] = useState(() => {
    const initial = draft.rows ?? (draft.item || draft.recovery ? sheet?.rows : undefined);
    if (initial?.length) return initial;
    return Array.from({ length: 12 }, () => Array.from({ length: 6 }, () => ""));
  });
  const title = defaults[draft.mode][0];
  const replacing = !!draft.item && !conflict;
  // A textarea normalizes line endings on input. Preserve the source's
  // preferred convention in both published and recovered text.
  const serialize = useCallback(() => {
    if (source) return source.serialize(text);
    if (sheet)
      return delimitedText(rows, {
        ...sheet,
        delimiter: extension(name) === "tsv" ? "\t" : replacing ? sheet.delimiter : ",",
        escapeFormulae: draft.imported === "sheet",
      });
    return draft.text.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text;
  }, [source, sheet, rows, name, replacing, draft, text]);
  const store = useWorkingDraft(draft, target, name, serialize, dirty, busy);
  const leave = async (keep: boolean) => {
    if (busy) return;
    setBusy(true);
    if (keep ? await store.keep() : await store.discard()) {
      onClose();
      return;
    }
    setBusy(false);
    setConfirm(false);
    setError(
      keep
        ? "Could not save the private draft. Keep this tab open until it saves."
        : "Could not discard the draft. Check your connection or reopen the latest draft in Files.",
    );
  };
  const valid = isValidName(name);
  const close = () => {
    if (busy) return;
    if (dirty) setConfirm(true);
    else onClose();
  };
  useEffect(() => {
    if (!dirty || store.status === "ready") return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, store.status]);
  const apply = (command: Format) => {
    if (!field.current || busy) return;
    const el = field.current;
    setText(replaceText(el, markdownEdit(command, el.value, el.selectionStart, el.selectionEnd)));
    setDirty(true);
  };
  const save = async () => {
    if (busy || !store.online || !viewer || !valid || sheet?.truncated || sheet?.malformed) return;
    const tsv = extension(name) === "tsv";
    const baseName = name.trim();
    const suffix =
      sheet && !/\.(csv|tsv)$/i.test(baseName) ? ".csv" : !baseName.includes(".") ? "." + extension(defaults[draft.mode][1]) : "";
    const fileName = replacing ? baseName : source ? codeName(baseName) : baseName + suffix;
    if (!isValidName(fileName)) {
      setError("Choose a shorter file name.");
      return;
    }
    const value = serialize();
    const type = sheet ? (tsv ? "text/tab-separated-values" : "text/csv") : (draft.contentType ?? defaults[draft.mode][2]);
    const file = new File([value], fileName, { type });
    if (file.size > limits[draft.mode]!) {
      setError("This is too large for the editor. Shorten the file before saving.");
      return;
    }
    setBusy(true);
    setError("");
    let handle: string | undefined;
    try {
      const source = draft.derived?.file ?? draft.item?.id;
      if (source) {
        const current = await client.driveFile(source);
        if (
          current.item.trashedAt ||
          current.item.readOnly ||
          current.delivery?.denied.includes("download") ||
          (!replacing && current.delivery?.denied.includes("copy"))
        )
          throw new ClientError("forbidden");
      }
      const version = replacing ? { replace: draft.item!.id, baseVersionId: draft.item!.versionId } : {};
      const destination = { ...target, ...version, actor: { workspace: viewer.workspace.id, person: viewer.person.id } };
      const checked = review ? await review(file, destination) : { file, target: destination };
      if (!checked) {
        setBusy(false);
        return;
      }
      const item = await uploadFile(client, checked.file, checked.target, {
        onHandle: (h) => {
          handle = h;
        },
      });
      setDirty(false);
      onSaved(item, !(await store.discard()));
    } catch (e) {
      if (handle) void client.driveAbortUpload(handle).catch(() => undefined);
      if (replacing && e instanceof ClientError && e.code === "conflict") {
        setConflict(true);
        setName("Copy of " + name);
        setError(
          "The original changed. Your edits are still here. Save a separate copy in " +
            (target.space === "private" ? "Only me" : "My files") +
            " to keep them.",
        );
      } else setError(e instanceof ClientError ? ERROR_COPY[e.code] : "Could not save. Try again.");
      setBusy(false);
    }
  };
  if (collaborate === "live" && draft.item)
    return (
      <Suspense fallback={<p role="status">Loading shared editor…</p>}>
        <LiveEditor
          item={draft.item}
          markdown={draft.mode === "markdown"}
          onSaved={onSaved}
          onClose={() => join(undefined)}
          dismiss={onClose}
          recover={(value) => {
            join(undefined);
            setPreview(false);
            setName("Copy of " + draft.name);
            setText(value);
            setDirty(true);
            setConflict(true);
          }}
        />
      </Suspense>
    );
  return (
    <FilesWindow title={draft.item ? "Edit " + name : "New " + title.toLowerCase()} onClose={close} editor>
      <div className="files-window-head" data-code={!!source}>
        <Button variant="ghost" size="sm" disabled={busy} onClick={close}>
          Cancel
        </Button>
        {replacing ? (
          <h2>{name}</h2>
        ) : (
          <InputField
            className={inputCls + " files-name"}
            autoFocus
            aria-label="File name"
            aria-invalid={!valid}
            value={name}
            maxLength={255}
            onFocus={(e) => {
              if (initialFocus.current) {
                initialFocus.current = false;
                e.target.select();
              }
            }}
            onChange={(e) => {
              setName(e.target.value);
              setDirty(true);
            }}
          />
        )}
        <div className="files-head-actions">
          {canJoin && (
            <Button size="sm" disabled={busy || !store.online} onClick={() => join("start")}>
              Edit together
            </Button>
          )}
          {draft.mode === "markdown" && (
            <Button size="sm" onClick={() => setPreview(!preview)}>
              {preview ? "Write" : "Preview"}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            loading={busy}
            disabled={!store.online || !viewer || !valid || (replacing && !dirty) || sheet?.truncated || sheet?.malformed}
            onClick={() => void save()}
          >
            {conflict ? "Save copy" : replacing ? "Save version" : "Create"}
          </Button>
        </div>
      </div>
      {draft.recovery && (
        <p className="files-notice">
          {conflict
            ? "A newer version exists. Save your draft as a separate copy."
            : "Recovered your private draft. Save to publish your changes."}
        </p>
      )}
      {draft.imported && (
        <p className="files-notice">
          {draft.imported === "sheet"
            ? "Only this worksheet’s displayed values are copied. Formatting and formulas stay in the original."
            : "This copy contains the document text. Images and formatting stay in the original."}
          {" Save to " + (target.space === "private" ? "Only me." : "My files.")}
        </p>
      )}
      {error && (
        <p role="alert" className="files-warning">
          {error}
        </p>
      )}
      {!valid && (
        <p role="alert" className="files-warning">
          Enter a file name without slashes or control characters.
        </p>
      )}
      <div
        className="files-edit-body"
        inert={!!sheet && busy}
        aria-busy={sheet ? busy : undefined}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
            e.preventDefault();
            if (dirty || !replacing) void save();
          }
        }}
      >
        {draft.mode === "markdown" && !preview && <FormatBar apply={apply} disabled={busy} />}
        {sheet ? (
          <SheetGrid
            sheets={[{ name: "Sheet 1", rows }]}
            onChange={(next) => {
              if (busy) return;
              setRows(next);
              setDirty(true);
            }}
          />
        ) : source ? (
          <Suspense fallback={<p role="status">Opening code editor…</p>}>
            <SourceEditor
              text={text}
              layout={source}
              focus={!!draft.item}
              busy={busy}
              name={name}
              rename={
                replacing
                  ? undefined
                  : (value) => {
                      setName(value);
                      setDirty(true);
                    }
              }
              change={(value) => {
                setText(value);
                setDirty(true);
              }}
            />
          </Suspense>
        ) : preview ? (
          <TextView text={text} ext="md" markdown />
        ) : (
          <TextControl
            ref={field}
            className="files-editor"
            data-mode={draft.mode}
            autoFocus={!!draft.item}
            spellCheck
            readOnly={busy}
            aria-label={title + " content"}
            value={text}
            placeholder={draft.mode === "markdown" ? "Start writing with Markdown…" : "Start writing…"}
            wrap="soft"
            onChange={(e) => {
              setText(e.target.value);
              setDirty(true);
            }}
            onKeyDown={(e) => {
              if (busy || e.nativeEvent.isComposing) return;
              if (draft.mode === "markdown" && !e.altKey && (e.ctrlKey || e.metaKey)) {
                const key = e.key.toLowerCase();
                const command = key === "b" ? "bold" : key === "i" ? "italic" : key === "k" ? "link" : undefined;
                if (command) {
                  e.preventDefault();
                  apply(command);
                }
                return;
              }
            }}
          />
        )}
      </div>
      <div className="files-edit-foot">
        {dirty && <DraftStatus store={store} />}
        {sheet
          ? "CSV and TSV store values as text. Formulas are not evaluated."
          : draft.mode === "code"
            ? "Tab indents. Esc then Tab moves focus."
            : draft.mode === "markdown"
              ? "Markdown document"
              : "Plain text"}
      </div>
      <Modal
        open={collaborate === "start"}
        title="Edit together?"
        onClose={() => join(undefined)}
        footer={
          <>
            <Button onClick={() => join(undefined)}>Cancel</Button>
            <Button variant="primary" onClick={() => join("live")}>
              Join session
            </Button>
          </>
        }
      >
        <p>
          Other workspace editors can join from this version, see your cursor and change the shared text. Any editor in the session can
          publish a new version.
        </p>
        <p className="mt-3">
          Unpublished text stays in the active session. Publish or keep a separate copy before leaving. The session can end after inactivity
          or a service restart.
        </p>
      </Modal>
      <Modal
        open={confirm}
        title="Finish editing?"
        onClose={() => setConfirm(false)}
        footer={
          <>
            <Button disabled={busy} onClick={() => setConfirm(false)}>
              Keep editing
            </Button>
            <Button variant="primary" disabled={!store.online || busy} onClick={() => void leave(true)}>
              Keep draft
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void leave(false)}>
              Discard
            </Button>
          </>
        }
      >
        Keep a private draft of {name} in Files for seven days, or discard your changes.
      </Modal>
    </FilesWindow>
  );
}
