import { SectionFind, useTextFind, type MatchLink } from "./section-toolbar";
import { sourceOffsets } from "./text-section";
import NotebookView from "./notebook";
import StaticFrame from "./static-frame";
import VectorImage from "./vector-image";
import { sourcePosition } from "./citation";
import { useSearchParams } from "react-router";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode, useEffectEvent } from "react";
import { Button, CheckField } from "../../components/ui";
import type { Token, Tokens } from "marked";
import type { Fragment as Piece } from "./text.worker";
import type { OfflineFiles } from "../../lib/offline-files";
import { readTextTokens } from "./text-reader";
import { ReviewPaper } from "./review";
import { useFileReview } from "../../lib/file-review";
import { normalizedSource, sourceSelection, validSource, type SourceRange } from "./source-selection";

/** Deliberately ignore markup and remote images. Never use innerHTML for a file. */
function prose(tokens: Token[], depth = 0, links = true): ReactNode {
  if (depth > 24) return null;
  return tokens.map((token, i) => {
    const nested = (child: Token[] = ("tokens" in token && token.tokens) || []) => prose(child, depth + 1, links);
    switch (token.type) {
      case "heading": {
        const heading = token as Tokens.Heading;
        const Title = (["h1", "h2", "h3", "h4", "h5", "h6"] as const)[heading.depth - 1] ?? "h2";
        return <Title key={i}>{nested()}</Title>;
      }
      case "paragraph":
        return <p key={i}>{nested()}</p>;
      case "strong":
        return <strong key={i}>{nested()}</strong>;
      case "em":
        return <em key={i}>{nested()}</em>;
      case "del":
        return <del key={i}>{nested()}</del>;
      case "br":
        return <br key={i} />;
      case "hr":
        return <hr key={i} />;
      case "blockquote":
        return <blockquote key={i}>{nested()}</blockquote>;
      case "codespan":
        return <code key={i}>{token.text}</code>;
      case "code":
        return (
          <pre key={i}>
            <code>{token.text}</code>
          </pre>
        );
      case "list": {
        const list = token as Tokens.List;
        const List = list.ordered ? "ol" : "ul";
        return (
          <List key={i}>
            {list.items.map((item, index) => (
              <li key={index}>
                {item.task && <CheckField checked={item.checked} readOnly />} {nested(item.tokens)}
              </li>
            ))}
          </List>
        );
      }
      case "table": {
        const table = token as Tokens.Table;
        return (
          <div className="files-scroll" key={i}>
            <table>
              <thead>
                <tr>
                  {table.header.map((cell, x) => (
                    <th key={x}>{nested(cell.tokens)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((row, y) => (
                  <tr key={y}>
                    {row.map((cell, x) => (
                      <td key={x}>{nested(cell.tokens)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case "link":
        return links && /^https?:\/\//i.test(token.href) ? (
          <a key={i} href={token.href} target="_blank" rel="noopener noreferrer">
            {nested()}
          </a>
        ) : (
          <Fragment key={i}>{nested()}</Fragment>
        );
      case "image":
        return <span key={i}>[{token.text || "Image"}]</span>;
      case "text":
        return <Fragment key={i}>{token.tokens ? nested() : token.text}</Fragment>;
      case "space":
        return null;
      default:
        return <Fragment key={i}>{token.raw}</Fragment>;
    }
  });
}

// Keep syntax colour on both sides of a source comment. Highlight its
// exact contents as a single mark even when a token spans the boundary.
function codeSlice(tokens: Piece[], from: number, to: number) {
  const parts: ReactNode[] = [];
  let position = 0;
  for (const part of tokens) {
    if (position >= to) break;
    const end = position + part.text.length;
    if (end > from && end > position) {
      const value = part.text.slice(Math.max(0, from - position), to - position);
      parts.push(
        <span key={position} data-token={part.token}>
          {value}
        </span>,
      );
    }
    position = end;
  }
  return parts;
}

function lineOffset(text: string, line: number) {
  const breaks = /\r\n?|\n/g;
  let start = 0;
  for (let i = 1; i < line; i++) {
    if (!breaks.exec(text)) return;
    start = breaks.lastIndex;
  }
  return { start, end: breaks.exec(text)?.index ?? text.length };
}

export function TextView({
  offline,
  version,
  link,
  allowCopy = true,
  text,
  ext,
  markdown = false,
  code = false,
  action,
}: {
  offline?: OfflineFiles;
  version?: string;
  link?: MatchLink | undefined;
  allowCopy?: boolean;
  action?: React.ReactNode;
  text: string;
  ext: string;
  markdown?: boolean;
  code?: boolean;
}) {
  const review = useFileReview();
  const target = version && version === review?.target?.versionId ? review.target : undefined;
  const saved = useMemo(() => normalizedSource(text), [text]);
  const passage = target?.source;
  const pre = useRef<HTMLPreElement>(null);
  const picked = useRef<SourceRange | undefined>(undefined);
  const [prompt, explain] = useState("");
  const [params] = useSearchParams();
  const position = sourcePosition(params, version);
  const cited = position?.line;
  const find = useTextFind(!!text);
  const [source, setSource] = useState(!!(cited || passage));
  const [showCitation, show] = useState(!!cited);
  const mark = useRef<HTMLElement>(null);
  const [previewOpen, showFrame] = useState(false);
  const small = code && text.length <= 1024 ** 2 && text.length > 0;
  const html = small && (ext === "html" || ext === "htm");
  const svg = small && ext === "svg";
  const notebook = code && ext === "ipynb" && !!text;
  const bookOpen = notebook && !source && !find.finding;
  const frame = bookOpen || ((html || svg) && previewOpen && !find.finding);
  const revealPassage = useEffectEvent(() => {
    if (target?.source || target?.paragraph) find.dismiss();
    if (target?.source) {
      showFrame(false);
      setSource(true);
      show(false);
    } else if (target?.paragraph) {
      setSource(false);
      show(false);
    }
  });
  useEffect(() => {
    const frame = requestAnimationFrame(revealPassage);
    return () => cancelAnimationFrame(frame);
  }, [target]);
  const [wrap, setWrap] = useState(!code);
  const [copy, setCopy] = useState("Copy text");
  const [parsed, setParsed] = useState<{ input: string; tokens: Token[] | Piece[] } | null>(null);
  const readable = (markdown || code) && !bookOpen && !!text && text.length <= 180000;
  useEffect(() => {
    if (!readable) return;
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (tokens: Token[] | Piece[]) => {
      if (!signal.aborted) setParsed({ input: text, tokens });
    };
    void readTextTokens({ text: saved, ext, markdown }, signal, offline).then(
      ({ tokens }) => finish(tokens),
      () => finish([]),
    );
    return () => controller.abort();
  }, [text, saved, ext, markdown, readable, offline]);
  const tokens = parsed?.input === text ? parsed.tokens : undefined;
  const pieces = code && tokens?.length ? (tokens as Piece[]) : undefined;
  const pending = markdown && readable && !tokens;
  const rendered = markdown && !source && !find.finding && (pending || !!tokens?.length);
  const lines = useMemo(() => saved.split("\n").length, [saved]);
  const active = !find.finding && !!cited && !!showCitation && !rendered && !frame && cited <= lines;
  const highlighted = !find.finding && passage && !active && !rendered && !frame && validSource(saved, passage) ? passage : undefined;
  const canSelect = !find.finding && !!(version && saved && allowCopy && review?.canComment && !rendered && !frame);
  const [selectionContext, setSelectionContext] = useState({ canSelect, saved });
  if (selectionContext.canSelect !== canSelect || selectionContext.saved !== saved) {
    setSelectionContext({ canSelect, saved });
    explain("");
  }
  useEffect(() => {
    picked.current = undefined;
    if (!canSelect) return;
    // Remember the previous selection briefly while a toolbar button gains
    // focus. A pointer down in the text or selecting elsewhere clears it.
    const root = pre.current;
    if (!root) return;
    const capture = () => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed) return;
      picked.current = sourceSelection(root, saved);
      if (picked.current) explain("");
    };
    const clear = (e: Event) => {
      if (e.target instanceof Element && e.target.closest("[data-comment-passage]")) return;
      picked.current = undefined;
    };
    document.addEventListener("selectionchange", capture);
    document.addEventListener("pointerdown", clear, true);
    return () => {
      document.removeEventListener("selectionchange", capture);
      document.removeEventListener("pointerdown", clear, true);
    };
  }, [canSelect, saved]);
  const comment = () => {
    const range = (pre.current && sourceSelection(pre.current, saved)) || picked.current;
    if (!range || !validSource(saved, range)) {
      explain("Select up to 65,536 characters in the source first.");
      return;
    }
    picked.current = undefined;
    document.getSelection()?.removeAllRanges();
    explain("");
    review?.comment({ source: range });
  };
  const bytes = find.finding ? find.found : active ? position?.bytes : undefined;
  const needData = find.finding || !!bytes;
  const encoded = useMemo(() => (needData ? new TextEncoder().encode(text) : undefined), [needData, text]);
  const located = bytes && encoded ? sourceOffsets(encoded, bytes) : undefined;
  const at = located ?? (highlighted ? { start: highlighted.from, end: highlighted.to } : active ? lineOffset(saved, cited) : undefined);
  const start = at?.start, end = at?.end;
  useEffect(() => {
    if (start !== undefined) mark.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [start, end, wrap, target, tokens]);
  return (
    <div className="files-reader" ref={find.root}>
      {find.finding && encoded ? (
        <SectionFind
          size={encoded.length}
          link={link}
          read={({ offset, length }) => Promise.resolve(encoded.slice(offset, offset + length).buffer)}
          onHit={find.select}
          close={find.close}
        />
      ) : (
        <div className="files-reader-tools files-text-tools">
          {/* Keep the Edit button still while the Markdown worker fills the toolbar. */}
          {action}
          {find.button}
          {code && !bookOpen && (
            <span>
              {ext.toUpperCase()} · {lines.toLocaleString()} {lines === 1 ? "line" : "lines"}
            </span>
          )}
          {cited && cited <= lines && (
            <Button
              size="sm"
              aria-pressed={active}
              onClick={() => {
                showFrame(false);
                setSource(true);
                show(!active);
              }}
            >
              Line {cited}
            </Button>
          )}
          {markdown && (pending || !!tokens?.length) && (
            <Button variant="ghost" size="sm" onClick={() => setSource(!source)}>
              {source ? "Preview" : "Source"}
            </Button>
          )}
          {notebook && (
            <Button size="sm" aria-pressed={bookOpen} onClick={() => setSource(!source)}>
              {bookOpen ? "View JSON source" : "View notebook"}
            </Button>
          )}
          {(html || svg) && (
            <Button size="sm" aria-pressed={frame} onClick={() => showFrame(!frame)}>
              {frame ? "Back to source" : svg ? "Preview SVG" : "Preview HTML"}
            </Button>
          )}
          {html && frame && <span>Static view · scripts, links, forms and remote content disabled</span>}
          {!rendered && !frame && (
            <Button variant="ghost" size="sm" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
              {wrap ? "Unwrap" : "Wrap"}
            </Button>
          )}
          {canSelect && (
            <Button data-comment-passage="" variant="ghost" size="sm" onMouseDown={(e) => e.preventDefault()} onClick={comment}>
              Comment on selection
            </Button>
          )}
          {highlighted && (
            <Button size="sm" variant="ghost" onClick={() => review?.clear()}>
              Clear highlight
            </Button>
          )}
          {prompt && canSelect && <span role="status">{prompt}</span>}
          {passage && !validSource(saved, passage) && <span role="status">This location is unavailable in the original text.</span>}
          {allowCopy && !bookOpen && (
            <Button
              size="sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(text);
                  setCopy("Copied");
                } catch {
                  setCopy("Copy unavailable");
                }
                setTimeout(() => setCopy("Copy text"), 1800);
              }}
            >
              {copy}
            </Button>
          )}
        </div>
      )}
      <div className="files-reader-body">
        {bookOpen ? (
          <NotebookView raw={text} offline={offline} allowCopy={allowCopy} prose={(tokens) => prose(tokens, 0, false)} />
        ) : html && frame ? (
          <StaticFrame html={text} offline={offline} />
        ) : svg && frame ? (
          <VectorImage svg={text} offline={offline} />
        ) : !text ? (
          <p className="files-message">Empty file</p>
        ) : rendered && pending ? (
          <p className="files-message" role="status">
            Formatting Markdown…
          </p>
        ) : rendered ? (
          <ReviewPaper>{prose(tokens as Token[])}</ReviewPaper>
        ) : (
          <div className="files-source">
            {code && !wrap && lines <= 5000 && (
              <pre className="files-lines" aria-hidden>
                {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
              </pre>
            )}
            <pre className="files-text" ref={pre} data-wrap={wrap}>
              {at ? (
                <>
                  {pieces ? codeSlice(pieces, 0, at.start) : saved.slice(0, at.start)}
                  <mark ref={mark}>{saved.slice(at.start, at.end)}</mark>
                  {pieces ? codeSlice(pieces, at.end, saved.length) : saved.slice(at.end)}
                </>
              ) : pieces ? (
                codeSlice(pieces, 0, saved.length)
              ) : (
                saved
              )}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
