import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui";
import { ClientError } from "../../client/port";
import { linkPath, type FileLink } from "./attachments";
import { displayBytes } from "./formats";
import { firstByte, InvalidSection, literal, passSize, scanText, searchLimit, type Cursor, type FoundText } from "./section-find";
import "./section-toolbar.css";

export const accessLost = (err: unknown) =>
  err instanceof ClientError && ["forbidden", "not_found", "unauthenticated", "blocked"].includes(err.code);

export function useTextFind(enabled = true) {
  const root = useRef<HTMLDivElement>(null);
  const [finding, open] = useState(false);
  const [found, select] = useState<FoundText>();
  const dismiss = useCallback(() => {
    open(false);
    select(undefined);
  }, []);
  const close = useCallback(() => {
    dismiss();
    requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>("[data-open-find]")?.focus());
  }, [dismiss]);
  useEffect(() => {
    const element = root.current;
    if (!enabled || !element) return;
    const dialog = element.closest("dialog");
    const host: HTMLElement = dialog ?? element;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.target instanceof Element) || e.isComposing || e.target.closest("dialog") !== dialog) return;
      if (!element.contains(e.target) && e.target.closest(".files-side, input, textarea, [contenteditable=true], [role=menu]")) return;
      if (e.key === "Escape" && finding) {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        open(true);
        element.querySelector<HTMLInputElement>(".files-section-find input[type=search]")?.select();
      }
    };
    const hide = () => {
      if (document.hidden) dismiss();
    };
    host.addEventListener("keydown", key);
    document.addEventListener("visibilitychange", hide);
    return () => {
      host.removeEventListener("keydown", key);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [enabled, close, dismiss, finding]);
  const button = enabled ? (
    <Button size="sm" data-open-find="" aria-label="Find in file" aria-keyshortcuts="Control+F Meta+F" onClick={() => open(true)}>
      Find
    </Button>
  ) : null;
  return { root, button, finding, found, select, close, dismiss };
}

export type MatchLink = Required<Pick<FileLink, "workspace" | "id" | "version">>;

function MatchCopy({ link, hit }: { link: MatchLink; hit: FoundText }) {
  const [state, report] = useState<"idle" | "done" | "manual">("idle");
  const path = linkPath({ ...link, at: { line: hit.line, bytes: { offset: hit.offset, length: hit.length } } });
  const href = new URL(path, location.origin).href;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(href);
      report("done");
    } catch {
      report("manual");
    }
  };
  if (state === "manual")
    return (
      <label>
        Copy link
        <input autoFocus readOnly aria-label="Link to match" value={href} onFocus={(e) => e.currentTarget.select()} />
      </label>
    );
  return (
    <Button
      size="sm"
      aria-label="Copy link to match"
      title="Link to this version. Recipients still need access."
      onClick={() => void copy()}
    >
      <span role="status">{state === "done" ? "Link copied" : "Copy link"}</span>
    </Button>
  );
}

