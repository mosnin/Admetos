import { WorkspaceFitToScreen as JigWorkspaceFitToScreen } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { personalReaders } from "../../lib/files-destination";
import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from "react";
import { Button, CheckField, Input, InputField, Modal } from "../../components/ui";
import { ClientError } from "../../client/port";
import type { DrivePlace } from "../../client/types";
import { useClient } from "../../lib/data";
import { useShell } from "../../lib/shell-context";
import { uploadFile } from "../../lib/upload";
import type { Review } from "./intake";
import { isValidName } from "./formats";
import { pageLimit, preparePage, preparePdf, renderPage, full, type Crop, type ScanPage } from "./capture-pages";
import "./capture.css";

type Props = {
  destination: DrivePlace;
  label: string;
  audience: string;
  ocr: boolean;
  review: Review;
  close: () => void;
  done: () => void;
};
type Point = { x: number; y: number };
const clamp = (n: number, min = 0, max = 100) => Math.max(min, Math.min(max, n));
function CropView({ page, onChange, disabled }: { page: ScanPage; onChange: (fields: Partial<ScanPage>) => void; disabled: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const start = useRef<Point | undefined>(undefined);
  const [area, select] = useState<Crop>();
  const [error, fail] = useState(false);
  useEffect(() => {
    let live = true;
    void renderPage(page, true)
      .then((c) => {
        const target = canvas.current;
        if (!live || !target) return;
        target.width = c.width;
        target.height = c.height;
        target.getContext("2d")!.drawImage(c, 0, 0);
        c.width = c.height = 1;
      })
      .catch(() => fail(true));
    return () => {
      live = false;
    };
  }, [page.id, page.turns, page.ink]);
  const point = (e: PointerEvent) => {
    const bounds = frame.current!.getBoundingClientRect();
    return {
      x: clamp(Math.round(((e.clientX - bounds.left) / bounds.width) * 100)),
      y: clamp(Math.round(((e.clientY - bounds.top) / bounds.height) * 100)),
    };
  };
  const drag = (e: PointerEvent) => {
    const a = start.current,
      b = point(e);
    if (!a) return;
    return { top: Math.min(a.y, b.y), bottom: Math.max(a.y, b.y), left: Math.min(a.x, b.x), right: Math.max(a.x, b.x) };
  };
  const crop = area ?? page.crop;
  return (
    <>
      <div className="files-camera-preview">
        {error ? (
          <p role="alert">Unable to show this page. Choose another image.</p>
        ) : (
          <div
            ref={frame}
            className="files-camera-frame"
            onPointerDown={(e) => {
              if (disabled || !e.isPrimary) return;
              start.current = point(e);
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (start.current && e.isPrimary) select(drag(e));
            }}
            onPointerUp={(e) => {
              if (!e.isPrimary) return;
              const region = drag(e);
              start.current = undefined;
              select(undefined);
              if (region && region.right - region.left >= 8 && region.bottom - region.top >= 8) onChange({ crop: region });
            }}
            onPointerCancel={() => {
              start.current = undefined;
              select(undefined);
            }}
          >
            <canvas ref={canvas} aria-label="Scan preview" />
            <span style={{ left: crop.left + "%", top: crop.top + "%", right: 100 - crop.right + "%", bottom: 100 - crop.bottom + "%" }} />
          </div>
        )}
      </div>
      <p className="files-scan-hint">Drag on the page to crop, or use the crop controls.</p>
      <div className="files-camera-actions">
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          onClick={() =>
            onChange({
              turns: (page.turns + 1) % 4,
              crop: { left: 100 - page.crop.bottom, top: page.crop.left, right: 100 - page.crop.top, bottom: page.crop.right },
            })
          }
        >
          Rotate
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          onClick={() => onChange({ ink: !page.ink })}
          aria-pressed={page.ink}
          variant={page.ink ? "primary" : "secondary"}
        >
          Black & white
        </Button>
        <Button type="button" size="sm" disabled={disabled} onClick={() => onChange({ crop: full() })}>
          Reset crop
        </Button>
      </div>
      <details>
        <summary>Crop controls</summary>
        <div className="files-camera-crop">
          {(["left", "right", "top", "bottom"] as const).map((side) => {
            const alt = ({ top: "bottom", bottom: "top", left: "right", right: "left" } as const)[side];
            const end = side === "right" || side === "bottom";
            const value = end ? 100 - page.crop[side] : page.crop[side];
            return (
              <label key={side}>
                {side} · {value}%
                <InputField
                  type="range"
                  aria-label={"Crop " + side}
                  min={0}
                  max={end ? 92 - page.crop[alt] : page.crop[alt] - 8}
                  value={value}
                  disabled={disabled}
                  onChange={(e) =>
                    onChange({ crop: { ...page.crop, [side]: end ? 100 - Number(e.target.value) : Number(e.target.value) } })
                  }
                />
              </label>
            );
          })}
        </div>
      </details>
    </>
  );
}
export default function Capture({ destination, label, audience, ocr, review, close, done }: Props) {
  const client = useClient(),
    { viewer } = useShell();
  const [pages, setPages] = useState<ScanPage[]>([]),
    [i, at] = useState(0);
  const [name, rename] = useState(() => "Scan " + new Date().toISOString().slice(0, 10));
  const [searchable, recognize] = useState(ocr);
  const [error, fail] = useState(""),
    [stage, tell] = useState("");
  const [confirm, ask] = useState(false);
  const [privateSave, protect] = useState(false);
  const photos = useRef<HTMLInputElement>(null),
    camera = useRef<HTMLInputElement>(null),
    retake = useRef(false);
  const controller = useRef<AbortController | undefined>(undefined);
  const active = pages[i],
    busy = !!stage;
  const fileName = name.trim().replace(/\.pdf$/i, "") + ".pdf";
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!pages.length) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [pages.length]);
  const receive = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (busy || !files.length) return;
    fail("");
    const replacing = retake.current && active;
    if (files.length + pages.length - (replacing ? 1 : 0) > pageLimit) {
      fail("Add up to eight pages to each scan.");
      return;
    }
    tell("Preparing pages…");
    try {
      const fresh: ScanPage[] = [];
      for (const file of files) fresh.push(await preparePage(file));
      const result = pages.slice();
      result.splice(replacing ? i : pages.length, replacing ? 1 : 0, ...fresh);
      setPages(result);
      at(replacing ? i : result.length - 1);
    } catch (e) {
      fail(e instanceof Error ? e.message : "Unable to prepare this photo.");
    } finally {
      tell("");
    }
  };
  const reorder = (index: number) => {
    if (!active || index < 0 || index >= pages.length) return;
    const next = pages.slice();
    next.splice(i, 1);
    next.splice(index, 0, active);
    setPages(next);
    at(index);
  };
  const change = (fields: Partial<ScanPage>) => setPages(pages.map((v, n) => (n === i ? { ...v, ...fields } : v)));
  const choose = (capture: boolean, replace = false) => {
    retake.current = replace;
    (capture ? camera : photos).current?.click();
  };
  const save = async () => {
    if (!viewer || busy || !pages.length || !isValidName(fileName)) return;
    const abort = new AbortController(),
      signal = abort.signal;
    controller.current = abort;
    let handle: string | undefined;
    fail("");
    tell("Creating PDF…");
    try {
      let body = await preparePdf(pages, signal);
      if (ocr && searchable) {
        tell("Recognizing text…");
        body = await client.driveScan({ person: viewer.person.id, workspace: viewer.workspace.id }, body, signal);
      }
      signal.throwIfAborted();
      tell("Checking destination…");
      const choice = await review(
        new File([body], fileName, { type: "application/pdf" }),
        privateSave ? { folder: null, space: viewer.workspace.personal ? "workspace" : "private" } : destination,
      );
      if (!choice) return;
      signal.throwIfAborted();
      tell("Saving scan…");
      await uploadFile(client, choice.file, choice.target, {
        signal,
        onHandle: (h) => {
          handle = h;
        },
      });
      done();
      close();
    } catch (e) {
      if (handle) void client.driveAbortUpload(handle).catch(() => {});
      fail(
        signal.aborted
          ? "Preparation stopped. Your pages are still here."
          : e instanceof ClientError
            ? e.code === "blocked"
              ? "Security checks refused this file."
              : e.code === "conflict"
                ? "The file or folder changed. Check your destination before retrying."
                : ocr && searchable && !handle
                  ? "Text recognition failed or found no text. Check the pages or turn off recognition to save an image PDF."
                  : "Couldn’t save. Check your connection, permissions and remaining storage."
            : e instanceof Error
              ? e.message
              : "Couldn’t prepare these pages.",
      );
    } finally {
      tell("");
      controller.current = undefined;
    }
  };
  const cancel = () => {
    if (!busy) {
      if (pages.length) ask(true);
      else close();
    }
  };
  const privateOption = !!destination.folder || (!viewer?.workspace.personal && destination.space !== "private");
  return (
    <Modal
      open
      title="Scan document"
      onClose={cancel}
      wide
      footer={
        <>
          {busy ? (
            <span role="status" className="files-camera-status">
              {stage}
            </span>
          ) : null}
          <Button disabled={busy && stage !== "Recognizing text…"} onClick={() => (busy ? controller.current?.abort() : cancel())}>
            {busy ? "Stop" : "Cancel"}
          </Button>
          <Button
            loading={busy}
            variant="primary"
            disabled={!pages.length || !name.trim().replace(/\.pdf$/i, "") || !isValidName(fileName)}
            onClick={() => void save()}
          >
            Save PDF
          </Button>
        </>
      }
    >
      <div className="files-camera">
        <input hidden aria-label="Take scan photo" type="file" accept="image/*" capture="environment" ref={camera} onChange={receive} />
        <input hidden aria-label="Choose scan photos" type="file" multiple accept="image/*" ref={photos} onChange={receive} />
        {!active && (
          <div className="files-camera-empty">
            <JigWorkspaceFitToScreen aria-hidden size={34} />
            <strong>Photograph a document or receipt</strong>
            <p>Up to eight pages. Photos stay in this tab until you choose Save PDF.</p>
          </div>
        )}
        <div className="files-camera-actions">
          <Button
            size="sm"
            variant={active ? "secondary" : "primary"}
            disabled={busy || pages.length >= pageLimit}
            onClick={() => choose(true)}
          >
            Take photo
          </Button>
          <Button size="sm" disabled={busy || pages.length >= pageLimit} onClick={() => choose(false)}>
            Choose photos
          </Button>
          {active && (
            <>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => choose(true, true)}>
                Retake
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setPages(pages.filter((s) => s !== active));
                  at(Math.max(0, i - 1));
                }}
              >
                Remove page
              </Button>
            </>
          )}
        </div>
        {active && (
          <>
            <div className="files-camera-pages" aria-label="Scan pages">
              {pages.map((p, index) => (
                <RowAction
                  type="button"
                  key={p.id}
                  aria-label={"Select page " + (index + 1)}
                  aria-pressed={index === i}
                  disabled={busy}
                  onClick={() => at(index)}
                >
                  {index + 1}
                </RowAction>
              ))}
              <div>
                <RowAction type="button" disabled={busy || i === 0} onClick={() => reorder(i - 1)}>
                  Move earlier
                </RowAction>
                <RowAction type="button" disabled={busy || i + 1 === pages.length} onClick={() => reorder(i + 1)}>
                  Move later
                </RowAction>
              </div>
            </div>
            <CropView key={active.id} page={active} onChange={change} disabled={busy} />
          </>
        )}
        <label className="files-camera-name">
          PDF name
          <Input aria-label="PDF name" value={name} maxLength={251} disabled={busy} onChange={(e) => rename(e.target.value)} />
        </label>
        {ocr ? (
          <CheckField disabled={busy} checked={searchable} onChange={(e) => recognize(e.target.checked)} label={<>Recognize English
            text with the private OCR service</>} />
        ) : (
          <p>Image PDF · Text recognition is unavailable in this workspace.</p>
        )}
        <div className="files-camera-audience">
          <strong>{privateSave ? (viewer?.workspace.personal ? "My files" : "Only me") : label}</strong>
          <p>
            {privateSave
              ? viewer?.workspace.personal
                ? personalReaders + " can open the new file."
                : "Only you can open the new file unless you share it."
              : audience}
          </p>
          {privateOption && (
            <CheckField checked={privateSave} disabled={busy} onChange={(e) => protect(e.target.checked)} label={<>{" "}
              {viewer?.workspace.personal ? "Save at the top of My files" : "Save privately at the top of my files"}</>} />
          )}
        </div>
        {error && (
          <p className="files-warning" role="alert">
            {error}
          </p>
        )}
      </div>
      {confirm && (
        <Modal
          open
          title="Discard scan?"
          onClose={() => ask(false)}
          footer={
            <>
              <Button onClick={() => ask(false)}>Keep editing</Button>
              <Button variant="primary" onClick={close}>
                Discard scan
              </Button>
            </>
          }
        >
          <p>These pages have not been saved.</p>
        </Modal>
      )}
    </Modal>
  );
}
