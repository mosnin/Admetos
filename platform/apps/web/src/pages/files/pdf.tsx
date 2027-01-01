import { Pencil as JigPencil, X as JigX } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import { getDocument, GlobalWorkerOptions, PDFWorker, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { Button, Input, InputField } from "../../components/ui";
import type { DriveItem } from "../../client/types";
import { useFileMatchLocation, useFileReview } from "../../lib/file-review";
import type { MatchLink } from "./section-toolbar";
import { PositionLink } from "./position-link";
import { RegionAction, RegionOverlay } from "./review";
import { SymbolIcon } from "./symbol";
import { PageText, useRecognizedPages } from "./recognized";
import type { FileRegion } from "@admetos/collab/files";
import { Zoom } from "./zoom";
import { canAnnotate, pageAnnotations, readFields, offlinePdfWorker } from "./pdf-fields";
import { usePosition } from "./position";
import { pdfTransport, usePdfAccess } from "./pdf-transport";
import type { PdfSource } from "./pdf-parts";
import { displayBytes } from "./formats";
import "./pdf.css";

GlobalWorkerOptions.workerSrc = worker;
export { warmPdf } from "./pdf-fields";
type Doc = PDFDocumentProxy;
type Mode = "pages" | "outline" | "find";
const words = async (p: PDFPageProxy) => {
  const data = await p.getTextContent();
  return data.items.map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : "")).join("");
};

/** Rasterize visible thumbnails only. The rail has a bounded number of
 * canvases, even for a PDF with thousands of pages. */
