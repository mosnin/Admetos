import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { DriveItem } from "../../client/types";
import { Button } from "../../components/ui";
import { useClient } from "../../lib/data";
import { ClientError } from "../../client/port";
import type { BrowsableArchive as Archive } from "./archive";
import type { ArchiveDestination } from "./unpack";
import { accessLost } from "./read-access";
import { lostArchive } from "./archive-access";
import { streamLimit, streamType } from "./archive-path";
import type { Draft } from "./draft";
import { designType, displayBytes, extension, format, limits, MiB, pdfViewLimit, protectedOffice } from "./formats";
import type { OfficeDocument } from "./office";
import type { readDelimited } from "./table";
import { localMedia, needsInlineMedia, releaseLocal } from "./local-media";
import { StoredPhoto } from "./stored-photo";
import { ExportPreview } from "./export-preview";
import { useRendition } from "./rendition";
import { PageText, useRecognizedPages } from "./recognized";
import { Zoom } from "./zoom";
import { useSearchParams } from "react-router";
import { sourcePosition } from "./citation";
import type { MatchLink } from "./section-toolbar";
import { SourceRegion } from "./source-region";
import { RegionAction, RegionOverlay, ReviewPaper } from "./review";
import { FormatsButton, useUnsupported } from "./guide";
import { family } from "./support";
import { FileMatchLocation, FileReview, useFileReview } from "../../lib/file-review";

const Epub = lazy(() => import("./epub"));
const IworkView = lazy(() => import("./iwork-view"));
const Message = lazy(() => import("./message"));
const DeckReader = lazy(() => import("./slides/stage"));
const WriterReader = lazy(() => import("./writer/reader"));
const Player = lazy(() => import("./player"));
const ProtectedOffice=lazy(()=>import("./protected"));
const Pdf = lazy(() => import("./pdf"));
const PagedPdf = lazy(() => import("./paged-pdf"));
const PagedText = lazy(() => import("./paged-text"));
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

function Picture({ src, name, item, personal, canReadText, convert }: { src: string; name: string; item: DriveItem; personal:boolean;canReadText:boolean; convert:boolean }) {
  const [params] = useSearchParams();
  const {area}=sourcePosition(params, personal ? item.versionId : undefined) ?? {};
  const [cited,highlight]=useState(!!area);
  const [plain, showText] = useState(false);
  const words = useRecognizedPages(item, canReadText && !!item.sizeBytes && item.sizeBytes<=20*1024*1024).pages[1];
  const [failed, setFailed] = useState(false);
  const design = item.mediaType === designType;
  const unavailable = failed || (design && (!convert || (item.sizeBytes ?? Infinity) > 24 * MiB));
  useUnsupported(item, unavailable);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const review = useFileReview();
  const [marking, mark] = useState(false);
  useEffect(() => {
    if (review?.target?.region) {showText(false);setRotation(review.target.region.rotation);}
  }, [review?.target]);
  const [natural, setNatural] = useState({ w: 0, h: 0, converted: false });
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
  if (unavailable)
    return (
      <div className="files-message">
        <p role="alert">{design
          ? "The PSD composite is unavailable. Download the original to open it in a design app."
          : "This browser can’t display the file. Download it to open on your device."}</p>
        {personal && <FormatsButton focus={family(item)} />}
      </div>
    );
  const label = design ? "PSD composite · Layers in original" : item.mediaType === "image/tiff" ? "First page preview" : "Converted preview";
  return (
    <div className="files-reader">
      <div className="files-reader-tools">
        {words && <Button size="sm" aria-pressed={plain} onClick={()=>{showText(!plain);mark(false);}}>{plain?"Image":"Read text"}</Button>}
        {(!plain||!words)&&<>
        {!natural.w && <span role="status">Opening image…</span>}
        {natural.converted && <span>{label}</span>}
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
          <StoredPhoto
            key={item.versionId ?? item.id}
            source={src}
            item={convert ? item : undefined}
            unavailable={() => setFailed(true)}
            aria-label={name}
            alt={name}
            draggable={false}
            style={{ width: natural.w * scale, height: natural.h * scale, transform: "rotate(" + rotation + "deg)" }}
            onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight, converted: !!e.currentTarget.dataset.converted })}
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
  | { kind: "epub"; source: import("./epub-data").BookResult }
  | { kind: "iwork"; preview: import("./iwork").SavedPreview | null }
  | { kind: "office"; doc: OfficeDocument }
  | { kind: "protected"; bytes: ArrayBuffer }
  | { kind: "zip"; archive: Archive }
  | { kind: "message"; message: import("./message-data").SavedMessage; archive: Archive }
  | { kind: "error"; message: string };

