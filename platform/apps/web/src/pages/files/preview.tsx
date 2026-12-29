import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { DriveItem } from "../../client/types";
import { Button } from "../../components/ui";
import { useClient } from "../../lib/data";
import { ClientError } from "../../client/port";
import type { Archive } from "./archive";
import type { ArchiveDestination } from "./unpack";
import type { Draft } from "./draft";
import { displayBytes, extension, format, limits, protectedOffice } from "./formats";
import type { OfficeDocument } from "./office";
import type { readDelimited } from "./table";
import { useRendition } from "./rendition";
import { PageText, useRecognizedPages } from "./recognized";
import { Zoom } from "./zoom";
import { useSearchParams } from "react-router";
import { sourcePosition } from "./citation";
import { SourceRegion } from "./source-region";
import { RegionAction, RegionOverlay, ReviewPaper } from "./review";
import { FormatsButton, useUnsupported } from "./guide";
import { family } from "./support";
import { FileMatchLocation, useFileReview } from "../../lib/file-review";

const DeckReader = lazy(() => import("./slides/stage"));
const WriterReader = lazy(() => import("./writer/reader"));
const Player = lazy(() => import("./player"));
const ProtectedOffice=lazy(()=>import("./protected"));
const Pdf = lazy(() => import("./pdf"));
const TextView = lazy(() => import("./text").then((m) => ({ default: m.TextView })));
const SheetGrid = lazy(() => import("./grid").then((m) => ({ default: m.SheetGrid })));
const ArchiveView = lazy(() => import("./archive-view").then((m) => ({ default: m.ArchiveView })));

export const loading = (
  <p className="files-message" role="status">
    &nbsp;Opening file…
  </p>
);
const unable = "Preview unavailable. Download the original or open it in a linked app.";

class ReaderBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p className="files-message">{unable}</p> : this.props.children;
  }
}

function Picture({ src, name, item, personal, canReadText }: { src: string; name: string; item: DriveItem; personal:boolean;canReadText:boolean }) {
  const [params] = useSearchParams();
  const {area}=sourcePosition(params, personal ? item.versionId : undefined) ?? {};
  const [cited,highlight]=useState(!!area);
  const [plain, showText] = useState(false);
  const words = useRecognizedPages(item, canReadText && !!item.sizeBytes && item.sizeBytes<=20*1024*1024).pages[1];
  const [failed, setFailed] = useState(false);
  useUnsupported(item, failed);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const review = useFileReview();
  const [marking, mark] = useState(false);
  useEffect(() => {
    if (review?.target?.region) {showText(false);setRotation(review.target.region.rotation);}
  }, [review?.target]);
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!frame) return;
    const resize = new ResizeObserver(([entry]) => setSize({ w: entry!.contentRect.width, h: entry!.contentRect.height }));
    resize.observe(frame);
    return () => resize.disconnect();
  }, [frame]);
  const flip = rotation % 180 !== 0;
  const w = flip ? natural.h : natural.w;
  const h = flip ? natural.w : natural.h;
  const scale = w && h && size.w ? Math.min(size.w / w, size.h / h) * zoom : 1;
  if (failed)
    return (
      <p role="alert" className="files-message">
        This browser can’t display the file. Download it to open on your device.
      </p>
    );
  const media = { src, onError: () => setFailed(true), "aria-label": name };
  return (
    <div className="files-reader">
      <div className="files-reader-tools">
        {words && <Button size="sm" aria-pressed={plain} onClick={()=>{showText(!plain);mark(false);}}>{plain?"Image":"Read text"}</Button>}
        {(!plain||!words)&&<>
        {natural.w > 0 && (
          <span className="tabular">
            {natural.w} × {natural.h}
          </span>
        )}
        {area && <Button size="sm" aria-pressed={cited && !rotation} onClick={()=>{highlight(rotation !== 0 || !cited);setRotation(0)}}>Cited region</Button>}
        <Zoom value={zoom} onChange={setZoom} />
        <RegionAction active={marking} set={mark} />
        {marking && <span>Drag to mark an area</span>}
        <Button size="sm" variant="ghost" onClick={() => setRotation((rotation + 90) % 360)}>
          Rotate
        </Button>
        </>}
      </div>
      {plain && words ? <div className="files-reader-body"><PageText text={words} recognized/></div> : <div className="files-media files-reader-body" ref={setFrame}>
        <div
          style={{ width: w * scale, height: h * scale }}
          className="files-picture"
          onDoubleClick={() => !marking && setZoom(zoom === 1 ? 2 : 1)}
        >
          <img
            {...media}
            alt={name}
            draggable={false}
            style={{ width: natural.w * scale, height: natural.h * scale, transform: "rotate(" + rotation + "deg)" }}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          />
          {area && cited && !rotation && !marking && !review?.target && <SourceRegion area={area}/>}
          <RegionOverlay rotation={rotation} active={marking} finish={() => mark(false)} />
        </div>
      </div>}
    </div>
  );
}

