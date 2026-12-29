import StaticFrame from "./static-frame";
import { sourcePosition } from "./citation";
import { useSearchParams } from "react-router";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/ui";
import type { Token, Tokens } from "marked";
import type { Fragment as Piece } from "./text.worker";
import TextWorker from "./text.worker?worker";
import { ReviewPaper } from "./review";

/** Deliberately ignore markup and remote images. Never use innerHTML for a file. */
function prose(tokens: Token[], depth = 0): ReactNode {
  if (depth > 24) return null;
  return tokens.map((token, i) => {
    const nested = (child: Token[] = ("tokens" in token && token.tokens) || []) => prose(child, depth + 1);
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
                {item.task && <input type="checkbox" checked={item.checked} readOnly />} {nested(item.tokens)}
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
        return /^https?:\/\//i.test(token.href) ? (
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
  version,
  allowCopy=true,
  text,
  ext,
  markdown = false,
  code = false,
  action,
}: {
  version?: string;
  allowCopy?:boolean;
  action?: React.ReactNode;
  text: string;
  ext: string;
  markdown?: boolean;
  code?: boolean;
}) {
  const [params] = useSearchParams();
  const cited = sourcePosition(params, version)?.line;
  const [source, setSource] = useState(!!cited);
  const [showCitation, show] = useState(!!cited);
  const mark = useRef<HTMLElement>(null);
  const [frame, showFrame] = useState(false);
  const html = code && (ext === "html" || ext === "htm") && text.length <= 1024 ** 2 && text.length > 0;
  const [wrap, setWrap] = useState(!code);
  const [copy, setCopy] = useState("Copy text");
  const [parsed, setParsed] = useState<{ input: string; tokens: Token[] | Piece[] } | null>(null);
  useEffect(() => {
    if ((!markdown && !code) || !text || text.length > 180000) return;
    const worker = new TextWorker();
    const timer = setTimeout(() => worker.terminate(), 3000);
    worker.onmessage = ({ data }) => {
      setParsed({ input: text, tokens: data });
      worker.terminate();
      clearTimeout(timer);
    };
    worker.onerror = () => worker.terminate();
    worker.postMessage({ text, ext, markdown });
    return () => {
      clearTimeout(timer);
      worker.terminate();
    };
  }, [text, ext, markdown, code]);
  const tokens = parsed?.input === text ? parsed.tokens : undefined;
  const rendered = markdown && !source && tokens?.length;
  const lines = text.split(/\r\n?|\n/).length;
  const active = !!cited && !!showCitation && !rendered && !frame && cited <= lines;
  useEffect(() => {
    if (active) mark.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [active, cited, wrap]);
  const at = active ? lineOffset(text, cited) : undefined;
  return (
    <div className="files-reader">
      <div className="files-reader-tools">
        {code && (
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
        {markdown && !!tokens?.length && (
          <Button variant="ghost" size="sm" onClick={() => setSource(!source)}>
            {source ? "Preview" : "Source"}
          </Button>
        )}
        {html && (
          <Button size="sm" aria-pressed={frame} onClick={() => showFrame(!frame)}>
            {frame ? "Back to source" : "Preview HTML"}
          </Button>
        )}
        {html && frame && <span>Static view · scripts, links, forms and remote content disabled</span>}
        {!rendered && !frame && (
          <Button variant="ghost" size="sm" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
            {wrap ? "Unwrap" : "Wrap"}
          </Button>
        )}
        {allowCopy&&<Button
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
        </Button>}
        {action}
      </div>
      <div className="files-reader-body">
        {html && frame ? (
          <StaticFrame html={text} />
        ) : !text ? (
          <p className="files-message">Empty file</p>
        ) : rendered ? (
          <ReviewPaper>{prose(tokens as Token[])}</ReviewPaper>
        ) : (
          <div className="files-source">
            {code && !wrap && lines <= 5000 && (
              <pre className="files-lines" aria-hidden>
                {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
              </pre>
            )}
            <pre className="files-text" data-wrap={wrap}>
              {at ? (
                <>
                  {text.slice(0, at.start)}
                  <mark ref={mark}>{text.slice(at.start, at.end)}</mark>
                  {text.slice(at.end)}
                </>
              ) : code && tokens?.length ? (
                (tokens as Piece[]).map((t, i) => (
                  <span key={i} data-token={t.token}>
                    {t.text}
                  </span>
                ))
              ) : (
                text
              )}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
