import { Fragment, memo } from "react";
import type { Format } from "./formats";
import { readDelimited, columnLabel } from "./table";
import "./tiles.css";

// Use only the authorized text already in the listing. No source downloads,
// embedded links or evaluation of markup, code or spreadsheet expressions.
function CellSample({ text, tsv }: { text: string; tsv: boolean }) {
  const { rows } = readDelimited(text, tsv);
  const data = rows.slice(0, 7);
  const columns = Math.min(4, Math.max(1, ...data.map((row) => row.length)));
  const visible = Array.from({ length: columns }, (_, i) => i);
  return (
    <span className="files-mini-table" style={{ gridTemplateColumns: "18px repeat(" + columns + ",minmax(0,1fr))" }}>
      <i />
      {visible.map((i) => (
        <i key={i}>{columnLabel(i)}</i>
      ))}
      {data.map((row, n) => (
        <Fragment key={n}>
          <i>{n + 1}</i>
          {visible.map((i) => {
            const value = row[i] ?? "";
            return (
              <span dir="auto" data-numeric={/^[+$£€%-]?\d[\d ,.]*%?$/.test(value)} key={i}>
                {value}
              </span>
            );
          })}
        </Fragment>
      ))}
    </span>
  );
}

const tokens =
  /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\/\/[^\n]*|#[^\n]*|\b(?:as|async|await|bool|break|case|catch|class|const|continue|def|else|enum|export|false|for|from|func|function|if|import|in|interface|let|new|null|package|private|public|return|static|string|struct|switch|throw|true|try|type|var|void|while|yield)\b|\b\d+(?:\.\d+)?\b)/g;
function CodeSample({ text }: { text: string }) {
  return (
    <span className="files-mini-code">
      {text.split(/\r?\n/, 9).map((line, i) => (
        <span key={i}>
          <i>{i + 1}</i>
          <code>
            {line.split(tokens).map((s, n) =>
              n % 2 === 0 ? (
                s
              ) : (
                <span key={n} data-tone={/^[#/]/.test(s) ? "muted" : /^["']/.test(s) ? "string" : /^\d/.test(s) ? "number" : "word"}>
                  {s}
                </span>
              ),
            )}
          </code>
        </span>
      ))}
    </span>
  );
}

function DocumentSample({ text, markdown, slides }: { text: string; markdown: boolean; slides: boolean }) {
  const lines = text.split(/\r?\n/, 12);
  return (
    <span className="files-mini-article" data-slide={slides}>
      {lines.map((line, i) => {
        const heading = markdown ? /^#{1,6}\s+/.exec(line) : null;
        const point = markdown ? /^\s*[-*+]\s+/.exec(line) : null;
        const raw = line.slice(heading?.[0].length ?? point?.[0].length ?? 0);
        const from = markdown
          ? raw
              .replace(/!\[([^\]]{0,90})\]\([^)]*\)/g, "$1")
              .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
              .replace(/\*\*([^*\n]+)\*\*/g, "$1")
          : raw;
        return (
          <span dir="auto" key={i} data-style={heading || (slides && !i) ? "title" : point ? "bullet" : !from.trim() ? "space" : "body"}>
            {from}
          </span>
        );
      })}
    </span>
  );
}

export const TextSample = memo(function TextSample({ text, kind, label, reader }: { text: string } & Format) {
  const excerpt = text.slice(0, 320).replace(/\u0000/g, "\uFFFD");
  return (
    <span className="files-sample" data-kind={kind} aria-hidden="true">
      {reader === "table" ? (
        <CellSample text={excerpt} tsv={label === "TSV"} />
      ) : kind === "code" ? (
        <CodeSample text={excerpt} />
      ) : (
        <DocumentSample text={excerpt.trim()} markdown={reader === "markdown"} slides={kind === "slides"} />
      )}
      <b>{label}</b>
    </span>
  );
});

// This stays legible even when photos or document covers fill the tile.
export function GridFormat({ kind, label, compact }: Format & { compact?: boolean }) {
  return (
    <span className={compact ? "files-row-format" : "files-grid-format"} aria-hidden="true" data-kind={kind}>
      <svg viewBox="0 0 16 19" width="14" height="17" fill="none">
        <path d="M2 0H10L16 6V17Q16 19 14 19H2Q0 19 0 17V2Q0 0 2 0Z" fill="currentColor" />
        <path d="M10 0V5Q10 6 11 6H16Z" fill="white" fillOpacity=".4" />
        <path
          stroke="white"
          strokeWidth="1.1"
          strokeLinejoin="round"
          d={
            kind === "sheet"
              ? "M3.5 8.5H12.5V15H3.5ZM8 9V15M4 11.7H12"
              : kind === "code"
                ? "M6 9 3 12 6 15M10 9 13 12 10 15M9 8 7 16"
                : kind === "slides"
                  ? "M3 8H13V14H3ZM6 16H10"
                  : kind === "image"
                    ? "M2 15 6 10 9 13 11 11 14 15ZM11 8.2V9.5"
                    : kind === "video"
                      ? "M6 8V15L12 11.5Z"
                      : "M3.5 9H12.5M3.5 12H12.5M3.5 15H9"
          }
        />
      </svg>
      <span dir="auto">{label}</span>
    </span>
  );
}