type Opened =
  | { kind: "pdf"; bytes: ArrayBuffer }
  | { kind: "text" | "code" | "markdown"; text: string }
  | { kind: "table"; text: string; table: ReturnType<typeof readDelimited> }
  | { kind: "office"; doc: OfficeDocument }
  | { kind: "protected"; bytes: ArrayBuffer }
  | { kind: "zip"; archive: Archive }
  | { kind: "error"; message: string };

export function DocumentView({ doc, item, onEdit }: { doc: OfficeDocument; item: Pick<DriveItem,"name"|"kind"|"mediaType">; onEdit?: Props["onEdit"] }) {
  const name = item.name;
  const base = name.replace(/\.[^.]*$/, "").slice(0, 160);
  if (doc.kind === "workbook")
    return (
      <SheetGrid
        sheets={doc.sheets}
        action={(sheet) =>
          onEdit &&
          !sheet.truncated && (
            <>
              {!doc.nativeBook && (
                <Button
                  size="sm"
                  onClick={() =>
                    onEdit({
                      mode: "table",
                      text: "",
                      name: base + " analysis.xlsx",
                      imported: "sheet",
                      book: { kind: "values", name, sheets: [sheet] },
                    })
                  }
                >
                  Analyze a copy
                </Button>
              )}
              <Button
                size="sm"
                onClick={() => {
                  const tab = sheet.name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").slice(0, 70);
                  onEdit({ mode: "table", text: "", name: base + " - " + tab + ".csv", rows: sheet.rows, imported: "sheet" });
                }}
              >
                Edit a CSV copy
              </Button>
            </>
          )
        }
      />
    );
  if (doc.nativeDeck) return <DeckReader deck={doc.nativeDeck} />;
  const lines = () =>
    doc.blocks.flatMap((block) =>
      block.kind === "break" ? [""] : block.kind === "table" ? block.rows.map((r) => r.join("\t")) : [block.runs.map((r) => r.text).join("")],
    );
  return (
    <div className="files-reader">
      <div className="files-reader-tools">
        <span>{doc.nativeDocument ? "Word document" : "Text preview"}</span>
        {onEdit && format(item).kind === "slides" && doc.blocks.length > 0 && (
          <Button
            size="sm"
            onClick={() => {
              const slides: string[][] = [[]];
              for (const block of doc.blocks) {
                if (block.kind === "break") slides.push([]);
                else if (block.kind === "paragraph") {
                  const text = block.runs.map((r) => r.text).join("");
                  if (text.trim()) slides.at(-1)!.push(text);
                } else slides.at(-1)!.push(...block.rows.map((r) => r.join("   ")));
              }
              onEdit({ mode: "text", name: base + " copy.pptx", text: "", imported: "text", deck: { kind: "copy", slides } });
            }}
          >
            Create slides from text
          </Button>
        )}
        {!doc.nativeDocument && onEdit && doc.blocks.length > 0 ? (
          <Button
            size="sm"
            onClick={() =>
              onEdit({ mode: "text", name: base + " copy.docx", text: "", writer: { kind: "copy", lines: lines() }, imported: "text" })
            }
          >
            Create Word copy
          </Button>
        ) : null}
        {onEdit && doc.blocks.length > 0 && (
          <Button
            size="sm"
            onClick={() => {
              const text = doc.blocks
                .map((block) =>
                  block.kind === "break"
                    ? ""
                    : block.kind === "table"
                      ? block.rows.map((row) => row.join("\t")).join("\n")
                      : block.runs.map((r) => r.text).join(""),
                )
                .join("\n\n");
              onEdit({ mode: "text", text, name: base + ".txt", imported: "text" });
            }}
          >
            Edit a text copy
          </Button>
        )}
      </div>
      <div className="files-reader-body">
        {doc.nativeDocument ? (
          <WriterReader doc={doc.nativeDocument} />
        ) : (
          <ReviewPaper>
            {doc.blocks.length ? (
              doc.blocks.map((block, i) => {
                if (block.kind === "break") return <hr key={i} />;
                if (block.kind === "table")
                  return (
                    <div className="files-scroll" key={i}>
                      <table>
                        <tbody>
                          {block.rows.map((row, r) => (
                            <tr key={r}>
                              {row.map((cell, c) => (
                                <td key={c}>{cell}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                const Tag = (["p", "h1", "h2", "h3", "h4", "h5", "h6"] as const)[block.level] ?? "p";
                return (
                  <Tag key={i}>
                    {block.runs.map((r, j) => (
                      <span
                        key={j}
                        style={{ fontWeight: r.bold ? "bold" : undefined, fontStyle: r.italic ? "italic" : undefined, whiteSpace: "pre-wrap" }}
                      >
                        {r.text}
                      </span>
                    ))}
                  </Tag>
                );
              })
            ) : (
              <p>No readable text. Download the original to see all content.</p>
            )}
          </ReviewPaper>
        )}
      </div>
    </div>
  );
}

interface Props {
  item: DriveItem;
  local?: { data: ArrayBuffer; manager: import("../../lib/offline-files").OfflineFiles };
  folderToken?: string;
  personal?: boolean;
  onFill?: () => void;
  onMarkup?: (page: number, turn: number) => void;
  refresh?: () => void;
  onEdit?: (draft: Draft) => void;
  allowCopy?: boolean;
  onExtract?: (file: File) => void;
  destination?: ArchiveDestination;
}

/** Only buffer bounded documents. Images, audio and video stream directly.
 * The outer viewer keys this component by version, cancelling stale reads. */
function PreviewBody({ item, local, onEdit, allowCopy = true, onFill, onMarkup, onExtract, destination, folderToken, refresh, personal = false }: Props) {
  const client = useClient();
  const { reader } = format(item);
  const ext = extension(item.name);
  const max = limits[reader];
  const size = item.sizeBytes ?? 0;
  const [opened, setOpened] = useState<Opened>();
  const [unlock, ask] = useState(false);
  const [retry, setRetry] = useState(0);
  useUnsupported(item, reader === "download" || (!!max && size > max) || (opened?.kind === "error" && opened.message === unable));
  const guide = personal ? <FormatsButton focus={family(item)} /> : null;
  useEffect(() => {
    if (!max || size > max) return;
    let archive: Archive | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    async function read(): Promise<Opened> {
      const bytes = local?.data ?? (await client.driveRead(item.id, { folderToken, version: item.versionId, limit: max!, signal }));
      signal.throwIfAborted();
      if (reader === "pdf") return { kind: "pdf", bytes };
      if (reader === "office" && personal && !folderToken && protectedOffice(item.name,bytes)) return {kind:"protected",bytes};
      if (reader === "office") return { kind: "office", doc: await (await import("./office")).readOffice(bytes, signal) };
      if (reader === "zip") {
        archive = await (await import("./archive")).openArchive(bytes, signal);
        if (signal.aborted) await archive.close();
        return { kind: "zip", archive };
      }
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      if (text.includes("\0")) throw new Error("Binary data");
      if (reader === "table")
        return {
          kind: "table",
          text,
          table: (await import("./table")).readDelimited(text, ext === "tsv" || item.mediaType === "text/tab-separated-values"),
        };
      if (reader === "text" || reader === "code" || reader === "markdown") return { kind: reader, text };
      return { kind: "error", message: unable };
    }
    void read().then(
      (data) => {
        if (!signal.aborted) setOpened(data);
      },
      (error) => {
        if (!signal.aborted)
          setOpened({
            kind: "error",
            message: error instanceof ClientError && error.code === "not_found" ? "You no longer have access to this version." : unable,
          });
      },
    );
    return () => {
      controller.abort();
      void archive?.close();
    };
  }, [client, local?.data, folderToken, item.id, item.versionId, item.name, item.mediaType, personal, ext, reader, max, size, retry]);
  if (reader === "image" || reader === "audio" || reader === "video") {
    const src = client.driveContentUrl(item.id, { folderToken, version: item.versionId });
    return reader === "image" ? (
      <Picture canReadText={personal && !local && allowCopy} personal={personal} src={src} name={item.name} item={item} />
    ) : (
      <Player
        item={item}
        refresh={refresh}
        personal={personal}
        src={src}
        editable={!!onEdit && item.app === "drive"}
        video={reader === "video"}
      />
    );
  }
  if (!max || size > max)
    return (
      <div className="files-message files-fallback">
        <p>{max ? "The preview limit for this format is " + displayBytes(max) + ". Download the full file to open it." : unable}</p>
        {guide}
      </div>
    );
  if (!opened) return loading;
  if(opened.kind==="protected") return <div className="files-message"><p>This file may be password protected.</p>
    <Button onClick={()=>ask(true)}>Open on this device</Button>
    {unlock&&<ProtectedOffice source={{name:item.name,bytes:opened.bytes}} close={()=>ask(false)} />}</div>;
  if (opened.kind === "error")
    return (
      <div className="files-message">
        <p>{opened.message}</p>
        {guide}
        <Button
          onClick={() => {
            setOpened(undefined);
            setRetry(retry + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  if (opened.kind === "pdf")
    return <Pdf bytes={opened.bytes} offline={local?.manager} fill={ext === "pdf" ? onFill : undefined}
      annotate={!local && ext === "pdf" ? onMarkup : undefined} item={personal ? item : undefined} />;
  if (opened.kind === "office") return <DocumentView doc={opened.doc} item={item} onEdit={onEdit} />;
  if (opened.kind === "zip") return <ArchiveView archive={opened.archive} save={onExtract} name={item.name} destination={destination} />;
  const editable = onEdit && !(opened.kind === "table" && (opened.table.truncated || opened.table.malformed));
  const action = editable ? (
    <Button size="sm" onClick={() => onEdit({ item, mode: opened.kind, name: item.name, text: opened.text, contentType: item.mediaType })}>
      Edit {opened.kind === "table" ? "sheet" : "file"}
    </Button>
  ) : null;
  return (
    <div className="files-reader">
      {opened.kind === "table" ? (
        <>
          {opened.table.malformed && <p className="files-warning">Some quotes could not be parsed. This preview is read-only.</p>}
          <SheetGrid
            action={
              <>
                {action}
                {editable && onEdit && allowCopy && (
                  <Button
                    size="sm"
                    onClick={() =>
                      onEdit({
                        mode: "table",
                        text: "",
                        name: item.name.replace(/\.[^.]*$/, "") + " analysis.xlsx",
                        imported: "sheet",
                        book: { kind: "values", name: item.name, sheets: [{ name: "Data", rows: opened.table.rows }] },
                      })
                    }
                  >
                    Analyze a copy
                  </Button>
                )}
              </>
            }
            sheets={[{ name: item.name, rows: opened.table.rows, truncated: opened.table.truncated }]}
          />
        </>
      ) : (
        <TextView allowCopy={allowCopy} version={personal ? item.versionId : undefined} action={action} text={opened.text} code={opened.kind === "code"} markdown={opened.kind === "markdown"} ext={ext} />
      )}
    </div>
  );
}

function OfficePreview(props: Props) {
  const { item } = props;
  const kind = format(item).kind;
  const review = useFileReview();
  const [pages, select] = useState((kind !== "sheet" && item.textLocation?.kind!=="paragraph") || format(item).reader === "download");
  const { state, source, retry } = useRendition(item, "paper", pages);
  useEffect(() => {
    // Only following an existing thread can switch readers. Rechecking an
    // unavailable renderer while composing would reset the slide and notes.
    if (!review?.active || state === "disabled") return;
    if (review.target?.page) select(review.target.surface !== "slide");
    else if (review?.target?.paragraph || review?.target?.cell) select(false);
  }, [review?.target]);
  if (state === "disabled") return <PreviewBody {...props} />;
  // The layout controls are meaningful only after the renderer has said
  // this version can be converted. Avoid a disappearing target on open.
  if (pages && state === "checking")
    return (
      <p role="status" className="files-message">
        Opening file…
      </p>
    );
  const simple = kind === "sheet" ? "Worksheets" : "Text view";
  const legacy = format(item).reader === "download";
  return (
    <div className="files-reader">
      <div className="files-reader-tools files-paper-switch">
        <span>
          {state === "failed"
            ? "This layout is unavailable."
            : pages
              ? "Layout preview · Fonts and page breaks may differ."
              : "Simplified preview"}
        </span>
        {!legacy && (
          <Button size="sm" variant={!pages ? "primary" : "secondary"} aria-pressed={!pages} onClick={() => select(false)}>
            {simple}
          </Button>
        )}
        <Button
          size="sm"
          variant={pages ? "primary" : "secondary"}
          aria-pressed={pages}
          onClick={() => {
            if (state === "failed") retry();
            select(true);
          }}
        >
          {state === "failed" ? "Retry layout" : "Page layout"}
        </Button>
        {source?.bytes && pages && (
          <Button
            size="sm"
            onClick={() => {
              const a = document.createElement("a");
              a.href = URL.createObjectURL(new Blob([source.bytes!], { type: "application/pdf" }));
              a.download = item.name.replace(/\.[^.]*$/, "") + ".pdf";
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 30000);
            }}
          >
            Export PDF
          </Button>
        )}
      </div>
      {!pages || state === "failed" ? (
        <PreviewBody {...props} />
      ) : source?.bytes ? (
        <Pdf bytes={source.bytes} item={item} slides={kind === "slides"} />
      ) : (
        <p role="status" className="files-message">
          {state === "working" ? "Preparing page layout…" : "Opening file…"}
        </p>
      )}
    </div>
  );
}
export function Preview(props: Props) {
  return (
    <ReaderBoundary key={props.item.versionId ?? props.item.id}>
      <FileMatchLocation.Provider value={props.item.textLocation}>
      <Suspense fallback={loading}>
        {props.personal && props.item.versionId && /^(docx|xlsx|pptx|odt|ods|odp|doc|ppt|xls|rtf)$/.test(extension(props.item.name)) ? (
          <OfficePreview {...props} />
        ) : (
          <PreviewBody {...props} />
        )}
      </Suspense>
      </FileMatchLocation.Provider>
    </ReaderBoundary>
  );
}
