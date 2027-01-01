import { Circle } from "@orbit/core/icons";
import { useLayoutEffect, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { pageAnnotations } from "./pdf-fields";
import { checked, extend, hit, inkStyle, maxStroke, pathOf, type Ink, type Point, type Stroke, type Tool } from "./pdf-marks";

type View = ReturnType<PDFPageProxy["getViewport"]>;
type Options = {
  doc: PDFDocumentProxy;
  page: number;
  turn: number;
  zoom: number;
  tool: Tool;
  ink: Ink;
  weight: number;
  busy: boolean;
  marks: readonly Stroke[];
  commit: (next: Stroke[]) => void;
  message: (notice: string) => void;
};
function fromView(view: View, [x, y]: Point): Point {
  const [a, b] = view.convertToPdfPoint(Math.min(view.width, Math.max(0, x)), Math.min(view.height, Math.max(0, y)));
  return [a, b];
}
// Marks are document content. Paint in the same PDF coordinates as the saved page.
function paint(context:CanvasRenderingContext2D, view:View, mark:Stroke) {
  const {color,width,alpha}=inkStyle(mark);
  const points=pathOf(mark);
  if (!points.length) return;
  context.save();
  context.globalAlpha=alpha;
  context.lineJoin="round";
  context.lineCap="round";
  context.strokeStyle=context.fillStyle=color;
  context.lineWidth=width*view.scale*view.userUnit;
  context.beginPath();
  points.forEach(([x,y],index)=>{
    const [u,v]=view.convertToViewportPoint(x,y);
    if (index===0) context.moveTo(u,v);
    if (index>0 || points.length===1) context.lineTo(u,v);
  });
  if (mark.tool==="Highlight") {
    context.globalCompositeOperation="multiply";
    context.fill();
  } else context.stroke();
  context.restore();
}

function MarkLayer({view,marks,page,draft}: {view:View;marks:readonly Stroke[];page:number;draft?:Stroke}) {
  const layer=useRef<HTMLCanvasElement>(null);
  useLayoutEffect(()=>{
    const canvas=layer.current;
    const ctx=canvas?.getContext("2d");
    if(!canvas || !ctx)return;
    const scale=Math.min(window.devicePixelRatio||1,2,Math.sqrt(12000000/(view.width*view.height)));
    const w=Math.ceil(view.width*scale);
    const h=Math.ceil(view.height*scale);
    if(canvas.width!==w)canvas.width=w;
    if(canvas.height!==h)canvas.height=h;
    ctx.setTransform(w/view.width,0,0,h/view.height,0,0);
    ctx.clearRect(0,0,view.width,view.height);
    for (const stroke of marks) if(stroke.page===page) paint(ctx,view,stroke);
    if(draft)paint(ctx,view,draft);
  },[view,marks,page,draft]);
  return <canvas ref={layer} aria-hidden/>;
}
type Drag = { id: number; mark?: Stroke; start: Point; scroll: Point };

function Surface({ view, frame, tool, ink, page, weight, marks, busy, commit, message }: Options & { view: View; frame: React.RefObject<HTMLDivElement | null> }) {
  const uid = useId();
  const cursor = useRef<HTMLSpanElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const [draft, show] = useState<Stroke>();
  const [keys, aim] = useState<Point>();
  const center: Point = [view.width / 2, view.height / 2];
  const erase = (pt: Point) => {
    for (let i = marks.length - 1; i >= 0; i--) {
      const stroke = marks[i]!;
      if (stroke.page === page && hit(stroke, pt, 7 / (view.scale * view.userUnit))) {
        commit(marks.filter((_, index) => i !== index));
        return;
      }
    }
    message("Choose a mark you drew in this session.");
  };
  const start = (pt: Point): Stroke | undefined => {
    if (tool === "Pan") return;
    if (tool === "Eraser") {
      erase(pt);
      return;
    }
    return { page, points: [pt], tool, ink, weight: weight / view.userUnit };
  };
  const finish = (mark: Stroke) => {
    if (!checked(mark)) message("Drag farther to finish this mark.");
    else if (mark.points.length === maxStroke) message("That stroke is too long. Draw it in shorter sections.");
    else commit([...marks, mark]);
    show(undefined);
  };
  const point = (e: PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return fromView(view, [((e.clientX - rect.left) * view.width) / rect.width, ((e.clientY - rect.top) * view.height) / rect.height]);
  };
  const reset = () => {
    drag.current = undefined;
    show(undefined);
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (busy || !e.isPrimary || e.button !== 0 || drag.current || (tool === "Pan" && e.pointerType === "touch")) return;
    e.preventDefault();
    aim(undefined);
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const mark = start(point(e));
    drag.current = { id: e.pointerId, mark, start: [e.clientX, e.clientY], scroll: [frame.current?.scrollLeft ?? 0, frame.current?.scrollTop ?? 0] };
    show(mark);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (tool === "Pan") {
      if (!frame.current) return;
      frame.current.scrollTo(d.scroll[0]+d.start[0]-e.clientX,d.scroll[1]+d.start[1]-e.clientY);
      return;
    }
    if (!d.mark) return;
    d.mark = extend(d.mark, point(e), 0.6 / (view.scale * view.userUnit));
    show(d.mark);
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (d.mark) finish(extend(d.mark, point(e)));
    drag.current = undefined;
  };
  const keyboard = (e: KeyboardEvent<HTMLDivElement>) => {
    if (busy || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === "Escape" && (draft || keys)) {
      e.preventDefault();
      e.stopPropagation();
      reset();
      aim(undefined);
      return;
    }
    if (drag.current || tool === "Pan") return;
    const [x, y] = keys ?? center;
    const step = e.shiftKey ? 24 : 4;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (e.repeat) return;
      aim([x, y]);
      if (draft) finish(draft);
      else show(start(fromView(view, [x, y])));
      return;
    }
    const directions: Record<string, Point> = {
      ArrowUp: [x, y - step],
      ArrowDown: [x, y + step],
      ArrowLeft: [x - step, y],
      ArrowRight: [x + step, y],
    };
    const next = directions[e.key];
    if (!next) return;
    e.preventDefault();
    const pt: Point = [Math.min(view.width, Math.max(0, next[0])), Math.min(view.height, Math.max(0, next[1]))];
    aim(pt);
    if (draft) show(extend(draft, fromView(view, pt)));
  };
  useEffect(() => {
    if (keys) cursor.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [keys]);
  return (
    <div
      className="files-draw-surface"
      data-tool={tool}
      role="application"
      aria-label={`Page ${page} drawing, ${tool}${keys ? ", " + Math.round((keys[0] / view.width) * 100) + "% across, " + Math.round((keys[1] / view.height) * 100) + "% down" : ""}`}
      tabIndex={busy ? -1 : 0}
      aria-describedby={uid}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={(e) => {
        if (drag.current?.id === e.pointerId) reset();
      }}
      onLostPointerCapture={(e) => {
        if (drag.current?.id === e.pointerId) reset();
      }}
      onKeyDown={keyboard}
      onBlur={() => {
        reset();
        aim(undefined);
      }}
      onFocus={(e) => {
        if (e.currentTarget.matches(":focus-visible") && tool !== "Pan") aim(center);
      }}
    >
      <span className="sr-only" id={uid}>
        Use arrows to move. Hold Shift for larger steps. Enter starts and ends a mark or erases one. Escape cancels the mark.
      </span>
      <MarkLayer view={view} marks={marks} page={page} draft={draft}/>
      {keys && <span ref={cursor} aria-hidden className="absolute -translate-x-1/2 -translate-y-1/2 text-primary" style={{left:keys[0],top:keys[1]}}><Circle size={16}/></span>}
      {keys && (
        <span className="files-draw-hint">
          {draft
            ? "Arrows to draw · Enter to finish · Esc to cancel"
            : "Arrows to move · Enter to " + (tool === "Eraser" ? "erase" : "start")}
        </span>
      )}
    </div>
  );
}

export function PdfDrawing(options: Options) {
  const { doc, page, zoom, turn, tool, busy } = options;
  const canvas = useRef<HTMLCanvasElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const [width, measure] = useState(0);
  const [painted, set] = useState<{ page: number; angle: number; zoom: number; width: number; view: View }>();
  const [error, fail] = useState(false);
  useEffect(() => {
    const frame = scroll.current!;
    const observer = new ResizeObserver(() => measure(Math.max(80, frame.clientWidth - 32)));
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!width) return;
    const el = canvas.current!;
    let live = true,
      cancel: (() => void) | undefined;
    void doc
      .getPage(page)
      .then(async (p) => {
        if (!live) return;
        const rotation = (p.rotate + turn) % 360;
        const raw = p.getViewport({ scale: 1, rotation });
        const css = Math.min(3200 / raw.width, 8192 / raw.height, (Math.min(width, 900) * zoom) / raw.width);
        const scale = Math.min(
          css * Math.min(2, window.devicePixelRatio),
          Math.sqrt(12000000 / (raw.width * raw.height)),
          8192 / Math.max(raw.width, raw.height),
        );
        if (!(scale > 0) || !Number.isFinite(scale)) throw new Error("Invalid page");
        const view = p.getViewport({ scale: css, rotation });
        const raster = p.getViewport({ scale, rotation });
        el.width = Math.ceil(raster.width);
        el.height = Math.ceil(raster.height);
        const annotationMode = await pageAnnotations(doc, p);
        if (!live) return;
        const task = p.render({ canvas: el, viewport: raster, annotationMode });
        cancel = () => task.cancel();
        await task.promise;
        if (live) {fail(false); set({ page, angle: turn, zoom, width, view });}
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
      cancel?.();
    };
  }, [doc, page, turn, zoom, width]);
  const view =
    painted && painted.page === page && painted.angle === turn && painted.width === width && painted.zoom === zoom
      ? painted.view
      : undefined;
  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [page, turn]);
  return (
    <div className="files-draw-scroll" ref={scroll} aria-busy={!view && !error}>
      {!view && !error && (
        <p className="files-message" role="status">
          Preparing page…
        </p>
      )}
      {error && (
        <p className="files-message" role="alert">
          Could not draw this page. Try another page or reopen the file.
        </p>
      )}
      <div className="files-draw-paper" hidden={!view || error} style={{ width: view?.width, height: view?.height }}>
        <canvas ref={canvas} aria-hidden />
        {view && !error && <Surface key={tool + String(busy)} {...options} view={view} frame={scroll} />}
      </div>
    </div>
  );
}
