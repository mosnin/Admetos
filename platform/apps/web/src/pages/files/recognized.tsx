import { useEffect, useState, type ReactNode } from "react";
import type { DriveItem } from "../../client/types";
import { useClient } from "../../lib/data";

type Pages = Readonly<Record<number, string>>;
const empty: Pages = {};

/** Read an already approved result. Don't obtain new OCR consent or
 * cache sensitive page text in a workspace resource or offline storage. */
export function useRecognizedPages(item: DriveItem | undefined, show: boolean) {
  const client = useClient();
  const id = item?.id,
    version = item?.versionId;
  const [value, set] = useState<{ id: string; version: string; pages: Pages }>();
  const [recognitionContext, setRecognitionContext] = useState({ client, id, version, show });
  if (recognitionContext.client !== client || recognitionContext.id !== id || recognitionContext.version !== version || recognitionContext.show !== show) {
    setRecognitionContext({ client, id, version, show });
    set(undefined);
  }
  useEffect(() => {
    if (!id || !version || !show) return;
    let live = true;
    void client.files({ op: "recognizedText", id, version }).then(
      (rows) => {
        if (live) set({ id, version, pages: Object.fromEntries(rows.map((row) => [row.number, row.text])) });
      },
      () => {
        if (live) set({ id, version, pages: empty });
      },
    );
    return () => {
      live = false;
    };
  }, [client, id, version, show]);
  const current = show && value && value.id === id && value.version === version ? value.pages : undefined;
  return { pages: current ?? empty, pending: !!(show && id && version && !current) };
}

export function PageText({ text, recognized = false, query = "" }: { text: string; recognized?: boolean; query?: string }) {
  const needle = query.trim().toLocaleLowerCase();
  const parts: ReactNode[] = [];
  if (needle) {
    const lower = text.toLocaleLowerCase();
    let i = 0;
    for (let n = 0; n < 200; n++) {
      const start = lower.indexOf(needle, i);
      if (start === -1) break;
      const end = start + needle.length;
      parts.push(text.slice(i, start), <mark key={start}>{text.slice(start, end)}</mark>);
      i = end;
    }
    parts.push(text.slice(i));
  }
  return (
    <>
      {recognized && (
        <p className="files-notice" role="status">
          Recognized text · Check against the original
        </p>
      )}
      <pre className="files-text" dir="auto" data-wrap="true">
        {needle ? parts : text}
      </pre>
    </>
  );
}
