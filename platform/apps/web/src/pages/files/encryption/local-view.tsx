import { lazy, Suspense, useState, useEffect } from "react";
import { FileReview } from "../../../lib/file-review";
import { Button } from "../../../components/ui";
import { DocumentView, loading } from "../document-view";
import { readOffice, type OfficeDocument } from "../office";
import { displayBytes, limits } from "../formats";

const Pdf = lazy(() => import("../pdf"));
export function download(data: Blob, name: string) {
  const url = URL.createObjectURL(data);
  const a = document.createElement("a");
  a.download = name;
  a.href = url;
  a.rel = "noopener";
  a.click();
  const cleanup = () => {
    URL.revokeObjectURL(url);
    window.removeEventListener("pagehide", cleanup);
  };
  window.addEventListener("pagehide", cleanup, { once: true });
  setTimeout(cleanup, 3000);
}

function media(data: ArrayBuffer) {
  const bytes = new Uint8Array(data, 0, Math.min(64, data.byteLength));
  const magic = String.fromCharCode(...bytes);
  if (magic.startsWith("%PDF-")) return "application/pdf";
  if (magic.startsWith("PK\x03\x04") && data.byteLength <= limits.office!) return "office";
  if (magic.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (magic.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(magic)) return "image/gif";
  if (magic.startsWith("RIFF") && magic.slice(8, 12) === "WEBP") return "image/webp";
  if (magic.startsWith("RIFF") && magic.slice(8, 12) === "WAVE") return "audio/wav";
  if (magic.startsWith("OggS")) return "audio/ogg";
  if (magic.startsWith("ID3") || /^\xff[\xfb\xf3\xf2]/.test(magic)) return "audio/mpeg";
  if (magic.slice(4, 8) === "ftyp") return "video/mp4";
  if (magic.startsWith("\x1a\x45\xdf\xa3") && magic.includes("webm")) return "video/webm";
  return "unknown";
}

type Local = { mime: string; url?: string; text?: string; doc?: OfficeDocument; extension: string };
export default function LocalView({ bytes }: { bytes: ArrayBuffer }) {
  const [value, show] = useState<Local>();
  useEffect(() => {
    const ctl = new AbortController();
    let url = "";
    async function open(): Promise<Local> {
      const mime = media(bytes);
      if (mime === "application/pdf") return { mime, extension: "pdf" };
      if (mime === "office") return { mime, doc: await readOffice(bytes, ctl.signal, true), extension: "bin" };
      if (mime === "unknown") {
        if (bytes.byteLength <= limits.text!) {
          const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
          if (!/[^\t\n\f\r -\uffff]/.test(text)) return { mime, text, extension: "txt" };
        }
        throw Error();
      }
      url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const extension = mime === "audio/mpeg" ? "mp3" : mime.split("/")[1]!;
      return { mime, url, extension };
    }
    void open()
      .catch(() => ({ mime: "binary", extension: "bin" }))
      .then((v) => {
        if (!ctl.signal.aborted) show(v);
      });
    return () => {
      ctl.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [bytes]);
  if (!value) return loading;
  const { mime, url, doc, text, extension } = value;
  return (
    <FileReview.Provider value={null}>
      <p role="status">Verified locally · {displayBytes(bytes.byteLength)}. Close to clear this view.</p>
      {mime === "binary" ? (
        <p>Preview unavailable for these bytes. You can save the file and add its original extension on your device.</p>
      ) : (
        <div className="files-protected-reader files-age-reader">
          {doc ? (
            <DocumentView doc={doc} item={{ name: "Local preview", kind: "document" }} />
          ) : mime === "application/pdf" ? (
            <Suspense fallback={loading}>
              <Pdf bytes={bytes} />
            </Suspense>
          ) : text !== undefined ? (
            <pre dir="auto">{text || "Empty file"}</pre>
          ) : mime.startsWith("image/") ? (
            <picture className="contents"><img decoding="async" alt="Decrypted file" src={url} /></picture>
          ) : mime.startsWith("video/") ? (
            <video src={url} controls playsInline />
          ) : (
            <audio src={url} controls />
          )}
        </div>
      )}
      <p>
        Save only files you trust. The contents haven’t been scanned. A decrypted download remains on your device.
        {extension === "bin" ? " Restore the original file extension after saving." : ""}
      </p>
      <Button onClick={() => download(new Blob([bytes], { type: "application/octet-stream" }), "Decrypted file." + extension)}>
        Download decrypted file
      </Button>
    </FileReview.Provider>
  );
}
