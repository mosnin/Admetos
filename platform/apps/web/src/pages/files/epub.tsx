import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Select } from "../../components/ui";
import type { DriveItem } from "../../client/types";
import { Zoom } from "./zoom";
import { SectionFind, useTextFind } from "./section-toolbar";
import { sourceOffsets } from "./text-section";
import { usePosition } from "./position";
import type { Book, BookResult } from "./epub-data";
import "./epub.css";

// One search across all chapters. Map a matched UTF-8 byte position back
// to the chapter being displayed without sending search terms anywhere.
function encode(book: Book) {
  const encoder = new TextEncoder();
  const starts: number[] = [];
  let total = 0;
  const sections = book.chapters.map((c) => {
    const text = encoder.encode(c.text);
    starts.push(total);
    total += text.length + 2;
    return text;
  });
  const data = new Uint8Array(total - 2).fill(10);
  sections.forEach((part, i) => data.set(part, starts[i]));
  return { data, starts };
}

function Publication({ book, item }: { book: Book; item?: DriveItem }) {
  const { chapters, title, author, skipped } = book;
  const [index, set] = useState(0);
  const [zoom, scale] = useState(1);
  const position = usePosition(item, "page");
  const [touched, touch] = useState(false);
  const last = position.saved;
  const resume = !touched && last && last > 1 && last <= chapters.length ? last : undefined;
  const find = useTextFind();
  const encoded = useMemo(() => (find.finding ? encode(book) : undefined), [book, find.finding]);
  const at = useMemo(() => {
    const hit = find.found;
    if (!encoded || !hit) return;
    const after = encoded.starts.findIndex((offset) => offset > hit.offset);
    const page = (after < 0 ? encoded.starts.length : after) - 1;
    const offset = encoded.starts[page]!;
    const mark = sourceOffsets(encoded.data.subarray(offset, (encoded.starts[page + 1] ?? encoded.data.length + 2) - 2), {
      offset: hit.offset - offset,
      length: hit.length,
    });
    return mark && { page, ...mark };
  }, [encoded, find.found]);
  const frame = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLElement>(null);
  if (at && (!touched || at.page !== index)) {
    touch(true);
    set(at.page);
  }
  useEffect(() => {
    if (!at) return;
    mark.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [at]);
  const current = at?.page ?? index;
  const go = (target: number) => {
    if (target < 0 || target >= chapters.length) return;
    set(target);
    touch(true);
    position.write(target === 0 ? null : target + 1);
    if (frame.current) frame.current.scrollTop = 0;
  };
  const chapter = chapters[current]!;
  const text = chapter.text;
  const heading = chapter.title;
  const hasHeading = heading && (text === heading || text.startsWith(heading + "\n\n"));
  const start = hasHeading ? Math.min(text.length, heading.length + 2) : 0;
  const passage = (left: number, right: number) => {
    if (!at || at.start < left || at.end > right) return text.slice(left, right);
    return (
      <>
        {text.slice(left, at.start)}
        <mark ref={mark}>{text.slice(at.start, at.end)}</mark>
        {text.slice(at.end, right)}
      </>
    );
  };
  const label = "Chapter " + (current + 1) + " of " + chapters.length;
  return (
    <div ref={find.root} className="files-reader files-epub">
      {find.finding && encoded ? (
        <SectionFind
          size={encoded.data.length}
          read={({ offset, length }) => Promise.resolve(encoded.data.slice(offset, offset + length).buffer)}
          onHit={find.select}
          close={find.close}
        />
      ) : (
        <div className="files-reader-tools files-epub-controls">
          <div>
            <Button size="sm" aria-label="Previous chapter" disabled={current === 0} onClick={() => go(current - 1)}>
              Previous
            </Button>
            <Select aria-label="Chapter" value={current} onValueChange={(nextValue) => go(Number(nextValue))}>
              {chapters.map((ch, i) => (
                <option key={i} value={i}>
                  {i + 1 + ". " + (ch.title || "Chapter " + (i + 1))}
                </option>
              ))}
            </Select>
            <Button size="sm" aria-label="Next chapter" disabled={current + 1 === chapters.length} onClick={() => go(current + 1)}>
              Next
            </Button>
          </div>
          <div>
            {find.button}
            <Zoom value={zoom} onChange={scale} />
          </div>
          {resume && (
            <Button size="sm" onClick={() => go(resume - 1)}>
              Continue at chapter {resume}
            </Button>
          )}
        </div>
      )}
      <div
        ref={frame}
        className="files-reader-body"
        tabIndex={0}
        role="region"
        aria-label="Book text"
        onKeyDown={(e) => {
          if (find.finding || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !["ArrowLeft", "ArrowRight"].includes(e.key)) return;
          e.preventDefault();
          e.stopPropagation();
          go(current + (e.key === "ArrowRight" ? 1 : -1));
        }}
      >
        <article className="files-paper">
          <div className="files-epub-meta">
            <div>
              <strong dir="auto">{title || "EPUB"}</strong>
              {author && <span dir="auto">{author}</span>}
            </div>
            <div>
              <span role="status">{label}</span>
              <span>Text only</span>
            </div>
          </div>
          {skipped > 0 && (
            <p className="files-epub-skipped">
              {skipped} {skipped === 1 ? "section omitted" : "sections omitted"}. Open the original for images and layout.
            </p>
          )}
          <div className="files-epub-text" dir="auto" style={{ fontSize: 18 * zoom + "px" }}>
            {heading && <h2>{hasHeading ? passage(0, heading.length) : heading}</h2>}
            {passage(start, text.length)}
          </div>
        </article>
      </div>
    </div>
  );
}

export default function Epub({ source, item }: { source: BookResult; item?: DriveItem }) {
  if ("book" in source) return <Publication book={source.book} item={item} />;
  return (
    <p className="files-message" role="status">
      {source.problem === "protected"
        ? "This publication includes rights or encryption information. Open it in your authorized reader."
        : source.problem === "limit"
          ? "This publication exceeds the text preview limits. Open the original in your e-book reader."
          : "No supported chapters were found. Open the original in a compatible EPUB reader."}
    </p>
  );
}
