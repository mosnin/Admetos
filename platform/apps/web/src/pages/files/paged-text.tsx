import { useEffect, useLayoutEffect, useRef, useState, useEffectEvent } from "react";
import { Button, InputField } from "../../components/ui";
import type { DriveItem } from "../../client/types";
import { useClient } from "../../lib/data";
import { displayBytes } from "./formats";
import { pageSize, readSection, sectionRange } from "./text-section";
import type { SourcePosition } from "./citation";
import { accessLost } from "./read-access";
import { SectionFind, useTextFind, type MatchLink } from "./section-toolbar";
import "./paged-text.css";

type Read = ReturnType<typeof readSection>;
type Current = { page: number; read?: Read; error?: string };
interface Props {
  item: DriveItem;
  at?: SourcePosition | undefined;
  link?: MatchLink | undefined;
  data?: ArrayBuffer | undefined;
  folderToken?: string | undefined;
}
export default function PagedText({ item, at, data, folderToken, link }: Props) {
  const client = useClient();
  const size = item.sizeBytes!,
    count = Math.ceil(size / pageSize);
  const original = at?.bytes && at.bytes.offset + at.bytes.length <= size ? at.bytes : undefined;
  const cited = original ? Math.floor(original.offset / pageSize) : undefined;
  const [denied, deny] = useState(false);
  const find = useTextFind(!denied);
  const mark = find.finding ? find.found : original;
  const lost = () => {
    find.dismiss();
    deny(true);
    set(undefined);
  };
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
  const read = (range: ReturnType<typeof sectionRange>, signal: AbortSignal) =>
    data
      ? Promise.resolve(data.slice(range.offset, range.offset + range.length))
      : client.driveRead(item.id, { folderToken, version: item.versionId, range, limit: range.length, signal });
  useEffect(() => {
    if (data) return;
    const change = () => {
      if (document.hidden) {
        set(undefined);
      } else send((i) => i + 1);
    };
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, [data]);
  const readPage = useEffectEvent(read);
  const accessChanged = useEffectEvent(lost);
  useEffect(() => {
    if (denied || (!data && document.hidden)) return;
    const controller = new AbortController(),
      { signal } = controller;
    set(undefined);
    const load = async () => {
      const range = sectionRange(size, page, mark);
      const bytes = await readPage(range, signal);
      if (signal.aborted || (!data && document.hidden)) return;
      try {
        set({ page, read: readSection(bytes, range, page, mark) });
      } catch {
        set({ page, error: "This section isn’t valid UTF-8 text. Download the file to open it in another reader." });
      }
    };
    void load().catch((e) => {
      if (signal.aborted || (!data && document.hidden)) return;
      if (accessLost(e)) {
        accessChanged();
        return;
      }
      set({ page, error: "Couldn’t open this section. Try again." });
    });
    return () => controller.abort();
  }, [denied, page, size, client, item.id, item.versionId, mark, data, folderToken, retry]);
  useLayoutEffect(() => {
    if (!text) return;
    if (target.current) target.current.scrollIntoView({ block: "center", inline: "nearest" });
    else box.current?.scrollTo(0, 0);
  }, [text]);
  return (
    <div ref={find.root} className="files-reader files-paged">
      {find.finding ? (
        <SectionFind
          size={size}
          link={link}
          read={read}
          onLost={lost}
          onHit={(hit) => {
            find.select(hit);
            if (hit) jump(Math.floor(hit.offset / pageSize));
          }}
          close={find.close}
        />
      ) : (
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
                <InputField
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
              <Button type="submit" size="sm" aria-label="Go to text section">
                Go
              </Button>
            </form>
            <Button size="sm" aria-label="Next text section" disabled={page >= count - 1} onClick={() => jump(page + 1)}>
              Next
            </Button>
          </div>
          <div className="files-section-controls">
            {find.button}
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
      )}
      <div
        className="files-reader-body"
        ref={box}
        tabIndex={0}
        role="region"
        aria-label="Text section preview"
        aria-busy={!denied && !current}
      >
        {denied ? (
          <div className="files-message">
            <p role="alert">You no longer have access to this version.</p>
            <Button onClick={() => deny(false)}>Retry</Button>
          </div>
        ) : !current ? (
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
