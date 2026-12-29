import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui";
import type { DriveItem } from "../../client/types";
import { ClientError } from "../../client/port";
import { useClient } from "../../lib/data";
import { displayBytes } from "./formats";
import { pageSize, readSection, sectionRange } from "./text-section";
import type { SourcePosition } from "./citation";
import "./paged-text.css";

type Read = ReturnType<typeof readSection>;
type Current = { page: number; read?: Read; error?: string };
interface Props {
  item: DriveItem;
  at?: SourcePosition | undefined;
  data?: ArrayBuffer | undefined;
  folderToken?: string | undefined;
}
export default function PagedText({ item, at, data, folderToken }: Props) {
  const client = useClient();
  const size = item.sizeBytes!,
    count = Math.ceil(size / pageSize);
  const mark = at?.bytes && at.bytes.offset + at.bytes.length <= size ? at.bytes : undefined;
  const cited = mark ? Math.floor(mark.offset / pageSize) : undefined;
  const [page, move] = useState(cited ?? 0);
  const [input, type] = useState(String(page + 1));
  const [wrap, setWrap] = useState(true);
  const [retry, send] = useState(0);
  const [result, set] = useState<Current>();
  const box = useRef<HTMLDivElement>(null),
    target = useRef<HTMLElement>(null);
  const current = result?.page === page ? result : undefined;
  const text = current?.read;
  const jump = (to: number) => {
    if (!Number.isInteger(to) || to < 0 || to >= count) {
      type(String(page + 1));
      return;
    }
    type(String(to + 1));
    if (to === page) {
      if (to === cited && target.current) target.current.scrollIntoView({ block: "center", inline: "nearest" });
      else box.current?.scrollTo(0, 0);
    }
    move(to);
  };
  useEffect(() => {
    const controller = new AbortController(),
      { signal } = controller;
    set(undefined);
    const load = async () => {
      const range = sectionRange(size, page, mark);
      const bytes = data
        ? data.slice(range.offset, range.offset + range.length)
        : await client.driveRead(item.id, { folderToken, version: item.versionId, range, limit: range.length, signal });
      if (signal.aborted) return;
      try {
        set({ page, read: readSection(bytes, range, page, mark) });
      } catch {
        set({ page, error: "This section isn’t valid UTF-8 text. Download the file to open it in another reader." });
      }
    };
    void load().catch((e) => {
      if (!signal.aborted)
        set({
          page,
          error:
            e instanceof ClientError && ["not_found", "forbidden"].includes(e.code)
              ? "You no longer have access to this version."
              : "Couldn’t open this section. Try again.",
        });
    });
    return () => controller.abort();
  }, [page, size, client, item.id, item.versionId, mark?.offset, mark?.length, data, folderToken, retry]);
  useLayoutEffect(() => {
    if (!text) return;
    if (target.current) target.current.scrollIntoView({ block: "center", inline: "nearest" });
    else box.current?.scrollTo(0, 0);
  }, [text]);
  return (
    <div className="files-reader files-paged">
      <div className="files-reader-tools">
        <div className="files-section-controls">
          <Button size="sm" aria-label="Previous text section" disabled={!page} onClick={() => jump(page - 1)}>
            Previous
          </Button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              jump(Number(input) - 1);
            }}
          >
            <label>
              Section{" "}
              <input
                type="number"
                aria-label="Text section"
                min={1}
                max={count}
                required
                value={input}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => type(e.currentTarget.value)}
              />
            </label>
            <span>of {count.toLocaleString()}</span>
            <Button type="submit" size="sm" aria-label="Go to text section">Go</Button>
          </form>
          <Button size="sm" aria-label="Next text section" disabled={page >= count - 1} onClick={() => jump(page + 1)}>
            Next
          </Button>
        </div>
        <div className="files-section-controls">
          <Button size="sm" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
            Wrap lines
          </Button>
          {cited !== undefined && (
            <Button size="sm" onClick={() => jump(cited)}>
              Line {at!.line}
            </Button>
          )}
        </div>
      </div>
      <div className="files-reader-body" ref={box} tabIndex={0} role="region" aria-label="Text section preview" aria-busy={!current}>
        {!current ? (
          <p className="files-message" role="status">
            Opening section…
          </p>
        ) : text ? (
          <pre className="files-text" data-wrap={wrap}>
            {text.before}
            {text.hit && <mark ref={target}>{text.hit}</mark>}
            {text.after}
          </pre>
        ) : (
          <div className="files-message">
            <p role="alert">{current.error}</p>
            <Button onClick={() => send((i) => i + 1)}>Retry</Button>
          </div>
        )}
      </div>
      <div className="files-edit-foot" role="status">
        {text
          ? `Bytes ${(text.from + 1).toLocaleString()}–${text.to.toLocaleString()} · ${displayBytes(size)} · Read only`
          : "Section " + (page + 1) + " of " + count}
      </div>
    </div>
  );
}
