import { RowAction, IconAction } from "../../components/actions";
import { useEffect, useState } from "react";
import type { FolderLinkPage } from "@admetos/contracts";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { BrandLogo } from "../../components/brand-logo";
import { Download, ShieldCheck } from "../../../.apollo/build/controls";
import { FileArt } from "../../components/file-art";
import { Button, buttonCls } from "../../components/ui";
import { useClient } from "../../lib/data";
import { Tile } from "./browser/tile";
import { displayBytes, format } from "./formats";
import { Preview } from "./preview";
import { FilesWindow } from "./window";
import "./files.css";
import "./shared-folder.css";

type Place = { folder?: string; cursor?: string };

/** Project only the display fields used by the shared readers. No member,
 * account, or private workspace lookups are made for a link visitor. */
function asItem(row: FolderLinkPage["items"][number]): DriveItem {
  return {
    id: row.id,
    name: row.name,
    app: "drive",
    readOnly: true,
    urn: `urn:admetos:drive:${row.kind}:${row.id}` as DriveItem["urn"],
    updatedAt: "",
    by: { kind: "user", name: null },
    ...(row.kind === "folder"
      ? { kind: "folder", sizeBytes: null }
      : { kind: "other", mediaType: row.mediaType, versionId: row.versionId, sizeBytes: row.bytes }),
  };
}

export default function SharedFolder({ token }: { token: string }) {
  const [history, setHistory] = useState<Place[]>([{}]);
  const place = history.at(-1)!;
  const go = (to: Place) => setHistory([...history, to]);
  const back = history.length > 1 ? () => setHistory(history.slice(0, -1)) : undefined;
  return (
    <main className="files-panel" data-single-share={token.startsWith("dlk_") || undefined}>
      <div className="files-page files-public">
        <header className="files-heading">
          <BrandLogo brand="admetos" size={28} />
          <strong>Admetos Files</strong>
        </header>
        <Listing key={[place.folder, place.cursor].join(":")} token={token} place={place} go={go} back={back} />
      </div>
    </main>
  );
}

