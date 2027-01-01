import { InlineAction } from "../../components/actions";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Token } from "marked";
import { Button, Input, Select } from "../../components/ui";
import type { OfflineFiles } from "../../lib/offline-files";
import type { Notebook, NotebookCell, Result } from "./notebook-data";
import { readTextTokens } from "./text-reader";
import "./notebook.css";

const pageSize = 15;
const types = { code: "Code", markdown: "Markdown", raw: "Raw text" };
type Prose = (tokens: Token[]) => ReactNode;
function Output({ result }: { result: Result }) {
  const [failed, fail] = useState(false);
  if (result.kind === "omitted" || failed) return <p className="files-cell-omitted">This saved output is unavailable here.</p>;
  if (result.kind === "image")
    return <picture className="contents"><img decoding="async" src={result.src} alt={result.label} loading="lazy" draggable={false} onError={() => fail(true)} /></picture>;
  return <pre data-error={result.kind === "error"}>{result.text}</pre>;
}
function Cell({ cell, prose, allowCopy }: { cell: NotebookCell; prose: Prose; allowCopy: boolean }) {
  const [expanded, expand] = useState(true);
  const [copied, copy] = useState("");
  const title = "Cell " + cell.index;
  const id = "cell-" + cell.index;
  const count = cell.outputs.length;
  const outputLabel = (expanded ? "Hide " : "Show ") + count + (count === 1 ? " saved output" : " saved outputs");
  const code = cell.type === "code";
  return (
    <article className="files-notebook-cell" aria-label={title} data-type={cell.type}>
      <div className="files-cell-label">
        <strong>{title}</strong>
        <span>{types[cell.type]}</span>
        {code && <span>{cell.count === undefined ? "No saved run" : "Run " + cell.count}</span>}
        {allowCopy && code && cell.source && (
          <InlineAction
            type="button"
            className="files-link"
            aria-label={"Copy code from " + title}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(cell.source);
                copy("Copied");
              } catch {
                copy("Copy unavailable");
              }
            }}
          >
            Copy code
          </InlineAction>
        )}
        {copied && <span role="status">{copied}</span>}
      </div>
      {cell.tokens ? (
        <div className="files-paper files-cell-notes">{prose(cell.tokens)}</div>
      ) : (
        <pre tabIndex={0} aria-label={"Source for " + title} className="files-text files-cell-source" data-wrap="true">
          {cell.code
            ? cell.code.map((piece, i) => (
                <span key={i} data-token={piece.token}>
                  {piece.text}
                </span>
              ))
            : cell.source || "Empty cell"}
        </pre>
      )}
      {count > 0 && (
        <div className="files-cell-results">
          <InlineAction
            type="button"
            className="files-link"
            aria-expanded={expanded}
            aria-label={outputLabel + " for " + title}
            onClick={() => expand(!expanded)}
          >
            {outputLabel}
          </InlineAction>
          {expanded && (
            <div className="files-cell-data" data-cell={id}>
              {cell.outputs.map((out, i) => (
                <Output key={i} result={out} />
              ))}
            </div>
          )}
        </div>
      )}
    </article>
  );
}
function includes(s: string, q: string) {
  return s.toLowerCase().includes(q);
}
function filter(cell: NotebookCell, kind: string, q: string) {
  const match =
    kind === "all" ||
    kind === cell.type ||
    (kind === "output" && cell.outputs.length > 0) ||
    (kind === "error" && cell.outputs.some((r) => r.kind === "error"));
  return (
    match &&
    (!q ||
      includes(cell.source, q) ||
      cell.outputs.some((result) => ("text" in result ? includes(result.text, q) : "label" in result && includes(result.label, q))))
  );
}
export default function NotebookView({
  raw,
  offline,
  prose,
  allowCopy,
}: {
  raw: string;
  offline?: OfflineFiles;
  prose: Prose;
  allowCopy: boolean;
}) {
  const [value, store] = useState<{ source: string; book?: Notebook }>();
  const [kind, choose] = useState("all");
  const [match, query] = useState("");
  const [page, turn] = useState(0);
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readTextTokens({ text: raw, ext: "ipynb", markdown: false, notebook: true }, signal, offline).then(
      ({ notebook }) => {
        if (!signal.aborted) store({ source: raw, book: notebook });
      },
      () => {
        if (!signal.aborted) store({ source: raw });
      },
    );
    return () => controller.abort();
  }, [raw, offline]);
  const book = value?.source === raw ? value.book : undefined;
  const shown = useMemo(() => {
    const q = match.trim().toLowerCase();
    return book?.cells.filter((cell) => filter(cell, kind, q)) ?? [];
  }, [book, match, kind]);
  useEffect(() => {
    area.current?.scrollTo(0, 0);
  }, [page, match, kind]);
  if (value?.source !== raw)
    return (
      <p className="files-message" role="status">
        Opening notebook…
      </p>
    );
  if (!book)
    return (
      <p className="files-message" role="alert">
        This notebook could not be displayed. Choose View JSON source to read the file. The cell view supports notebooks in version 4 with
        up to 500 cells.
      </p>
    );
  const total = book.cells.length;
  const pages = Math.ceil(shown.length / pageSize);
  const clear = () => {
    turn(0);
    query("");
    choose("all");
  };
  return (
    <section className="files-notebook files-reader" aria-label="Notebook preview">
      <div className="files-reader-tools files-notebook-controls">
        <Input
          type="search"
          placeholder="Filter cells"
          aria-label="Filter cells"
          maxLength={150}
          value={match}
          onChange={(e) => {
            query(e.target.value);
            turn(0);
          }}
        />
        <Select
          aria-label="Cell type"
          value={kind}
          onValueChange={(nextValue) => {
            choose(nextValue);
            turn(0);
          }}
        >
          <option value="all">All cells</option>
          <option value="code">Code</option>
          <option value="markdown">Markdown</option>
          <option value="raw">Raw text</option>
          <option value="output">With output</option>
          <option value="error">With errors</option>
        </Select>
        {(match || kind !== "all") && (
          <Button variant="ghost" size="sm" onClick={clear}>
            Clear filters
          </Button>
        )}
        <span role="status">
          {shown.length === total ? total : shown.length + " of " + total} {total === 1 ? "cell" : "cells"}
        </span>
        {pages > 1 && (
          <div className="files-notebook-page">
            <Button size="sm" aria-label="Previous cells" disabled={page === 0} onClick={() => turn(page - 1)}>
              Previous
            </Button>
            <span role="status">
              {page + 1} of {pages}
            </span>
            <Button size="sm" aria-label="Next cells" disabled={page + 1 >= pages} onClick={() => turn(page + 1)}>
              Next
            </Button>
          </div>
        )}
      </div>
      <div className="files-reader-body" role="region" tabIndex={0} aria-label="Notebook cells" ref={area}>
        <div className="files-notebook-page-body">
          <div className="files-notebook-note">
            <strong>{book.language ? <bdi>{book.language}</bdi> : "Jupyter"} · Notebook</strong>
            <p>Code does not run here. Saved results may be out of date.{book.omitted ? " Some outputs are hidden." : ""}</p>
          </div>
          {shown.slice(page * pageSize, (page + 1) * pageSize).map((cell) => (
            <Cell key={cell.index} cell={cell} prose={prose} allowCopy={allowCopy} />
          ))}
          {!shown.length && <p className="files-message">{total ? "No cells match these filters." : "This notebook has no cells."}</p>}
        </div>
      </div>
    </section>
  );
}