/** The same bounded decoders serve both revisions and archive members.
 * This function accepts bytes only and has no network or editing port. */
async function decodeDocument(
  bytes: ArrayBuffer,
  reader: import("./formats").Reader,
  ext: string,
  signal: AbortSignal,
  mediaType?: string,
  offline?: import("../../lib/offline-files").OfflineFiles,
): Promise<Opened> {
  if (reader === "epub") return { kind: "epub", source: await (await import("./epub-reader")).readBook(bytes,signal,offline) };
  if (reader === "iwork") return { kind: "iwork", preview: await (await import("./iwork")).readIwork(bytes, signal) };
  if (reader === "message") {
    const { readMessage, attachmentArchive } = await import("./message-reader");
    const message = await readMessage(bytes, signal, offline);
    return { kind: "message", message, archive: attachmentArchive(message) };
  }
  if (reader === "pdf") return { kind: "pdf", bytes };
  if (reader === "office") return { kind: "office", doc: await (await import("./office")).readOffice(bytes, signal) };
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (text.includes("\0")) throw new Error("Binary data");
  if (reader === "table")
    return {
      kind: "table",
      text,
      table: (await import("./table")).readDelimited(text, ext === "tsv" || mediaType === "text/tab-separated-values"),
    };
  if (reader === "text" || reader === "code" || reader === "markdown") return { kind: reader, text };
  return { kind: "error", message: unable };
}

