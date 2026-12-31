import { RowAction } from "../../components/actions";
import { RadioGroup, RadioGroupItem } from "../../../.apollo/build/controls";
import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Button, ERROR_COPY, Input, InputField, Modal, Select } from "../../components/ui";
import type { DriveItem } from "../../client/types";
import { ClientError } from "../../client/port";
import { useClient } from "../../lib/data";
import { uploadFile, type UploadTarget } from "../../lib/upload";
import { isValidName, limits, extension } from "./formats";
import type { Review } from "./intake";
import { canAnnotate, openPdf } from "./pdf-fields";
import { annotatedPdf } from "./pdf-annotations";
import { emptyMarks, inks, revise, withinBounds, type Stroke, type Tool, type Ink } from "./pdf-marks";
import { PdfDrawing } from "./pdf-drawing";
import { FilesWindow } from "./window";
import { Zoom } from "./zoom";
import "./pdf-editor.css";

export type MarkupRequest = { item: DriveItem; page: number; turn: number; canCopy: boolean };
type Props = MarkupRequest & { personal: boolean; review: Review; close: () => void; saved: (file: DriveItem) => void };

const paths: Record<Tool | string, string> = {
  Pen: "M4 17 17 4a2 2 0 1 1 3 3L7 20l-4 1ZM14 7l3 3M5 16l3 3",
  Marker: "m6 13 10-10 5 5-10 10H7l-2-2ZM8 11l5 5M6 16l-3 3m0 2h12",
  Highlight: "M4 5h16v9H4zM5 19h14",
  Line: "M4 20 20 4M4 20h.2M20 4h.2",
  Box: "M3 5h18v14H3z",
  Eraser: "m3 14 10-10q1-1 2 0l6 6-10 10H8L3 15zM7 10l8 8m-4 2h9",
  Pan: "M7 11V5a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v7q0 7-7 7-4 0-6-4L2 12q-1-3 2-2l3 3Z",
  Undo: "M9 5 3 11l6 6M3 11h12q6 0 6 7",
  Redo: "m15 5 6 6-6 6m6-6H9q-6 0-6 7",
  Rotate: "M16 5a8 8 0 1 0 4 8m-4-12v5h-5",
};
function Icon({ name }: { name: string }) {
  return (
    <svg
      aria-hidden
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
const tools: Tool[] = ["Pen", "Marker", "Highlight", "Line", "Box", "Eraser", "Pan"];
const help: Record<Tool, string> = {
  Pen: "Draw with a finger, pen or mouse.",
  Marker: "Drag a translucent stroke.",
  Highlight: "Drag a rectangle over the area to highlight.",
  Line: "Drag from one end of the line to the other.",
  Box: "Drag diagonally to draw an outline.",
  Eraser: "Choose one of your unsaved marks to remove it.",
  Pan: "Drag or scroll to move around the page.",
};
export default function PdfEditor({ item, page: initial, turn: angle, canCopy, personal, review, close, saved }: Props) {
  const client = useClient();
  const [file, open] = useState<{ doc: PDFDocumentProxy; data: ArrayBuffer }>();
  const [error, fail] = useState("");
  const [history, setHistory] = useState(emptyMarks);
  const [page, navigate] = useState(initial);
  const [turns, rotate] = useState<Record<number, number>>({ [initial]: angle });
  const turn = turns[page] ?? 0;
  const [zoom, scale] = useState(1);
  const [tool, activate] = useState<Tool>("Pen");
  const [ink, color] = useState<Ink>("Blue");
  const [weight, size] = useState(2);
  const [notice, message] = useState("");
  const [saving, hold] = useState(false);
  const [prompt, confirm] = useState<"save" | "discard" | "help">();
  const [stale, conflict] = useState(false);
  const [copy, separate] = useState(false);
  const [name, rename] = useState(item.name.replace(/\.pdf$/i, "").slice(0, 210) + " annotated.pdf");
  const life = useRef<AbortController | undefined>(undefined);
  const marks = history.current;
  const dirty = marks.length > 0;
  const pages = [...new Set(marks.map((m) => m.page))].sort((a, b) => a - b);
  const count = file?.doc.numPages ?? 0;
  const destination = personal ? "My files" : "Only me";
  const copyName = copy && isValidName(name.trim()) && extension(name.trim()) === "pdf";
  const allowed = dirty && !saving && (copy ? canCopy && copyName : !stale);
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    life.current = controller;
    let task: ReturnType<typeof openPdf> | undefined;
    async function initialize() {
      const data = await client.driveRead(item.id, { version: item.versionId, limit: limits.pdf!, signal });
      signal.throwIfAborted();
      task = openPdf(data);
      const doc = await task.promise;
      if (!(await canAnnotate(doc))) throw new Error();
      signal.throwIfAborted();
      open({ doc, data });
    }
    void initialize().catch(() => {
      if (!signal.aborted) fail("This PDF cannot be marked up. Reopen the file and check its permissions or use another editor.");
    });
    return () => {
      controller.abort();
      void task?.destroy().catch(() => undefined);
    };
  }, [client, item.id, item.versionId]);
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
    if (!saving) {
      if (prompt) confirm(undefined);
      else if (dirty) confirm("discard");
      else close();
    }
  };
  const change = (next: Stroke[] | "undo" | "redo") => {
    if (saving) return;
    if (Array.isArray(next) && next.length && !withinBounds(next)) {
      message("Save this set before adding more. Each save supports up to 400 marks, 40 pages and 100,000 points.");
      return;
    }
    const updated = revise(history, next);
    if (history === updated) return;
    if (!Array.isArray(next)) {
      const removed = marks.find((m) => !updated.current.includes(m));
      const added = updated.current.find((m) => !marks.includes(m));
      const target = added?.page ?? removed?.page;
      if (target) navigate(target);
    }
    setHistory(updated);
    message("");
    fail("");
  };
  const choose = (next: Tool) => {
    if ((next === "Highlight" || next === "Marker") && tool !== "Highlight" && tool !== "Marker") color("Gold");
    else if ((next === "Line" || next === "Box" || next === "Pen") && ink === "Gold") color("Blue");
    activate(next);
    message("");
  };
  const save = async () => {
    const signal = life.current?.signal,
      version = item.versionId;
    if (!allowed || !signal || signal.aborted || !file || !version) return;
    hold(true);
    fail("");
    confirm(undefined);
    let handle: string | undefined;
    try {
      const recheck = async () => {
        const now = await client.driveFile(item.id);
        signal.throwIfAborted();
        if (
          now.external ||
          now.item.readOnly ||
          now.item.trashedAt ||
          now.delivery?.denied.includes("download") ||
          (copy && now.delivery?.denied.includes("copy")) ||
          !now.versions.some((v) => v.id === version)
        )
          throw new ClientError("forbidden");
        if (!copy && now.item.versionId !== version) throw new ClientError("conflict");
      };
      await recheck();
      const bytes = await annotatedPdf(file.data, marks, signal);
      const output = new File([bytes], copy ? name.trim() : item.name, { type: "application/pdf" });
      const target: UploadTarget = copy
        ? { space: personal ? "workspace" : "private", folder: null }
        : { folder: item.folder ?? null, replace: item.id, baseVersionId: version };
      const checked = await review(output, target);
      if (!checked) return;
      if (!copy && (checked.target.replace !== item.id || checked.target.baseVersionId !== version)) throw new ClientError("conflict");
      if (copy && (checked.target.replace || checked.target.folder || checked.target.space !== target.space)) {
        fail("Choose a new name for the private copy to keep the other file unchanged.");
        return;
      }
      await recheck();
      const result = await uploadFile(client, checked.file, checked.target, {
        signal,
        onHandle: (id) => {
          handle = id;
        },
      });
      if (!signal.aborted) {
        setHistory(emptyMarks);
        saved(result);
      }
    } catch (e) {
      if (handle) void client.driveAbortUpload(handle).catch(() => undefined);
      if (!signal.aborted) {
        if (!copy && e instanceof ClientError && e.code === "conflict") {
          conflict(true);
          separate(canCopy);
          fail(
            canCopy
              ? "A newer version is available. Save a private copy to keep your marks on the version you opened."
              : "A newer version is available. Reopen it before making changes.",
          );
        } else
          fail(
            e instanceof ClientError
              ? ERROR_COPY[e.code]
              : "The marked PDF could not be verified. Use fewer marks or try another editor. Files did not upload it.",
          );
      }
    } finally {
      if (!signal.aborted) hold(false);
    }
  };
  const editing = tool !== "Eraser" && tool !== "Pan";
  return (
    <FilesWindow editor title={"Annotate " + item.name} onClose={cancel}>
      <div
        className="files-draw"
        onKeyDown={(e) => {
          if (saving || prompt || e.altKey || (!e.metaKey && !e.ctrlKey) || (e.target as Element).closest("input,select,textarea")) return;
          const key = e.key.toLowerCase();
          if (key === "z" || key === "y") {
            e.preventDefault();
            change(key === "y" || e.shiftKey ? "redo" : "undo");
          }
          if (key === "s") {
            e.preventDefault();
            if (dirty) confirm("save");
          }
        }}
      >
        <div className="files-window-head">
          <Button size="sm" variant="ghost" disabled={saving} onClick={cancel}>
            Close
          </Button>
          <h2 title={item.name}>{item.name}</h2>
          <Button size="sm" variant="ghost" onClick={() => confirm("help")} disabled={saving}>
            Help
          </Button>
          <Button size="sm" variant="primary" disabled={!dirty || saving || !file} onClick={() => confirm("save")}>
            {saving ? "Saving…" : "Review & save"}
          </Button>
        </div>
        {error && (
          <div className="files-warning" role="alert">
            {error}
          </div>
        )}
        {!file && !error && (
          <p className="files-message" role="status">
            Opening the original PDF…
          </p>
        )}
        {file && (
          <>
            <fieldset className="files-draw-bar" disabled={saving} aria-label="Drawing controls">
              <div role="group" aria-label="Tools">
                {tools.map((t) => (
                  <RowAction type="button" key={t} title={help[t]} aria-label={t} aria-pressed={t === tool} onClick={() => choose(t)}>
                    <Icon name={t} />
                    <span>{t}</span>
                  </RowAction>
                ))}
              </div>
              <div className="files-draw-options">
                <div role="group" aria-label="Ink color">
                  {(Object.keys(inks) as Ink[]).map((i) => (
                    <RowAction
                      type="button"
                      key={i}
                      disabled={!editing}
                      aria-pressed={ink === i}
                      onClick={() => color(i)}
                      aria-label={i}
                      title={i}
                    >
                      <i style={{ backgroundColor: inks[i] }}>
                        {ink === i ? (
                          <svg aria-hidden width="13" height="13" viewBox="0 0 20 20">
                            <path d="M4 10l4 4 8-9" fill="none" stroke={i === "Gold" ? "black" : "white"} strokeWidth={2.8} />
                          </svg>
                        ) : null}
                      </i>
                    </RowAction>
                  ))}
                </div>
                <Select
                  aria-label="Stroke width"
                  disabled={!editing || tool === "Highlight"}
                  value={weight}
                  onValueChange={(nextValue) => size(Number(nextValue))}
                >
                  <option value={1}>Fine</option>
                  <option value={2}>Medium</option>
                  <option value={4}>Bold</option>
                  <option value={6}>Heavy</option>
                </Select>
              </div>
              <div role="group" aria-label="History">
                <RowAction type="button" aria-label="Undo" title="Undo" disabled={!history.past.length} onClick={() => change("undo")}>
                  <Icon name="Undo" />
                </RowAction>
                <RowAction type="button" aria-label="Redo" title="Redo" disabled={!history.future.length} onClick={() => change("redo")}>
                  <Icon name="Redo" />
                </RowAction>
              </div>
            </fieldset>
            <div className="files-draw-navigate">
              <div role="group" aria-label="Page navigation">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Previous page"
                  disabled={page === 1 || saving}
                  onClick={() => navigate(page - 1)}
                >
                  ‹
                </Button>
                <InputField
                  aria-label="Page number"
                  key={page}
                  type="text"
                  inputMode="numeric"
                  defaultValue={page}
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  onBlur={(e) => {
                    const n = Number(e.currentTarget.value);
                    if (Number.isInteger(n) && n >= 1 && n <= count) navigate(n);
                    else e.currentTarget.value = String(page);
                  }}
                />
                <span>/ {count}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Next page"
                  disabled={page === count || saving}
                  onClick={() => navigate(page + 1)}
                >
                  ›
                </Button>
              </div>
              <span>{help[tool]}</span>
              <div role="group" aria-label="Page view">
                <Zoom value={zoom} onChange={scale} />
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="Rotate view"
                  title="Rotate this view only"
                  onClick={() => rotate({ ...turns, [page]: (turn + 90) % 360 })}
                >
                  <Icon name="Rotate" />
                </Button>
              </div>
            </div>
            <PdfDrawing
              doc={file.doc}
              page={page}
              turn={turn}
              zoom={zoom}
              tool={tool}
              ink={ink}
              weight={weight}
              busy={saving}
              marks={marks}
              commit={change}
              message={message}
            />
            <div className="files-draw-bottom">
              <span role="status">
                {saving
                  ? "Checking and saving the PDF…"
                  : notice ||
                    (!dirty ? "Draw on the page to begin." : marks.length + (marks.length === 1 ? " unsaved mark" : " unsaved marks"))}
              </span>
              {!!pages.length && (
                <Select
                  aria-label="Pages with marks"
                  value={pages.includes(page) ? page : ""}
                  onValueChange={(nextValue) => {
                    if (nextValue) navigate(Number(nextValue));
                  }}
                >
                  <option value="" disabled>
                    Marked pages
                  </option>
                  {pages.map((n) => (
                    <option key={n} value={n}>
                      Page {n} · {marks.filter((m) => m.page === n).length}
                    </option>
                  ))}
                </Select>
              )}
              <span>Marks are removable. They cannot hide private information.</span>
            </div>
          </>
        )}
        {prompt === "help" && (
          <Modal open onClose={cancel} title="Drawing on PDFs" footer={<Button onClick={cancel}>Got it</Button>}>
            <div className="files-intake">
              <p>
                Choose a pen and color, then draw over the page. Use Pan to scroll on a touch screen. Highlight fills a rectangle. Eraser
                removes marks you added during this session.
              </p>
              <p>
                Tab to the page and use arrows to position the cursor. Hold Shift to move faster. Press Enter to start and finish, or Escape
                to cancel. Use Ctrl or ⌘ with Z to undo and Shift with Z to redo.
              </p>
              <p>
                Save before leaving. These marks stay in this tab until saved. Each save supports up to 400 marks on 40 pages with 100,000
                points in a PDF up to 48 MiB.
              </p>
              <p>Only the marks are saved. Rotating changes your view. To redact private information, use a dedicated redaction tool.</p>
            </div>
          </Modal>
        )}
        {prompt === "discard" && (
          <Modal
            open
            title="Discard unsaved marks?"
            onClose={cancel}
            footer={
              <>
                <Button onClick={cancel}>Keep editing</Button>
                <Button variant="danger" onClick={close}>
                  Discard marks
                </Button>
              </>
            }
          >
            Closing this editor will remove your unsaved marks on {pages.length === 1 ? "one page" : pages.length + " pages"}.
          </Modal>
        )}
        {prompt === "save" && (
          <Modal
            open
            title="Review PDF marks"
            onClose={cancel}
            footer={
              <>
                <Button onClick={cancel}>Keep editing</Button>
                <Button variant="primary" disabled={!allowed} onClick={() => void save()}>
                  {copy ? "Save private copy" : "Save version"}
                </Button>
              </>
            }
          >
            <div className="files-intake">
              <strong>
                {marks.length} {marks.length === 1 ? "mark" : "marks"} · {pages.length === 1 ? "Page" : "Pages"} {pages.join(", ")}
              </strong>
              <p>Readers can remove these annotations. The underlying text, form answers and links remain in the PDF.</p>
              <RadioGroup name="save-pdf" aria-label="Save annotations" value={copy ? "private" : "version"} onValueChange={v => separate(v === "private")}>
              <label className="files-draw-choice">
                <RadioGroupItem value="version" disabled={stale} /> New version of{" "}
                {item.name}
              </label>
              {!copy && (
                <p>
                  Everyone with access to the current file can see the marks. The previous version stays in version history subject to
                  retention limits.
                </p>
              )}
              {canCopy && (
                <label className="files-draw-choice">
                  <RadioGroupItem value="private" /> Private copy in {destination}
                </label>
              )}
              </RadioGroup>
              {copy && (
                <>
                  <Input aria-label="Copy name" value={name} onChange={(e) => rename(e.target.value)} />
                  {!copyName && <p role="alert">Use a valid file name ending in .pdf.</p>}
                </>
              )}
            </div>
          </Modal>
        )}
      </div>
    </FilesWindow>
  );
}