interface Props {
  size: number;
  read: Parameters<typeof scanText>[0]["read"];
  link?: MatchLink | undefined;
  onLost?: () => void;
  onHit: (match: FoundText | undefined) => void;
  close: () => void;
}
export function SectionFind({ size, read, link, onLost, onHit, close }: Props) {
  const current = useRef<AbortController>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const [query, type] = useState(""),
    [matchCase, exact] = useState(false),
    [full, complete] = useState(false);
  const [running, busy] = useState(false),
    [started, start] = useState(false);
  const [fault, error] = useState(""),
    [invalid, block] = useState(false);
  const [cursor, advance] = useState<Cursor>(firstByte);
  const [hits, list] = useState<FoundText[]>([]),
    [index, pick] = useState(0);
  const done = cursor.offset === size,
    limit = hits.length >= searchLimit;
  const selected = hits[index];
  const more = started && !done && !invalid && !limit;
  const percent = Math.floor((cursor.offset / size) * 100);
  useLayoutEffect(() => {
    field.current?.focus();
    return () => current.current?.abort();
  }, []);
  function pause() {
    current.current?.abort();
    current.current = undefined;
    busy(false);
  }
  function clear() {
    pause();
    error("");
    block(false);
    list([]);
    pick(0);
    advance(firstByte);
    start(false);
    if (selected) onHit(undefined);
  }
  const go = (shift: number) => {
    if (!hits.length) return;
    const at = (index + shift + hits.length) % hits.length;
    pick(at);
    onHit(hits[at]);
  };
  async function scan() {
    if (!query || current.current || !size || limit || done || invalid) return;
    try {
      literal(query, matchCase);
    } catch {
      error("Enter up to 256 characters on one line.");
      return;
    }
    const controller = new AbortController();
    current.current = controller;
    start(true);
    busy(true);
    error("");
    let length = hits.length;
    try {
      await scanText({
        total: size,
        from: cursor,
        room: searchLimit - length,
        input: query,
        matchCase,
        complete: full,
        read,
        signal: controller.signal,
        onStep: ({ matches, cursor }) => {
          advance(cursor);
          if (!matches.length) return;
          list((prev) => prev.concat(matches));
          if (length === 0) onHit(matches[0]);
          length += matches.length;
        },
      });
    } catch (e) {
      if (controller.signal.aborted) return;
      if (accessLost(e) && onLost) {
        onLost();
        return;
      }
      if (e instanceof InvalidSection) {
        block(true);
        error("Search stopped at invalid UTF-8 text.");
      } else error("Search paused. Check your connection and continue.");
    } finally {
      if (current.current === controller) {
        current.current = undefined;
        busy(false);
      }
    }
  }
  const result = selected
    ? (index + 1).toLocaleString() + " of " + hits.length.toLocaleString() + " · Line " + selected.line.toLocaleString()
    : done
      ? "No matches"
      : running
        ? "Searching…"
        : started
          ? "No matches yet"
          : "";
  const note = done
    ? ""
    : limit
      ? "5,000 matches. Refine your search."
      : started
        ? percent + "% searched"
        : size > passSize
          ? "Up to 32 MiB per pass"
          : "";
  return (
    <div className="files-reader-tools files-section-find" role="search" aria-label="Find in file">
      <div className="files-find-entry">
        <input
          type="search"
          ref={field}
          value={query}
          placeholder="Find in file"
          aria-label="Find text in file"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={256}
          onChange={(e) => {
            clear();
            type(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (selected) go(e.shiftKey ? -1 : 1);
            else void scan();
          }}
        />
        <Button
          size="sm"
          aria-pressed={matchCase}
          aria-label="Match case"
          title="Match case"
          onClick={() => {
            clear();
            exact(!matchCase);
          }}
        >
          Aa
        </Button>
        {running ? (
          <Button size="sm" onClick={pause}>
            Pause
          </Button>
        ) : !started || more ? (
          <Button size="sm" disabled={!query} variant="primary" onClick={() => void scan()}>
            {started ? "Continue" : "Find"}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" aria-label="Close find" onClick={close}>
          Close
        </Button>
      </div>
      {size > passSize && !limit && !done && !invalid && (
        <label>
          <input type="checkbox" checked={full} disabled={running} onChange={(e) => complete(e.target.checked)} />
          Read through end ({displayBytes(size)})
        </label>
      )}
      <span role="status" aria-atomic="true">
        {[result, note].filter(Boolean).join(" · ")}
      </span>
      {selected && (
        <div className="files-find-step">
          <Button size="sm" aria-label="Previous match" disabled={hits.length < 2} onClick={() => go(-1)}>
            Previous
          </Button>
          <Button size="sm" aria-label="Next match" disabled={hits.length < 2} onClick={() => go(1)}>
            Next
          </Button>
          {link && selected.line <= 999999999 && <MatchCopy key={selected.offset} link={link} hit={selected} />}
        </div>
      )}
      {fault && <span role="alert">{fault}</span>}
    </div>
  );
}