function Listing({ token, place, go, back }: { token: string; place: Place; go: (place: Place) => void; back?: (() => void) | undefined }) {
  const client = useClient();
  const [page, setPage] = useState<FolderLinkPage>();
  const [message, setMessage] = useState("");
  const [selected, select] = useState<string>();
  const [attempt, retry] = useState(0);
  const current = page?.path.at(-1);
  const single = token.startsWith("dlk_");
  useEffect(() => {
    document.title = current ? current.name + " · Admetos Files" : "Shared with you · Admetos Files";
  }, [current]);
  useEffect(() => {
    let seq = 0;
    const load = () => {
      const request = ++seq;
      void client.folderLink(token, place.folder, place.cursor).then(
        (result) => {
          if (request !== seq) return;
          setPage(result);
          setMessage("");
        },
        (err) => {
          if (request !== seq) return;
          setPage(undefined);
          setMessage(
            err instanceof ClientError && err.code === "not_found"
              ? "This link is unavailable. It may have expired or the owner may have removed access."
              : "We couldn’t open this link.",
          );
        },
      );
    };
    load();
    window.addEventListener("focus", load);
    return () => {
      seq++;
      window.removeEventListener("focus", load);
    };
  }, [client, place, token, attempt]);
  useEffect(() => {
    if (!page) return;
    // Recheck against server time at expiry, including long-lived links.
    const delay = Math.max(1000, Date.parse(page.expiresAt) - Date.now() + 100);
    const timer = setTimeout(() => retry((n) => n + 1), Math.min(delay, 86400000));
    return () => clearTimeout(timer);
  }, [page]);
  if (!page || !current)
    return (
      <div className="files-message">
        <p role={message ? "alert" : "status"}>{message || "Opening shared item…"}</p>
        {message && (
          <Button
            onClick={() => {
              setMessage("");
              retry((n) => n + 1);
            }}
          >
            Try again
          </Button>
        )}
        {back && <Button onClick={back}>Go back</Button>}
      </div>
    );
  const items = page.items.map(asItem);
  const files = items.filter((i) => i.kind !== "folder");
  const index = files.findIndex((i) => i.id === selected);
  const opened = files[index];
  const step = (n: number) => {
    const next = files[index + n];
    if (next) select(next.id);
  };
  const href = (d: DriveItem) => client.driveContentUrl(d.id, { folderToken: token, version: d.versionId, download: true });
  if (single && files[0]) {
    const file = files[0];
    return (
      <>
        <div className="shared-file-bar">
          <FileArt name={file.name} size={38} />
          <div>
            <h1 dir="auto">{file.name}</h1>
            <span>{displayBytes(file.sizeBytes ?? 0)}</span>
          </div>
          <a className={buttonCls("primary", "sm")} href={href(file)} download={file.name}>
            <Download size={16} />Download
          </a>
        </div>
        <div className="files-stage shared-file-preview">
          <Preview key={file.versionId} item={file} folderToken={token} />
        </div>
        <p className="shared-file-until">
          <ShieldCheck size={16} /> View only · Link expires{" "}
          <time dateTime={page.expiresAt}>{new Date(page.expiresAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</time>
        </p>
      </>
    );
  }
  return (
    <>
      {page.path.length > 1 && (
        <nav className="files-path" aria-label="Shared folder path">
          {page.path.slice(0, -1).map((f) => (
            <span key={f.id}>
              <RowAction title={f.name} onClick={() => go({ folder: f.id })}>
                {f.name}
              </RowAction>{" "}
              <span aria-hidden="true">›</span>
            </span>
          ))}
        </nav>
      )}
      <h1 dir="auto">{current.name}</h1>
      <p className="files-public-info">
        View only · Link expires{" "}
        <time dateTime={page.expiresAt}>{new Date(page.expiresAt).toLocaleDateString(undefined, { dateStyle: "medium" })}</time>
      </p>
      <ul aria-label="Shared files">
        {items.map((item) => (
          <li key={item.id}>
            <RowAction onClick={() => (item.kind === "folder" ? go({ folder: item.id }) : select(item.id))}>
              <Tile d={item} />
              <bdi title={item.name}>{item.name}</bdi>
            </RowAction>
            {item.kind === "folder" ? (
              <span aria-hidden="true">›</span>
            ) : (
              <>
                <span className="files-public-size">
                  {format(item).label} · {displayBytes(item.sizeBytes ?? 0)}
                </span>
                <a className="files-link" download={item.name} href={href(item)} aria-label={"Download " + item.name}>
                  Download
                </a>
              </>
            )}
          </li>
        ))}
      </ul>
      {!items.length && <div className="files-message">This folder is empty.</div>}
      <footer>
        {back && <Button onClick={back}>Back</Button>}
        {page.cursor && <Button onClick={() => go({ ...place, cursor: page.cursor })}>Next page</Button>}
      </footer>
      {opened && (
        <FilesWindow title={opened.name} onClose={() => select(undefined)}>
          <div
            className="files-viewer"
            onKeyDown={(e) => {
              if (
                e.defaultPrevented ||
                e.metaKey ||
                e.ctrlKey ||
                e.altKey ||
                e.shiftKey ||
                (e.target as Element).closest("audio,video,textarea,input,select,.files-sheet")
              )
                return;
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                step(e.key === "ArrowLeft" ? -1 : 1);
              }
            }}
          >
            <header className="files-window-head">
              <IconAction type="button" className="files-glyph" aria-label="Close preview" onClick={() => select(undefined)}>
                ×
              </IconAction>
              <h2 title={opened.name}>{opened.name}</h2>
              <div className="files-head-actions">
                <a className="files-link" href={href(opened)} download={opened.name}>
                  Download
                </a>
              </div>
            </header>
            <div className="files-view-body">
              <div className="files-stage">
                <Preview key={opened.versionId} item={opened} folderToken={token} />
              </div>
            </div>
            {files.length > 1 && (
              <div className="files-gallery">
                <RowAction disabled={!index} aria-label="Previous file" onClick={() => step(-1)}>
                  ‹
                </RowAction>
                <span aria-live="polite">
                  {index + 1} of {files.length}
                </span>
                <RowAction disabled={index === files.length - 1} aria-label="Next file" onClick={() => step(1)}>
                  ›
                </RowAction>
              </div>
            )}
          </div>
        </FilesWindow>
      )}
    </>
  );
}
