import { Dialog, ChevronLeft, ChevronRight } from "../../../../.apollo/build/controls";
import { RowAction } from "../../../components/actions";
import type { MatchLink } from "../section-toolbar";
import { PositionLink } from "../position-link";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useRef, useState, type PointerEvent, type CSSProperties } from "react";
import { bound, color, H, W, title, type Slide, type Deck, type Layer } from "./model";
import { Button } from "../../../components/ui";
import { useFileMatchLocation, useFileReview } from "../../../lib/file-review";
import { RegionAction, RegionOverlay } from "../review";
import "./slides.css";

type Edit = {
  dragging?: (v: boolean) => void;
  cursors?: Map<number, string>;
  selected: number;
  select: (i: number) => void;
  update: (i: number, box: Layer, group?: string) => void;
  editText: (i: number) => void;
};
type Drag = {
  id: number;
  index: number;
  box: Layer;
  pointerX: number;
  pointerY: number;
  wide: number;
  tall: number;
  resize: boolean;
  value: Layer;
};
export const describe = (box: Layer, i: number) =>
  box.kind === "text"
    ? (box.text.trim() || box.placeholder).slice(0, 70)
    : box.kind === "image"
      ? box.alt
      : (box.kind === "box" ? "Rectangle " : "Oval ") + (i + 1);
function geometry(b: Layer): CSSProperties {
  return { left: (b.x / W) * 100 + "%", top: (b.y / H) * 100 + "%", width: (b.w / W) * 100 + "%", height: (b.h / H) * 100 + "%" };
}
export function Stage({
  slide,
  edit,
  hints = false,
  children,
}: {
  slide: Slide;
  edit?: Edit;
  hints?: boolean;
  children?: React.ReactNode;
}) {
  const [drag, place] = useState<Drag>();
  const canvas = useRef<HTMLDivElement>(null);
  const begin = (e: PointerEvent<HTMLDivElement>, i: number, b: Layer) => {
    if (!edit || e.button !== 0 || !canvas.current) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = canvas.current.getBoundingClientRect();
    edit.select(i);
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    edit.dragging?.(true);
    place({
      id: e.pointerId,
      index: i,
      box: b,
      pointerX: e.clientX,
      pointerY: e.clientY,
      wide: rect.width,
      tall: rect.height,
      resize: !!(e.target as Element).closest(".deck-grip"),
      value: b,
    });
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || !edit || e.pointerId !== drag.id) return;
    const dx = ((e.clientX - drag.pointerX) * W) / drag.wide,
      dy = ((e.clientY - drag.pointerY) * H) / drag.tall,
      b = drag.box;
    const value = drag.resize
      ? bound(b, { w: Math.min(W - b.x, b.w + dx), h: Math.min(H - b.y, b.h + dy) })
      : bound(b, { x: b.x + dx, y: b.y + dy });
    place({ ...drag, value });
  };
  const finish = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || !edit || e.pointerId !== drag.id) return;
    const b = drag.box,
      v = drag.value;
    place(undefined);
    edit.dragging?.(false);
    if (b.x !== v.x || b.y !== v.y || b.w !== v.w || b.h !== v.h) edit.update(drag.index, v);
  };
  return (
    <div
      ref={canvas}
      className="deck-stage"
      data-editing={!!edit}
      style={{ backgroundColor: color(slide.theme, "paper") }}
      onPointerDown={() => edit?.select(-1)}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={() => {
        place(undefined);
        edit?.dragging?.(false);
      }}
      onLostPointerCapture={() => {
        place(undefined);
        edit?.dragging?.(false);
      }}
    >
      {slide.layers.map((layer, i) => {
        const b = drag?.index === i ? drag.value : layer;
        const selected = edit?.selected === i;
        const style: CSSProperties = {
          ...geometry(b),
          boxShadow: edit?.cursors?.has(i) ? "inset 0 0 0 3px " + edit.cursors.get(i) : undefined,
          ...(b.kind === "text"
            ? {
                fontSize: (b.size / W) * 100 + "cqw",
                fontFamily: '"' + b.font + '", Carlito, Arial, sans-serif',
                fontWeight: b.bold ? "bold" : "normal",
                fontStyle: b.italic ? "italic" : "normal",
                textAlign: b.align,
                color: color(slide.theme, b.color),
              }
            : b.kind === "image"
              ? {}
              : { backgroundColor: color(slide.theme, b.color), borderRadius: b.kind === "oval" ? "50%" : "0" }),
        };
        return (
          <div
            key={i}
            className="deck-layer"
            data-kind={b.kind}
            data-coedit={edit?.cursors?.has(i) || undefined}
            style={style}
            data-selected={selected}
            role={edit ? "button" : undefined}
            tabIndex={edit ? (selected || (edit.selected < 0 && i === 0) ? 0 : -1) : undefined}
            aria-label={edit ? "Layer " + (i + 1) + " · " + describe(b, i) : undefined}
            aria-pressed={edit ? selected : undefined}
            onPointerDown={(e) => begin(e, i, b)}
            onDoubleClick={() => {
              if (b.kind === "text") edit?.editText(i);
            }}
            onKeyDown={(e) => {
              if (!edit) return;
              if (e.key === " " || e.key === "Enter") {
                e.preventDefault();
                edit.select(i);
                if (b.kind === "text") edit.editText(i);
              }
              if (e.altKey || e.ctrlKey || e.metaKey) return;
              const step = e.shiftKey ? 10 : 1,
                dir: Record<string, [number, number]> = {
                  ArrowRight: [step, 0],
                  ArrowLeft: [-step, 0],
                  ArrowUp: [0, -step],
                  ArrowDown: [0, step],
                };
              const pair = dir[e.key];
              if (!pair) return;
              e.preventDefault();
              e.stopPropagation();
              edit.update(i, bound(b, { x: b.x + pair[0], y: b.y + pair[1] }), "nudge");
            }}
          >
            {b.kind === "text" ? (
              <span data-empty={!b.text}>{b.text || (edit || hints ? b.placeholder : "")}</span>
            ) : b.kind === "image" ? (
              <picture className="contents"><img decoding="async" src={b.src} alt={b.alt} draggable={false} /></picture>
            ) : null}
            {selected && <span className="deck-grip" aria-hidden="true" />}
          </div>
        );
      })}
      {children}
    </div>
  );
}

