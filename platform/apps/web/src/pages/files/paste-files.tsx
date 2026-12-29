import { type RefObject, useEffect, useMemo, useState } from "react";
import { Button, Input } from "../../components/ui";
import { batchLimit, sourceFiles, type SourceEntry, type SourceFile } from "../../lib/file-drop";
import { displayBytes, isValidName } from "../../lib/file-format";
import { raster } from "./raster-header";
import "./paste-files.css";

/** Read the files handed to a paste event while the OS still grants access.
 * Never request clipboard permission, inspect a text flavor, follow a URL or
 * replace the in-app copy / cut operation. Prefer a folder upload to a
 * partially readable directory or a synthetic, zero-byte folder entry. */
export function pastedFiles(data: DataTransfer): SourceFile[] {
  const items = Array.from(data.items ?? []).filter((item) => item.kind === "file");
  const files = Array.from(data.files);
  if (!files.length && !items.length) return [];
  if (Math.max(files.length, items.length) > batchLimit) throw new Error("Paste up to 2,000 files at once.");
  if (
    files.length < items.length ||
    items.some((item) => item.webkitGetAsEntry?.()?.isDirectory) ||
    files.some((file) => file.webkitRelativePath?.includes("/"))
  ) {
    throw new Error("Couldn’t paste every file. Use Upload folder to keep a folder and its contents together.");
  }
  return sourceFiles(files);
}

export function useDevicePaste(
  active: boolean,
  receive: (sources: SourceFile[]) => void,
  warn: (message: string) => void,
  picker?: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!active) return;
    const paste = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      const target = event.target;
      if (!data || event.defaultPrevented || document.hidden || !(target instanceof Element) || document.querySelector('[role="menu"]'))
        return;
      if (picker) {
        const dialog = picker.current?.closest("dialog[open]");
        if (!dialog || target.closest('dialog,[role="dialog"]') !== dialog) return;
      } else if (document.querySelector('dialog[open],[role="dialog"]') || (target !== document.body && !target.closest(".files-page")))
        return;
      if (target.closest('input:not([type=checkbox]), select, textarea, [contenteditable], [role="textbox"]')) return;
      if (window.getSelection()?.toString()) return;
      try {
        const files = pastedFiles(data);
        if (!files.length) return;
        event.preventDefault();
        receive(files);
      } catch (error) {
        event.preventDefault();
        warn(error instanceof Error && error.name === "Error" ? error.message : "Couldn’t open these files. Choose Upload to select them.");
      }
    };
    window.addEventListener("paste", paste);
    return () => window.removeEventListener("paste", paste);
  });
}

function PastedImage({ file }: { file: File }) {
  const [image, set] = useState<{ file: File; url: string }>();
  useEffect(() => {
    if (!["image/png", "image/jpeg"].includes(file.type) || !file.size || file.size > 16 * 1024 ** 2) return;
    let closed = false;
    let url: string | undefined;
    void file
      .slice(0, 1024 ** 2)
      .arrayBuffer()
      .then((buf) => {
        if (closed || !raster(new Uint8Array(buf), file.type === "image/png", 16_000_000)) return;
        url = URL.createObjectURL(file);
        set({ file, url });
      })
      .catch(() => {
        /* A local thumbnail is optional. */
      });
    return () => {
      closed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]);
  if (image?.file !== file) return null;
  return <img alt="Pasted image" draggable={false} src={image.url} onError={() => set(undefined)} />;
}

export function usePastedSelection(entries: SourceEntry[], pasted: boolean) {
  const single = pasted && entries.length === 1 ? entries[0]?.file : undefined;
  const [draft, rename] = useState(single?.name ?? "");
  const name = draft.trim();
  const invalid = !!single && !isValidName(name);
  const [skipped, skip] = useState(() => new Set<number>());
  const [limit, more] = useState(20);
  const sources = useMemo(() => {
    if (!pasted) return entries;
    if (!single) return entries.filter((_, i) => !skipped.has(i));
    if (invalid || name === single.name) return entries;
    return sourceFiles([new File([single], name, { type: single.type, lastModified: single.lastModified })]);
  }, [entries, pasted, single, invalid, name, skipped]);
  const toggle = (index: number) =>
    skip((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  const controls = !pasted ? null : (
    <div className="files-pasted">
      {single ? (
        <>
          <PastedImage file={single} />
          <label className="files-pasted-name">
            File name
            <Input value={draft} onChange={(e) => rename(e.target.value)} maxLength={255} dir="auto" aria-invalid={invalid} />
          </label>
          {invalid && <p role="alert">Enter a file name without slashes or control characters.</p>}
          <small>{displayBytes(single.size)} · From your clipboard</small>
        </>
      ) : (
        <>
          <div className="files-pasted-count">
            <strong role="status">
              {sources.length} of {entries.length} files · {displayBytes(sources.reduce((sum, item) => sum + (item.file?.size ?? 0), 0))}
            </strong>
            <Button size="sm" variant="ghost" onClick={() => skip(skipped.size ? new Set() : new Set(entries.map((_, i) => i)))}>
              {skipped.size ? "Select all" : "Clear selection"}
            </Button>
          </div>
          <div className="files-pasted-list" role="group" aria-label="Pasted files">
            {entries.slice(0, limit).map(
              ({ file }, i) =>
                file && (
                  <label key={i}>
                    <input type="checkbox" checked={!skipped.has(i)} onChange={() => toggle(i)} />
                    <bdi>{file.name}</bdi>
                    <small>{displayBytes(file.size)}</small>
                  </label>
                ),
            )}
            {limit < entries.length && (
              <Button size="sm" onClick={() => more((n) => n + 50)}>
                Show more files
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
  return { sources, invalid, controls };
}