function Thumb({ doc, n }: { doc: Doc; n: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    let live = true,
      cancel: (() => void) | undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        void doc
          .getPage(n)
          .then(async (page) => {
            if (!live) return;
            const raw = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: Math.min(232 / raw.width, 290 / raw.height) });
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            const annotationMode = await pageAnnotations(doc, page);
            if (!live) return;
            const task = page.render({ canvas, viewport, annotationMode });
            cancel = () => task.cancel();
            await task.promise;
          })
          .catch(() => {});
      },
      { rootMargin: "120px" },
    );
    observer.observe(canvas);
    return () => {
      live = false;
      observer.disconnect();
      cancel?.();
    };
  }, [doc, n]);
  return <canvas aria-hidden="true" ref={ref} width={116} height={150} />;
}
function Pages({ doc, page, go }: { doc: Doc; page: number; go: (n: number) => void }) {
  const group = 20;
  const [start, index] = useState(Math.floor((page - 1) / group) * group);
  const ref = useRef<HTMLDivElement>(null);
  const [lastPage, seen] = useState(page);
  if (lastPage !== page) {
    seen(page);
    index(Math.floor((page - 1) / group) * group);
  }
  useEffect(() => {
    ref.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [page, start]);
  return (
    <div className="pdf-thumbs" ref={ref}>
      {start > 0 && (
        <Button size="sm" onClick={() => index(start - group)}>
          Earlier pages
        </Button>
      )}
      {Array.from({ length: Math.min(doc.numPages - start, group) }, (_, i) => i + 1 + start).map((n) => (
        <RowAction
          className="pdf-thumb"
          key={n}
          aria-label={"Go to page " + n}
          aria-current={page === n ? "page" : undefined}
          onClick={() => go(n)}
        >
          <Thumb doc={doc} n={n} />
          <span>{n}</span>
        </RowAction>
      ))}
      {start + group < doc.numPages && (
        <Button size="sm" onClick={() => index(start + group)}>
          More pages
        </Button>
      )}
    </div>
  );
}
type OutlineNode = { title: string; dest: string | unknown[] | null; items?: OutlineNode[] };
function Outline({ doc, go }: { doc: Doc; go: (n: number) => void }) {
  const [links, set] = useState<{ title: string; level: number; dest: OutlineNode["dest"] }[]>();
  const [error, fail] = useState(false);
  useEffect(() => {
    let alive = true;
    const items: NonNullable<typeof links> = [];
    function walk(nodes: OutlineNode[], level: number) {
      if (level > 12) return;
      for (const node of nodes) {
        if (items.length >= 800) return;
        if (node.dest) items.push({ title: node.title.slice(0, 250), dest: node.dest, level });
        if (node.items?.length) walk(node.items, level + 1);
      }
    }
    void doc
      .getOutline()
      .then((list) => {
        if (alive) {
          walk(list ?? [], 0);
          set(items);
        }
      })
      .catch(() => {
        if (alive) set([]);
      });
    return () => {
      alive = false;
    };
  }, [doc]);
  async function open(dest: OutlineNode["dest"]) {
    fail(false);
    try {
      const address = typeof dest === "string" ? await doc.getDestination(dest) : dest;
      if (!address?.length) throw new Error();
      const ref = address[0];
      const n = (typeof ref === "number" ? ref : await doc.getPageIndex(ref as Parameters<Doc["getPageIndex"]>[0])) + 1;
      if (!Number.isInteger(n) || n < 1 || n > doc.numPages) throw new Error();
      go(n);
    } catch {
      fail(true);
    }
  }
  return (
    <div className="pdf-outline">
      {error && <p role="alert">Bookmark unavailable.</p>}
      {links?.map((l, i) => (
        <RowAction key={i} style={{ paddingLeft: 10 + Math.min(6, l.level) * 12 }} onClick={() => void open(l.dest)}>
          {l.title || "Untitled section"}
        </RowAction>
      ))}
      {!links ? <p>Reading bookmarks…</p> : !links.length ? <p>No internal bookmarks in this PDF.</p> : null}
    </div>
  );
}
type Hit = { n: number; short: string; count: number };
function FindPages({
  doc,
  go,
  query,
  edit,
  scans,
}: {
  scans: Readonly<Record<number, string>>;
  doc: Doc;
  go: (n: number) => void;
  query: string;
  edit: (s: string) => void;
}) {
  const [hits, show] = useState<Hit[]>([]),
    [scanned, progress] = useState(0),
    [failed, skip] = useState(0);
  const [selected, pick] = useState(-1);
  const term = query.trim().toLocaleLowerCase();
  const [searchContext, setSearchContext] = useState({ doc, term, scans });
  if (searchContext.doc !== doc || searchContext.term !== term || searchContext.scans !== scans) {
    setSearchContext({ doc, term, scans });
    show([]);
    progress(0);
    skip(0);
    pick(-1);
  }
  useEffect(() => {
    let alive = true;
    if (!term) return;
    const timer = setTimeout(async () => {
      for (let n = 1; n <= doc.numPages && alive; n++) {
        try {
          const page = await doc.getPage(n);
          if (!alive) return;
          const body = ((await words(page)).trim() || scans[n] || "").replace(/\s+/g, " ");
          if (!alive) return;
          const lowered = body.toLocaleLowerCase();
          const pos = lowered.indexOf(term);
          if (pos >= 0) {
            let count = 1,
              i = pos;
            while ((i = lowered.indexOf(term, i + term.length)) >= 0) count++;
            const short = (pos > 32 ? "…" : "") + body.slice(Math.max(0, pos - 32), pos + term.length + 65);
            show((rows) => [...rows, { n, short, count }]);
          }
        } catch {
          if (alive) skip((v) => v + 1);
        }
        if (alive) progress(n);
      }
    }, 280);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [doc, term, scans]);
  const select = (i: number) => {
    if (hits[i]) {
      pick(i);
      go(hits[i]!.n);
    }
  };
  const [limit, more] = useState(50);
  return (
    <div className="pdf-find">
      <Input
        aria-label="Find in PDF"
        maxLength={100}
        autoFocus
        type="search"
        placeholder="Find in PDF"
        value={query}
        onChange={(e) => edit(e.target.value)}
        onKeyDown={(e) => {
          if (hits.length && e.key === "Enter") {
            e.preventDefault();
            select((selected + (e.shiftKey ? -1 : 1) + hits.length) % hits.length);
          }
        }}
      />
      {term && (
        <p role="status">
          {scanned < doc.numPages
            ? "Reading " + (scanned + 1) + " of " + doc.numPages
            : hits.length
              ? hits.length + " matching " + (hits.length === 1 ? "page" : "pages")
              : "No matches"}{" "}
          {failed > 0 ? " · " + failed + " skipped" : ""}
        </p>
      )}
      {hits.slice(0, limit).map(({ n, short, count }, i) => (
        <RowAction key={n} aria-pressed={selected === i} onClick={() => select(i)}>
          <b>
            Page {n} · {count} {count === 1 ? "match" : "matches"}
          </b>
          <span>{short}</span>
        </RowAction>
      ))}
      {hits.length > limit && (
        <Button size="sm" onClick={() => more(limit + 50)}>
          More results
        </Button>
      )}
    </div>
  );
}

/** PDF.js runs locally with no forms, embedded JS or navigation actions.
 * Only a document's own internal destinations become navigation controls. */
export default function Pdf({
  bytes,
  link,
  remote,
  item,
  offline,
  slides = false,
  fill,
  annotate,
}: ({ bytes: ArrayBuffer; remote?: never } | { remote: PdfSource; bytes?: never }) & {
  item?: DriveItem;
  link?: MatchLink | undefined;
  offline?: import("../../lib/offline-files").OfflineFiles;
  slides?: boolean;
  fill?: () => void;
  annotate?: (page: number, turn: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [fit, measure] = useState(0);
  const [present, show] = useState(false);
  const frame = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    layer = useRef<HTMLDivElement>(null),
    paper = useRef<HTMLDivElement>(null);
  const [form, fields] = useState(false);
  const [drawing, allowDrawing] = useState(false);
  const protectedDoc = useRef(false);
  const [doc, setDoc] = useState<Doc>(),
    [page, setPage] = useState(1),
    [mode, panel] = useState<Mode>();
  const [zoom, setZoom] = useState(1),
    [width, size] = useState(0);
  const [plain, showText] = useState(false),
    [text, write] = useState("");
  const [error, fail] = useState(""),
    [jump, edit] = useState(""),
    [query, search] = useState("");
  const [marking, mark] = useState(false),
    [ready, painted] = useState(0);
  const [locked, lock] = useState<{ unlock: (password: string) => void; again: boolean }>();
  const review = useFileReview();
  const match = useFileMatchLocation();
  const position = usePosition(item, "page");
  const manual = useRef(false);
  const [selection, pick] = useState<FileRegion>();
  const [turns, turn] = useState<Record<number, FileRegion["rotation"]>>({});
  const rotation = turns[page] ?? 0;
  const verified = usePdfAccess(remote, page);
  const editable = !!annotate && !offline && !slides;
  const [drawContext, setDrawContext] = useState({ doc, editable });
  if (drawContext.doc !== doc || drawContext.editable !== editable) {
    setDrawContext({ doc, editable });
    allowDrawing(false);
  }
  useEffect(() => {
    let active = true;
    if (doc && editable && !protectedDoc.current) {
      void canAnnotate(doc).then(
        (ok) => {
          if (active) allowDrawing(ok);
        },
        () => undefined,
      );
    }
    return () => {
      active = false;
    };
  }, [doc, editable]);
  const scans = useRecognizedPages(
    !offline && !slides && item?.mediaType === "application/pdf" ? item : undefined,
    plain || mode === "find",
  );
  const go = (n: number) => {
    if (!doc || !Number.isInteger(n) || n < 1 || n > doc.numPages) {
      edit("");
      return;
    }
    manual.current = true;
    edit("");
    setPage(n);
    position.write(n);
    pick(undefined);
    mark(false);
    if (window.matchMedia("(max-width:680px)").matches) panel(undefined);
  };
  useEffect(() => {
    if (doc && !manual.current && position.saved && position.saved <= doc.numPages) setPage(position.saved);
  }, [doc, position.saved]);
  const goToMark = useEffectEvent(() => {
    const target = review?.target?.page ?? (match?.kind === (slides ? "slide" : "page") ? match.number : undefined);
    if (!doc || !target) return;
    if (target <= doc.numPages) {
      manual.current = true;
      setPage(target);
      const orientation = review?.target?.region?.rotation;
      if (orientation !== undefined) turn((current) => (current[target] === orientation ? current : { ...current, [target]: orientation }));
      showText(false);
      panel(undefined);
    }
  });
  useEffect(() => {
    const frame = requestAnimationFrame(goToMark);
    return () => cancelAnimationFrame(frame);
  }, [review?.target, doc, match, slides]);
  const canFill = !!fill;
  useEffect(() => {
    let alive = true;
    const input = remote ? pdfTransport(remote) : { data: bytes.slice(0) };
    const reader = remote ? new PDFWorker() : undefined;
    let opening = true;
    const task = getDocument({
      ...input,
      ...(reader ? { worker: reader } : offline ? { worker: offlinePdfWorker(offline) } : {}),
      useWorkerFetch: false,
      useWasm: false,
      maxImageSize: 16000000,
      isOffscreenCanvasSupported: false,
      useSystemFonts: true,
    });
    task.onPassword = (unlock: (value: string) => void, reason: number) => {
      protectedDoc.current = true;
      if (alive) lock({ unlock, again: reason === 2 });
    };
    task.promise.then(
      (pdf) => {
        opening = false;
        if (alive) {
          lock(undefined);
          setDoc(pdf);
          if (canFill && !protectedDoc.current)
            void readFields(pdf).then(
              (found) => {
                if (alive) fields(found.length > 0);
              },
              () => undefined,
            );
        }
      },
      () => {
        opening = false;
        if (alive) fail("This PDF could not be opened. Download the original to read it.");
      },
    );
    return () => {
      alive = false;
      if ("range" in input) input.range.abort();
      // An incomplete range cannot finish document setup. A graceful Terminate
      // races the worker's pending cross-reference read and rejects inside PDF.js.
      // No pages have been returned yet. Dispose this private worker directly.
      if (reader && opening && (!reader.port || reader.port instanceof Worker)) return reader.destroy();
      void task
        .destroy()
        .catch(() => {})
        .finally(() => reader?.destroy());
    };
  }, [bytes, offline, remote, canFill]);
  useEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([entry]) => {
      size(entry!.contentRect.width);
      measure(entry!.contentRect.height);
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  function fullscreen() {
    panel(undefined);
    mark(false);
    showText(false);
    setZoom(1);
    if (present) {
      if (document.fullscreenElement === root.current) void document.exitFullscreen().catch(() => {});
      show(false);
      return;
    }
    show(true);
    frame.current?.focus();
    void root.current?.requestFullscreen?.().catch(() => {});
  }
  useEffect(() => {
    function change() {
      if (!document.fullscreenElement) show(false);
    }
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  const jumpTo = useEffectEvent(go);
  const toggleFull = useEffectEvent(fullscreen);
  useEffect(() => {
    const dialog = frame.current?.closest("dialog");
    if (!dialog || !doc) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.target instanceof Element) || e.target.closest("dialog") !== dialog || e.target.closest(".files-side"))
        return;
      if (present && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        toggleFull();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        panel("find");
        requestAnimationFrame(() => dialog.querySelector<HTMLInputElement>(".pdf-find input")?.select());
        return;
      }
      if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || e.target.closest("input,textarea,select,.pdf-rail")) return;
      const keys: Record<string, number> = { PageUp: page - 1, PageDown: page + 1, Home: 1, End: doc.numPages };
      if ((slides || present) && !e.target.closest("button")) {
        keys.ArrowLeft = page - 1;
        keys.ArrowRight = page + 1;
        keys[" "] = page + 1;
      }
      const n = keys[e.key];
      if (n !== undefined) {
        e.preventDefault();
        jumpTo(n);
      }
    };
    dialog.addEventListener("keydown", key);
    return () => dialog.removeEventListener("keydown", key);
  }, [page, doc, present, slides]);
  const [pageState, setPageState] = useState({ doc, page, width, zoom, plain, slides, present, fit, rotation, verified });
  if (pageState.doc !== doc || pageState.page !== page || pageState.width !== width || pageState.zoom !== zoom || pageState.plain !== plain || pageState.slides !== slides || pageState.present !== present || pageState.fit !== fit || pageState.rotation !== rotation || pageState.verified !== verified) {
    setPageState({ doc, page, width, zoom, plain, slides, present, fit, rotation, verified });
    painted(0);
    pick(undefined);
    fail("");
    write("");
  }
  useEffect(() => {
    if (!doc || !width || !verified) return;
    let live = true,
      cancel: (() => void) | undefined,
      selectable: TextLayer | undefined;
    void doc
      .getPage(page)
      .then(async (p) => {
        if (!live) return;
        const el = canvas.current,
          overlay = layer.current,
          surface = paper.current;
        if (plain) {
          const t = await words(p);
          if (live) write(t.trim() ? t : "");
          return;
        }
        if (!el || !surface || !overlay) return;
        const angle = (p.rotate + rotation) % 360;
        const raw = p.getViewport({ scale: 1, rotation: angle });
        const base = slides || present ? Math.min(width / raw.width, (fit || width) / raw.height) : Math.min(880, width) / raw.width;
        const cssScale = Math.min(3200 / raw.width, 8192 / raw.height, base * zoom);
        const scale = Math.min(
          cssScale * Math.min(2, window.devicePixelRatio),
          Math.sqrt(12000000 / (raw.width * raw.height)),
          8192 / Math.max(raw.width, raw.height),
        );
        if (!(scale > 0) || !Number.isFinite(scale)) throw new Error("Invalid page");
        const viewport = p.getViewport({ scale, rotation: angle });
        el.width = Math.ceil(viewport.width);
        el.height = Math.ceil(viewport.height);
        surface.style.width = raw.width * cssScale + "px";
        surface.style.height = raw.height * cssScale + "px";
        const annotationMode = await pageAnnotations(doc, p);
        if (!live) return;
        const render = p.render({ canvas: el, viewport, annotationMode });
        cancel = () => render.cancel();
        await render.promise;
        if (!live) return;
        painted(page);
        if (frame.current) frame.current.scrollTop = 0;
        if (review?.target?.region)
          requestAnimationFrame(() => surface.querySelector(".files-marks span")?.scrollIntoView({ block: "center", inline: "center" }));
        try {
          const content = await p.getTextContent();
          if (!live || content.items.length > 30000) return;
          const clip = document.createElement("div");
          clip.style.setProperty("--total-scale-factor", String(cssScale * raw.userUnit));
          clip.style.setProperty("--scale-round-x", "1px");
          clip.style.setProperty("--scale-round-y", "1px");
          clip.className = "pdf-letters";
          overlay.replaceChildren(clip);
          selectable = new TextLayer({
            textContentSource: content,
            container: clip,
            viewport: p.getViewport({ scale: cssScale, rotation: angle }),
          });
          await selectable.render();
          if (live) painted(-page);
        } catch {
          /* The canvas remains readable without selectable text. */
        }
      })
      .catch(() => {
        if (live) fail("This page could not be rendered. Download the PDF to continue.");
      });
    const saved = layer.current;
    return () => {
      live = false;
      cancel?.();
      selectable?.cancel();
      saved?.replaceChildren();
    };
  }, [doc, page, width, zoom, plain, slides, present, fit, rotation, verified, review?.target?.region]);
  useEffect(() => {
    if (!layer.current || ready !== -page) return;
    const needle = mode === "find" ? query.trim().toLocaleLowerCase() : "";
    for (const el of layer.current.querySelectorAll("span"))
      el.classList.toggle("pdf-match", !!needle && !!el.textContent?.toLowerCase().includes(needle));
  }, [mode, ready, query, page]);
  const passage = () => {
    if (!review?.canComment || marking || !paper.current) return;
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return pick(undefined);
    const range = selection.getRangeAt(0);
    if (!layer.current?.contains(range.commonAncestorContainer)) return;
    const box = paper.current.getBoundingClientRect(),
      rect = range.getBoundingClientRect();
    const x = Math.max(0, Math.round((10000 * (rect.left - box.left)) / box.width)),
      y = Math.max(0, Math.round((10000 * (rect.top - box.top)) / box.height));
    const w = Math.min(10000 - x, Math.round((10000 * rect.width) / box.width)),
      h = Math.min(10000 - y, Math.round((10000 * rect.height) / box.height));
    if (w > 0 && h > 0) pick({ x, y, width: w, height: h, rotation });
  };
  return (
    <div className="files-reader pdf-reader" ref={root} data-presenting={present} data-slides={slides}>
      {present && (
        <nav className="pdf-present" aria-label="Presentation">
          <RowAction
            type="button"
            disabled={page <= 1}
            aria-label="Previous slide"
            onClick={() => {
              go(page - 1);
              frame.current?.focus();
            }}
          >
            ‹
          </RowAction>
          <span>
            {page} / {doc?.numPages}
          </span>
          <RowAction
            type="button"
            disabled={!doc || page >= doc.numPages}
            aria-label="Next slide"
            onClick={() => {
              go(page + 1);
              frame.current?.focus();
            }}
          >
            ›
          </RowAction>
          <RowAction type="button" onClick={fullscreen}>
            Exit
          </RowAction>
        </nav>
      )}
      {doc && (
        <div className="files-reader-tools pdf-tools">
          {(["pages", "outline", "find"] as Mode[]).map((k) => (
            <Button
              key={k}
              size="sm"
              variant={mode === k ? "primary" : "ghost"}
              aria-pressed={mode === k}
              onClick={() => panel(mode === k ? undefined : k)}
            >
              <SymbolIcon size={15} name={k === "pages" ? "nav" : k === "outline" ? "list" : "search"} />
              {k === "pages" ? "Pages" : k === "outline" ? "Bookmarks" : "Find"}
            </Button>
          ))}
          <div className="pdf-page">
            <Button size="sm" variant="ghost" onClick={() => go(page - 1)} disabled={page <= 1} aria-label="Previous page">
              ‹
            </Button>
            <span className="sr-only" aria-live="polite">
              Page {page} of {doc.numPages}
            </span>
            <InputField
              aria-label="Page number"
              inputMode="numeric"
              maxLength={6}
              value={jump || String(page)}
              onFocus={(e) => e.target.select()}
              onChange={(e) => edit(e.target.value.replace(/\D/g, ""))}
              onBlur={() => jump && go(Number(jump))}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  go(Number(e.currentTarget.value));
                  frame.current?.focus();
                }
              }}
            />
            <span>/ {doc.numPages}</span>
            <Button size="sm" variant="ghost" onClick={() => go(page + 1)} disabled={page >= doc.numPages} aria-label="Next page">
              ›
            </Button>
          </div>
          <Button size="sm" onClick={() => showText(!plain)}>
            {plain ? "Page" : "Text"}
          </Button>
          {link && (
            <PositionLink
              link={link}
              kind={slides ? "slide" : "page"}
              target={{ at: { location: { kind: slides ? "slide" : "page", number: page } }, label: (slides ? "Slide " : "Page ") + page }}
            />
          )}
          {drawing && annotate && !plain && (
            <Button size="sm" onClick={() => annotate(page, rotation)} title="Draw and highlight on a new PDF version or a private copy">
              <JigPencil aria-hidden size={15} /> Annotate
            </Button>
          )}
          {form && fill && (
            <Button size="sm" variant="primary" onClick={fill}>
              Fill form
            </Button>
          )}
          {!plain && <Zoom value={zoom} onChange={setZoom} />}
          {!plain && !slides && (
            <Button
              size="sm"
              variant="ghost"
              aria-label="Rotate page clockwise"
              aria-description={"Current rotation " + rotation + " degrees"}
              title="Rotate this page in the preview"
              onClick={() => {
                mark(false);
                pick(undefined);
                turn((current) => ({ ...current, [page]: ((rotation + 90) % 360) as FileRegion["rotation"] }));
              }}
            >
              Rotate{rotation ? <span aria-hidden="true">{" " + rotation + "°"}</span> : null}
            </Button>
          )}
          {!plain && (
            <Button size="sm" variant="ghost" onClick={fullscreen}>
              {slides ? "Present" : "Full screen"}
            </Button>
          )}
          {!plain && <RegionAction active={marking} set={mark} />}
          {review?.canComment && (
            <Button
              size="sm"
              onClick={() => {
                review.comment({ page, region: selection });
                pick(undefined);
              }}
            >
              {selection ? "Comment on selection" : slides ? "Comment on slide" : "Comment on page"}
            </Button>
          )}
        </div>
      )}
      {remote && !present && (
        <div className="pdf-size">{displayBytes(remote.size)} · Viewing online in parts · Filling and markup up to 48 MiB</div>
      )}
      {marking && (
        <p role="status" className="files-notice">
          Drag over the part of the page you want to discuss.
        </p>
      )}
      <div className="pdf-layout">
        {doc && mode && (
          <aside className="pdf-rail" data-mode={mode} style={verified ? undefined : { visibility: "hidden" }} aria-label="PDF navigation">
            <header>
              <b>{mode === "pages" ? "Pages" : mode === "outline" ? "Bookmarks" : "Find text"}</b>
              <RowAction type="button" aria-label="Close navigation" onClick={() => panel(undefined)}>
                <JigX aria-hidden />
              </RowAction>
            </header>
            {mode === "pages" ? (
              <Pages doc={doc} page={page} go={go} />
            ) : mode === "outline" ? (
              <Outline doc={doc} go={go} />
            ) : (
              <FindPages scans={scans.pages} doc={doc} go={go} query={query} edit={search} />
            )}
          </aside>
        )}
        <div ref={frame} className="files-reader-body files-pdf" tabIndex={0} role="region" aria-label="PDF page">
          {!verified ? (
            <p role="status">Checking access…</p>
          ) : error ? (
            <p className="files-message" role="alert">
              {error}
            </p>
          ) : locked ? (
            <form
              className="pdf-unlock"
              onSubmit={(e) => {
                e.preventDefault();
                const input = e.currentTarget.querySelector("input")!;
                locked.unlock(input.value);
                input.value = "";
                lock(undefined);
              }}
            >
              <h3>Unlock PDF</h3>
              <p>The password stays on this device and is used only to open this preview.</p>
              {locked.again && <p role="alert">Incorrect password. Try again.</p>}
              <Input type="password" autoFocus autoComplete="off" maxLength={1024} required aria-label="PDF password" />
              <Button variant="primary" type="submit">
                Unlock
              </Button>
            </form>
          ) : !doc ? (
            <p role="status">Opening PDF…</p>
          ) : plain ? (
            <PageText
              text={text || scans.pages[page] || (scans.pending ? "Checking for text…" : "This page has no text layer.")}
              recognized={!text && !!scans.pages[page]}
              query={mode === "find" ? query : ""}
            />
          ) : (
            <div ref={paper} className="pdf-surface" data-turn={rotation} data-loaded={Math.abs(ready) === page}>
              <canvas ref={canvas} aria-label={`Page ${page}`} />
              <div className="pdf-layer" ref={layer} onPointerUp={() => requestAnimationFrame(passage)} onKeyUp={passage} />
              <RegionOverlay key={page + ":" + rotation} page={page} rotation={rotation} active={marking} finish={() => mark(false)} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