export function Filmstrip({ deck, index, go, hints = false }: { deck: Deck; index: number; go: (n: number) => void; hints?: boolean }) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bar.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [index]);
  return (
    <div ref={bar} className="deck-strip" role="list" aria-label="Slides">
      {deck.slides.map((s, i) => (
        <div key={i} role="listitem">
          <RowAction
            type="button"
            className="deck-mini"
            onClick={() => go(i)}
            aria-current={index === i}
            aria-label={"Slide " + (i + 1) + " · " + title(s, i)}
          >
            <b>{i + 1}</b>
            <span aria-hidden="true">
              <Stage slide={s} hints={hints} />
            </span>
          </RowAction>
        </div>
      ))}
    </div>
  );
}

export function Slideshow({ deck, initial, close }: { deck: Deck; initial: number; close: (page: number) => void }) {
  const [index, show] = useState(initial);
  const stage = useRef<HTMLDivElement>(null);
  const go = (n: number) => show(Math.min(deck.slides.length - 1, Math.max(0, n)));
  const exit = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    close(index);
  };
  const [black, hide] = useState(false);
  const touch = useRef<number | null>(null);
  return (
    <Dialog
      open
      title="Present slides"
      initialFocus={stage}
      closeButton={false}
      size="lg"
      onOpenChange={(shown) => { if (!shown) exit(); }}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLButtonElement && [" ", "Enter"].includes(e.key)) return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const act: Record<string, () => void> = {
          ArrowRight: () => go(index + 1),
          PageDown: () => go(index + 1),
          Enter: () => go(index + 1),
          " ": () => go(index + 1),
          ArrowLeft: () => go(index - 1),
          PageUp: () => go(index - 1),
          Home: () => go(0),
          End: () => go(deck.slides.length - 1),
          b: () => hide(!black),
          Escape: exit,
        };
        if (Object.hasOwn(act, e.key)) {
          e.preventDefault();
          e.stopPropagation();
          act[e.key]!();
        }
      }}
    >
      <div
        ref={stage}
        className="deck-projector"
        role="region"
        aria-label={"Slide " + (index + 1) + " of " + deck.slides.length}
        tabIndex={0}
        aria-live="polite"
        onTouchStart={(e) => {
          touch.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          const now = e.changedTouches[0]?.clientX;
          if (touch.current !== null && now !== undefined && Math.abs(now - touch.current) > 50) go(index + (now > touch.current ? -1 : 1));
          touch.current = null;
        }}
      >
        {!black && <Stage slide={deck.slides[index]!} />}
      </div>
      <nav aria-label="Slide controls">
        <RowAction type="button" disabled={!index} onClick={() => go(index - 1)} aria-label="Previous slide">
          <ChevronLeft size={16} aria-hidden />
        </RowAction>
        <span>
          {index + 1} / {deck.slides.length}
        </span>
        <RowAction type="button" disabled={index === deck.slides.length - 1} onClick={() => go(index + 1)} aria-label="Next slide">
          <ChevronRight size={16} aria-hidden />
        </RowAction>
        <RowAction type="button" aria-pressed={black} onClick={() => hide(!black)}>
          {black ? "Show" : "Blank"}
        </RowAction>
        {document.fullscreenEnabled && (
          <RowAction
            type="button"
            onClick={() =>
              void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})
            }
          >
            Full screen
          </RowAction>
        )}
        <RowAction type="button" onClick={exit}>
          End show
        </RowAction>
      </nav>
    </Dialog>
  );
}
const visible = new WeakMap<HTMLElement, Slide>();
// Render from validated data. Exclude the filmstrip, notes and hidden slides.
export function printSlide(from: HTMLElement, into: HTMLElement) {
  const slide = visible.get(from);
  if (!slide) throw Error();
  const root = createRoot(into);
  flushSync(() => root.render(<Stage slide={slide} />));
  return () => root.unmount();
}
export default function DeckReader({ deck, link }: { deck: Deck; link?: MatchLink | undefined }) {
  const [index, go] = useState(0),
    [show, present] = useState(false),
    [notes, read] = useState(false),
    [marking, mark] = useState(false);
  const [presented, track] = useState({index,show});
  if (presented.index !== index || presented.show !== show) {
    track({index,show});
    mark(false);
  }
  const review = useFileReview();
  const match = useFileMatchLocation();
  const root = useRef<HTMLDivElement>(null);
  const target = review?.target ?? match;
  const [previousTarget, remember] = useState<typeof target>();
  if (previousTarget !== target) {
    remember(target);
    const page = review?.target?.page ?? (match?.kind === "slide" ? match.number : undefined);
    if (page && page <= deck.slides.length) go(page - 1);
  }
  const slide = deck.slides[index]!;
  const register = useCallback(
    (el: HTMLElement | null) => {
      if (!el) return;
      visible.set(el, slide);
      return () => {
        visible.delete(el);
      };
    },
    [slide],
  );
  return (
    <div
      className="files-reader deck-reader"
      ref={root}
      tabIndex={0}
      role="region"
      aria-label="Presentation"
      onKeyDown={(e) => {
        if (e.defaultPrevented || show || e.altKey || e.ctrlKey || e.metaKey) return;
        const next: Record<string, number> = {
          ArrowLeft: index - 1,
          ArrowRight: index + 1,
          PageDown: index + 1,
          PageUp: index - 1,
          Home: 0,
          End: deck.slides.length - 1,
        };
        if (!Object.hasOwn(next, e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        go(Math.max(0, Math.min(deck.slides.length - 1, next[e.key]!)));
      }}
    >
      <div className="files-reader-tools">
        <Button size="sm" disabled={!index} onClick={() => go(index - 1)}>
          Previous slide
        </Button>
        <span aria-live="polite">
          {index + 1} / {deck.slides.length}
        </span>
        <Button size="sm" disabled={index === deck.slides.length - 1} onClick={() => go(index + 1)}>
          Next slide
        </Button>
        <Button size="sm" aria-pressed={notes} onClick={() => read(!notes)}>
          Notes
        </Button>
        <Button size="sm" onClick={() => present(true)}>
          Present
        </Button>
        {link && (
          <PositionLink
            link={link}
            kind="slide"
            target={{ at: { location: { kind: "slide", number: index + 1 } }, label: "Slide " + (index + 1) }}
          />
        )}
        {review?.canComment && (
          <Button size="sm" onClick={() => review.comment({ page: index + 1, surface: "slide" })}>
            Comment on slide
          </Button>
        )}
        <RegionAction active={marking} set={mark} />
        {marking && <span role="status">Drag to mark an area</span>}
      </div>
      <div className="deck-reader-body">
        <Filmstrip deck={deck} index={index} go={go} />
        <div className="deck-main">
          <div className="deck-holder" ref={register}>
            <Stage slide={slide}>
              <RegionOverlay key={index} page={index + 1} surface="slide" active={marking} finish={() => mark(false)} />
            </Stage>
          </div>
          {notes && <p className="deck-notes">{slide.notes || "No speaker notes"}</p>}
        </div>
      </div>
      {show && (
        <Slideshow
          deck={deck}
          initial={index}
          close={(i) => {
            go(i);
            present(false);
            root.current?.focus();
          }}
        />
      )}
    </div>
  );
}