export function DocumentView({
  doc,
  item,
  link,
  onEdit,
  allowCopy = false,
}: {
  allowCopy?: boolean;
  doc: OfficeDocument;
  link?: MatchLink | undefined;
  item: Pick<DriveItem, "name" | "kind" | "mediaType">;
  onEdit?: Props["onEdit"];
}) {
  const name = item.name;
  const base = name.replace(/\.[^.]*$/, "").slice(0, 160);
  if (doc.kind === "workbook")
    return (
      <SheetGrid
        link={link}
        allowCopy={allowCopy}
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
  if (doc.nativeDeck) return <DeckReader deck={doc.nativeDeck} link={link} />;
  const lines = () =>
    doc.blocks.flatMap((block) =>
      block.kind === "break"
        ? [""]
        : block.kind === "table"
          ? block.rows.map((r) => r.join("\t"))
          : [block.runs.map((r) => r.text).join("")],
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
                        style={{
                          fontWeight: r.bold ? "bold" : undefined,
                          fontStyle: r.italic ? "italic" : undefined,
                          whiteSpace: "pre-wrap",
                        }}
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
  local?: { data: ArrayBuffer; media?: string; manager: import("../../lib/offline-files").OfflineFiles };
  folderToken?: string;
  workspace?: string | undefined;
  personal?: boolean;
  photoFallback?: boolean;
  onFill?: () => void;
  onMarkup?: (page: number, turn: number) => void;
  refresh?: () => void;
  onEdit?: (draft: Draft) => void;
  allowCopy?: boolean;
  onExtract?: (file: File) => void;
  destination?: ArchiveDestination;
}

function positionLink({ item, workspace, personal, allowCopy, folderToken, local }: Props): MatchLink | undefined {
  if (!workspace || !personal || allowCopy === false || folderToken || local || item.app !== "drive" || !item.versionId || item.trashedAt) return;
  return { id: item.id, version: item.versionId, workspace };
}

/** Only buffer bounded documents. Images, audio and video stream directly.
 * The outer viewer keys this component by version, cancelling stale reads. */
function PreviewBody(props: Props) {
  const { item, local, onEdit, allowCopy = true, onFill, onMarkup, onExtract, destination, folderToken, refresh, personal = false, photoFallback = personal } = props;
  const client = useClient();
  const { reader } = format(item);
  const ext = extension(item.name);
  const archiveCap = reader === "zip" ? streamLimit(item.name) : undefined;
  const max = archiveCap ?? ((reader === "zip" || reader === "iwork") && !item.versionId ? 64 * MiB : limits[reader]);
  const lost = archiveCap ? "Access to this " + streamType(item.name) + " has changed. Check your permissions and reopen the file." : lostArchive;
  const size = item.sizeBytes ?? 0;
  const onlinePdf = reader==="pdf" && !local && !!item.versionId && size>limits.pdf!;
  const pdfPages = onlinePdf && size<=pdfViewLimit;
  const [query]=useSearchParams();
  const at=sourcePosition(query, item.versionId);
  const matchLink = positionLink(props);
  const paged = !!max && ["text","code","markdown","table"].includes(reader) && (size > max || (reader==="table" && !!at?.bytes));
  const [opened, setOpened] = useState<Opened>();
  const [unlock, ask] = useState(false);
  const [retry, setRetry] = useState(0);
  useUnsupported(
    item,
    reader === "download" ||
      (opened?.kind === "epub" && "problem" in opened.source) ||
      (opened?.kind === "iwork" && !opened.preview) ||
      (!!max && size > max && !paged && !pdfPages) ||
      (opened?.kind === "error" && opened.message === unable),
  );
  const guide = personal ? <FormatsButton focus={family(item)} /> : null;
  useEffect(() => {
    if (!max || paged || size > max) return;
    let archive: Archive | undefined;
    const controller = new AbortController();
    const { signal } = controller;
    async function read(): Promise<Opened> {
      if (reader === "iwork" && !local && item.versionId && size > 8 * MiB) {
        const version = item.versionId;
        const { readIwork } = await import("./iwork");
        const preview = await readIwork({
          size,
          read: (offset, length, request) => client.driveRead(item.id, {
            version, folderToken, limit: length, signal: request ?? signal, range: { offset, length, total: size },
          }),
        }, signal);
        return { kind: "iwork", preview };
      }
      if (reader === "zip") {
        const zip = await import("./archive");
        const version = item.versionId;
        signal.throwIfAborted();
        try {
          if (!archiveCap && !local && version && size > 8 * MiB) {
            archive = await zip.openRangedArchive({
              size,
              read: (offset, length, request) => client.driveRead(item.id, {
                version, folderToken, previewActor:destination?.member?.actor, limit: length, signal:request??signal, range: {offset,length,total:size},
              }),
            }, signal);
          } else {
            const data = local?.data ?? await client.driveRead(item.id, {folderToken,version,limit:archiveCap ?? (version ? 8 * MiB : 64 * MiB),signal});
            signal.throwIfAborted();
            archive = await (await import("./browse-archive")).browseArchive(item.name, data, signal, 0, local?.manager);
          }
        } catch (error) {
          return { kind: "error", message: accessLost(error) ? lost : zip.archiveNotice(error) ?? unable };
        }
        if (signal.aborted) await archive.close();
        return { kind: "zip", archive };
      }
      const limit = reader === "iwork" && item.versionId ? 8 * MiB : max!;
      const bytes = local?.data ?? (await client.driveRead(item.id, { folderToken, version: item.versionId, limit, signal }));
      signal.throwIfAborted();
      if (reader === "office" && personal && !folderToken && protectedOffice(item.name,bytes)) return {kind:"protected",bytes};
      return decodeDocument(bytes,reader,ext,signal,item.mediaType,local?.manager);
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
  }, [client, local?.data, folderToken, item.id, item.versionId, item.name, item.mediaType, personal, ext, reader, max, size, retry, paged, destination?.member?.actor.person, destination?.member?.actor.workspace]);
  if (paged) return <PagedText link={matchLink} key={item.versionId+":"+at?.bytes?.offset} at={at} data={local?.data} folderToken={folderToken} item={item}/>;
  if (pdfPages) return <PagedPdf item={item} folderToken={folderToken} personal={personal} link={matchLink}/>;
  if (reader === "image" || reader === "audio" || reader === "video") {
    // A disconnected read must never switch to a remote revision.
    const src = local ? local.media : client.driveContentUrl(item.id, { folderToken, version: item.versionId });
    if (!src) return <p className="files-message">Download the saved copy to open it on your device.</p>;
    return reader === "image" ? (
      <Picture convert={!local && !folderToken && photoFallback} canReadText={personal && !local && allowCopy} personal={personal} src={src} name={item.name} item={item} />
    ) : (
      <Player
        item={item}
        link={matchLink}
        refresh={refresh}
        allowCopy={allowCopy}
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
        <p>{max ? "The preview limit for this format is " + displayBytes(onlinePdf?pdfViewLimit:max) + ". Download the full file to open it." : unable}</p>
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
    return (
      <Pdf
        bytes={opened.bytes}
        link={matchLink}
        offline={local?.manager}
        fill={ext === "pdf" ? onFill : undefined}
        annotate={!local && ext === "pdf" ? onMarkup : undefined}
        item={personal ? item : undefined}
      />
    );
  if (opened.kind === "epub") return <Epub source={opened.source} item={personal && !folderToken && !local ? item : undefined} />;
  if (opened.kind === "iwork")
    return opened.preview ? (
      <IworkView preview={opened.preview} name={item.name} slides={ext === "key"} offline={local?.manager} />
    ) : (
      <div className="files-message">
        <p>No supported preview is saved in this file. Open the original in Pages, Numbers or Keynote.</p>
        {guide}
      </div>
    );
  if (opened.kind === "office") return <DocumentView doc={opened.doc} item={item} onEdit={onEdit} allowCopy={allowCopy} link={matchLink} />;
  if (opened.kind === "zip" || opened.kind === "message") {
    const browser = (
      <ArchiveView
        archive={opened.archive}
        offline={local?.manager}
        origin={local ? undefined : {item,folderToken}}
        expired={() => setOpened({
          kind: "error",
          message: opened.kind === "message" ? "Access to this message has changed. Check your permissions and reopen the file." : lost,
        })}
        save={onExtract}
        name={item.name}
        destination={destination}
        preview={(name, bytes) => (
          <FileReview.Provider value={null}>
            <FileMatchLocation.Provider value={undefined}>
              <ReaderBoundary key={name}>
                <Suspense fallback={loading}>
                  <ArchiveContent name={name} bytes={bytes} allowCopy={allowCopy} offline={local?.manager} />
                </Suspense>
              </ReaderBoundary>
            </FileMatchLocation.Provider>
          </FileReview.Provider>
        )}
      />
    );
    return opened.kind === "message" ? <Message message={opened.message}>{browser}</Message> : browser;
  }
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
            link={matchLink}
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
            allowCopy={allowCopy}
            sheets={[{ name: item.name, rows: opened.table.rows, truncated: opened.table.truncated }]}
          />
        </>
      ) : (
        <TextView offline={local?.manager} link={matchLink} allowCopy={allowCopy} version={personal ? item.versionId : undefined} action={action} text={opened.text} code={opened.kind === "code"} markdown={opened.kind === "markdown"} ext={ext} />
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
  if (state === "checking")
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
        {source?.bytes && pages && item.versionId && props.allowCopy !== false && (
          <ExportPreview
            request={{ op: "exportPreview", id: item.id, version: item.versionId, target: { kind: "layout" } }}
            save={() => {
              const a = document.createElement("a");
              a.href = URL.createObjectURL(new Blob([source.bytes!], { type: "application/pdf" }));
              a.download = item.name.replace(/\.[^.]*$/, "") + ".pdf";
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 30000);
            }}
          />
        )}
      </div>
      {!pages || state === "failed" ? (
        <PreviewBody {...props} />
      ) : source?.bytes ? (
        <Pdf bytes={source.bytes} item={item} slides={kind === "slides"} link={kind === "slides" ? positionLink(props) : undefined} />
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

// An entry has no file ID, version, edit session or comment audience of
// its own. Never use the enclosing ZIP's identity for these operations.
function ArchiveContent({
  name,
  bytes,
  allowCopy,
  offline,
}: {
  name: string;
  bytes: ArrayBuffer;
  allowCopy: boolean;
  offline?: import("../../lib/offline-files").OfflineFiles;
}) {
  const item = { kind: "other" as const, name };
  const { reader } = format(item);
  const ext = extension(name);
  const [opened, show] = useState<Opened | { kind: "media"; url: string }>();
  const [zoom, scale] = useState(1);
  const fail = () => show({ kind: "error", message: "This entry can’t be previewed here. Download it to open on your device." });
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    if (reader === "image" || reader === "audio" || reader === "video") {
      // Only raster image and media MIME types are suitable for a blob URL.
      // SVG, HTML and scripts use the inert text readers.
      const media: Record<string, string> = {
        png: "image/png",
        jpeg: "image/jpeg",
        jpg: "image/jpeg",
        webp: "image/webp",
        gif: "image/gif",
        avif: "image/avif",
        bmp: "image/bmp",
        ico: "image/x-icon",
        heic: "image/heic",
        tif: "image/tiff",
        tiff: "image/tiff",
        mp3: "audio/mpeg",
        wav: "audio/wav",
        m4a: "audio/mp4",
        aac: "audio/aac",
        opus: "audio/ogg",
        ogg: "audio/ogg",
        flac: "audio/flac",
        weba: "audio/webm",
        mp4: "video/mp4",
        webm: "video/webm",
        mov: "video/quicktime",
        avi: "video/x-msvideo",
        m4v: "video/mp4",
        mkv: "video/x-matroska",
        ogv: "video/ogg",
      };
      if (!Object.hasOwn(media, ext)) {
        fail();
        return;
      }
      let url: string | undefined;
      void needsInlineMedia(!!offline).then((inline) => {
        if (signal.aborted) return;
        url = localMedia(bytes, media[ext]!, inline);
        show({ kind: "media", url });
      }).catch(() => {
        if (!signal.aborted) fail();
      });
      return () => {
        controller.abort();
        releaseLocal(url);
      };
    }
    const max = limits[reader];
    if (!max || bytes.byteLength > max || reader === "zip") {
      fail();
      return;
    }
    void decodeDocument(bytes, reader, ext, signal, undefined, offline).then(
      (value) => {
        if (!signal.aborted) show(value);
      },
      () => {
        if (!signal.aborted) fail();
      },
    );
    return () => controller.abort();
  }, [reader, ext, bytes, offline]);
  if (!opened) return loading;
  if (opened.kind === "media") {
    const attrs = { src: opened.url, onError: fail, "aria-label": name };
    if (reader === "image")
      return (
        <div className="files-reader">
          <div className="files-reader-tools">
            <Zoom value={zoom} onChange={scale} />
          </div>
          <div className="files-zip-image files-reader-body">
            <img {...attrs} alt={name} style={{ width: zoom * 100 + "%" }} draggable={false} />
          </div>
        </div>
      );
    return (
      <div className="files-zip-media">
        {reader === "audio" ? <audio {...attrs} controls /> : <video {...attrs} controls playsInline />}
      </div>
    );
  }
  if (opened.kind === "epub") return <Epub source={opened.source} />;
  if (opened.kind === "iwork" && opened.preview)
    return <IworkView preview={opened.preview} name={name} slides={ext === "key"} offline={offline} />;
  if (opened.kind === "message") return <Message message={opened.message} />;
  if (opened.kind === "office") return <DocumentView item={item} doc={opened.doc} allowCopy={allowCopy} />;
  if (opened.kind === "pdf") return <Pdf bytes={opened.bytes} offline={offline} />;
  if (opened.kind === "table") return <SheetGrid allowCopy={allowCopy} sheets={[{ name, rows: opened.table.rows, truncated: opened.table.truncated }]} />;
  if (opened.kind === "code" || opened.kind === "text" || opened.kind === "markdown")
    return (
      <TextView offline={offline} allowCopy={allowCopy} text={opened.text} code={opened.kind === "code"} markdown={opened.kind === "markdown"} ext={ext} />
    );
  return (
    <p className="files-message" role="status">
      {opened.kind === "error" ? opened.message : unable}
    </p>
  );
}
