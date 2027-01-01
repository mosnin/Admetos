import { ChevronRight as JigChevronRight, ExternalLink as JigExternalLink } from "@orbit/core/icons";
import { IconAction } from "../../components/actions";
import { lazy, Suspense, useEffect, useRef } from "react";
import type { DriveItem } from "../../client/types";
import { Button } from "../../components/ui";
import { useReaderSource } from "./reader-source";
import { linkPath } from "./attachments";
import { displayBytes, format } from "./formats";
import { useOrganizer } from "./organizer";
import { ProtectedPreview } from "./delivery";

const Preview = lazy(() => import("./preview").then((m) => ({ default: m.Preview })));
const loading = (
  <p role="status" className="files-message">
    Checking preview…
  </p>
);

/** No "seen" write, automatic edit, reader progress or prior cached data.
 * Recheck delivery before rendering each item in the snapshot of the list.
 * Browser playback and page readers use the original, version-scoped route. */
export function SideReader({ d, onOpen, title }: { d: DriveItem; onOpen: (file: DriveItem) => void; title: (name?: string) => void }) {
  const { neighbors, workspaceId, inspect, tick, sidePreview } = useOrganizer();
  const resource = useReaderSource(d.id, tick);
  const prev = useRef<HTMLButtonElement>(null),
    next = useRef<HTMLButtonElement>(null);
  const index = neighbors.findIndex((row) => row.id === d.id);
  const back = index > 0 ? neighbors[index - 1] : undefined;
  const forward = index >= 0 ? neighbors[index + 1] : undefined;
  const go = (dir: "previous" | "next") => {
    const row = dir === "previous" ? back : forward;
    if (row) inspect(row, false, neighbors, dir);
  };
  useEffect(() => {
    if (sidePreview !== "previous" && sidePreview !== "next") return;
    const target = (sidePreview === "previous" && back) || !forward ? prev : next;
    target.current?.focus({ preventScroll: true });
  }, [sidePreview, back, forward]);
  const found = resource.data;
  const file = found?.item;
  const unavailable = resource.error || !file?.versionId || file.trashedAt || file.id !== d.id || found?.external;
  const changed = !!file && file.versionId !== d.versionId;
  const ready = !!file && !unavailable && !changed;
  useEffect(() => {
    title(!unavailable ? file?.name : undefined);
    return () => title();
  }, [title, file?.name, unavailable]);
  const denied = found?.delivery?.denied ?? [];
  const copy = !denied.includes("copy");
  const v = found?.versions.find((row) => row.id === file?.versionId);
  const position = index >= 0 && neighbors.length > 1 ? index + 1 + " of " + neighbors.length : "";
  return (
    <>
      <div
        className="files-side-reader-bar"
        role="group"
        aria-label="Preview navigation"
        onKeyDown={(e) => {
          if (e.defaultPrevented || e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            go(e.key === "ArrowLeft" ? "previous" : "next");
          }
        }}
      >
        {position && (
          <>
            <IconAction
              type="button"
              className="files-glyph"
              disabled={!back}
              aria-label="Previous preview"
              ref={prev}
              onClick={() => go("previous")}
            >
              <JigChevronRight aria-hidden size={17} />
            </IconAction>
            <span className="tabular">{position}</span>
            <IconAction
              type="button"
              className="files-glyph"
              disabled={!forward}
              aria-label="Next preview"
              ref={next}
              onClick={() => go("next")}
            >
              <JigChevronRight aria-hidden size={17} />
            </IconAction>
          </>
        )}
        <span className="sr-only" aria-live="polite">
          {ready ? file.name + " " + position : ""}
        </span>
        {ready && (
          <>
            <Button size="sm" onClick={() => onOpen({...file,textLocation:d.textLocation})}>
              Full view
            </Button>
            {workspaceId && (
              <a
                className="files-glyph"
                aria-label="Open preview in new tab"
                title="Open in new tab"
                href={linkPath({ id: file.id, workspace: workspaceId, version: file.versionId,at:{location:d.textLocation} })}
                target="_blank"
                rel="noopener noreferrer"
              >
                <JigExternalLink aria-hidden size={16} />
              </a>
            )}
          </>
        )}
      </div>
      <div
        className="files-viewer files-side-reader"
        data-no-copy={!copy}
        data-no-print={denied.includes("print")}
        onCopy={(e) => {
          if (!copy) e.preventDefault();
        }}
      >
        <div className="files-stage">
          {resource.status === "loading" ? (
            loading
          ) : unavailable ? (
            <div className="files-message">
              <p role="alert">Preview unavailable. Check your access or try the next file.</p>
              <Button size="sm" onClick={resource.reload}>
                Try again
              </Button>
            </div>
          ) : changed ? (
            <div className="files-message">
              <p role="status">A newer version is available.</p>
              <Button
                size="sm"
                onClick={() =>
                  inspect(
                    file,
                    false,
                    neighbors.map((item) => (item.id === file.id ? file : item)),
                    "preview",
                  )
                }
              >
                Preview latest version
              </Button>
            </div>
          ) : denied.includes("download") ? (
            <ProtectedPreview id={file.id} version={file.versionId!} current={true} />
          ) : found?.mediaType === "application/x-age" ? (
            <div className="files-message">
              <p>Open the full view to unlock this encrypted file.</p>
            </div>
          ) : (
            <Suspense fallback={loading}>
              <Preview photoFallback item={{...file,mediaType:found?.mediaType ?? file.mediaType,textLocation:d.textLocation}} key={file.id + file.versionId} allowCopy={copy} />
            </Suspense>
          )}
        </div>
      </div>
      {ready && (
        <small className="files-side-version">
          {format(file).label}
          {v ? " · v" + v.version : ""}
          {file.sizeBytes !== null ? " · " + displayBytes(file.sizeBytes) : ""}
        </small>
      )}
    </>
  );
}
