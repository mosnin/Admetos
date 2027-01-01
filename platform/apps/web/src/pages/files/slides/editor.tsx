import { RowAction } from "../../../components/actions";
import type { Coeditor } from "@admetos/contracts";
import { StructuredEditor } from "../coedit/structure";
import { peerColor } from "../coedit/channel";
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, Input, InputField, Modal, Select, TextControl } from "../../../components/ui";
import { preparePicture } from "../native-picture";
import { NativeFrame, InvalidSource, type EditorProps } from "../native-editor";
import { Stage, Slideshow, Filmstrip, describe } from "./stage";
import {
  W,
  H,
  slideLimit,
  layerLimit,
  PPT_TYPE,
  initial,
  docData,
  layout,
  layouts,
  themes,
  fonts,
  words,
  box,
  bound,
  move,
  color,
  type Slide,
  type Deck,
  type Layer,
  type Theme,
  type Layout,
  type TextLayer,
  type Paint,
} from "./model";

type Cursor = { page: number; layer: number };
type Snapshot = Cursor & { deck: Deck };
function focusLayer(slide: Slide) {
  return slide.layers.findIndex((b) => b.kind === "text");
}
export default function DeckEditor(props: EditorProps) {
  const [start] = useState(() => {
    try {
      return initial(props.draft.deck!, props.draft.recovery ? props.draft.text : undefined);
    } catch {
      return undefined;
    }
  });
  return start ? <Compose {...props} start={start} /> : <InvalidSource close={props.onClose} />;
}

function Compose(props: EditorProps & { start: Deck }) {
  const [state, set] = useState<Snapshot>({ deck: props.start, page: 0, layer: focusLayer(props.start.slides[0]!) });
  const [history, remember] = useState<{ past: Snapshot[]; future: Snapshot[] }>({ past: [], future: [] });
  const last = useRef({ key: "", stamp: 0 });
  const [warning, warn] = useState("");
  const [show, present] = useState(false);
  const [notes, expand] = useState(true);
  const [adding, insert] = useState(false);
  const [image, open] = useState(false);
  const [options, panel] = useState(true);
  const text = useRef<HTMLTextAreaElement>(null);
  const { deck, page, layer } = state,
    slides = deck.slides,
    slide = slides[page]!,
    active = slide.layers[layer];
  const dirty = props.start !== deck || !!props.draft.imported;
  const serialize = useCallback(() => JSON.stringify(deck), [deck]);
  const build = async () => (await import("./export")).powerpoint(deck);
  const change = useCallback((next: Snapshot, group = "") => {
    const now = performance.now(),
      key = page + "." + layer + "." + group;
    const append = !!group && last.current.key === key && now - last.current.stamp < 1500;
    try {
      docData(next.deck);
    } catch (e) {
      warn(e instanceof Error ? e.message : "Check the presentation.");
      return;
    }
    remember((h) => ({ past: append ? h.past : [...h.past.slice(-49), state], future: [] }));
    last.current = { key, stamp: now };
    set(next);
    warn("");
  }, [state, page, layer]);
  const historyMove = (redo: boolean) => {
    const target = (redo ? history.future : history.past).at(-1);
    if (!target) return;
    remember((h) =>
      redo ? { past: [...h.past, state], future: h.future.slice(0, -1) } : { past: h.past.slice(0, -1), future: [...h.future, state] },
    );
    set(target);
    last.current.key = "";
    warn("");
  };
  const go = (i: number) => {
    const next = slides[i];
    if (!next) return;
    set({ deck, page: i, layer: focusLayer(next) });
    warn("");
  };
  const select = (i: number) => {
    set((current) => ({ ...current, layer: i }));
    if (i >= 0) panel(true);
  };
  const editText = (i: number) => {
    select(i);
    requestAnimationFrame(() => text.current?.select());
  };
  const modify = (value: Partial<Slide>, i = layer, group = "") => {
    change({ page, layer: i, deck: { version: 1, slides: slides.map((s, n) => (n === page ? { ...s, ...value } : s)) } }, group);
  };
  const update = (i: number, value: Layer, group = "") => {
    modify({ layers: slide.layers.map((b, n) => (n === i ? value : b)) }, i, group);
  };
  const edit = (value: Partial<TextLayer>, group = "") => {
    if (active?.kind === "text") update(layer, { ...active, ...value }, group);
  };
  const add = (value: Layer) => {
    if (slide.layers.length >= layerLimit) {
      warn("Use up to 40 objects per slide.");
      return;
    }
    modify({ layers: [...slide.layers, value] }, slide.layers.length);
    panel(true);
    if (value.kind === "text") requestAnimationFrame(() => text.current?.focus());
  };
  const remove = () => modify({ layers: slide.layers.filter((_, n) => n !== layer) }, -1);
  const rearrange = (i: number) => modify({ layers: move(slide.layers, layer, i) }, i);
  const setSlides = (items: Slide[], n: number) => change({ page: n, layer: focusLayer(items[n]!), deck: { version: 1, slides: items } });
  const addSlide = (value: Slide) => {
    const next = slides.slice();
    next.splice(page + 1, 0, value);
    setSlides(next, page + 1);
  };
  const shape = (key: "box" | "oval") => add(box(450, 230, 300, 240, "accent", key));
  const palette = (paint: Paint) => {
    if (active && active.kind !== "image") update(layer, { ...active, color: paint }, "color");
  };
  const icon = (label: string, children: ReactNode, apply: () => void, disabled = false, pressed?: boolean) => (
    <RowAction type="button" key={label} aria-label={label} aria-pressed={pressed} title={label} onClick={apply} disabled={disabled}>
      {children}
    </RowAction>
  );
  const [collaboration] = useState(() => new StructuredEditor(props.start, docData));
  const [peers, paint] = useState<Coeditor[]>([]);
  const [drag, dragging] = useState(false);
  const [composing, compose] = useState(false);
  const cursors = new Map<number, string>();
  for (const p of peers) {
    const at = p.place;
    if (at?.kind === "presentation" && at.page === page && at.layer !== undefined) cursors.set(at.layer, peerColor(p.tab));
  }
  useLayoutEffect(() => {
    collaboration.observe(
      deck,
      { kind: "presentation", page, ...(layer >= 0 ? { layer } : {}) },
      (value) => {
        last.current.key = "";
        remember({ past: [], future: [] });
        const index = Math.min(page, value.slides.length - 1);
        const s = value.slides[index]!;
        set({ deck: value, page: index, layer: index === page && s.layers[layer] ? layer : focusLayer(s) });
      },
      paint,
      drag || composing
        ? "Finish this edit to sync changes."
        : show
          ? "Sync paused while presenting."
          : image || adding
            ? "Finish inserting to sync changes."
            : undefined,
    );
  }, [collaboration, deck, page, layer, paint, drag, composing, show, image, adding]);
  const full = slides.length >= slideLimit;
  return (
    <NativeFrame
      {...props}
      collaboration={collaboration}
      label="Presentation"
      extension=".pptx"
      mime={PPT_TYPE}
      dirty={dirty}
      ready={!image && !show && !adding}
      serialize={serialize}
      renderFile={build}
    >
      {() => (
        <div
          onCompositionStart={() => compose(true)}
          onCompositionEnd={() => compose(false)}
          className="deck-editor"
          onKeyDown={(e) => {
            if (
              show ||
              image ||
              adding ||
              e.defaultPrevented ||
              e.nativeEvent.isComposing ||
              !(e.target instanceof HTMLElement) ||
              e.target.closest("input,textarea,select,dialog:not(.files-window)")
            )
              return;
            if (e.ctrlKey || e.metaKey) {
              if (e.key.toLowerCase() === "z") {
                e.preventDefault();
                historyMove(e.shiftKey);
              }
              if (e.key.toLowerCase() === "m" && !full) {
                e.preventDefault();
                addSlide(layout("story", slide.theme));
              }
              return;
            }
            if (e.key === "PageDown" || e.key === "PageUp") {
              e.preventDefault();
              go(page + (e.key === "PageDown" ? 1 : -1));
            }
            if (e.key === "Delete" && active && e.target.closest(".deck-layer")) {
              e.preventDefault();
              remove();
            }
          }}
        >
          {props.draft.imported && (
            <p className="files-notice">
              Slide text copy · Check the layout before saving. Images, charts, speaker notes and animations stay in the source.
            </p>
          )}
          <div role="toolbar" aria-label="Presentation tools" className="deck-tools">
            {icon("Undo", "↶", () => historyMove(false), !history.past.length)}
            {icon("Redo", "↷", () => historyMove(true), !history.future.length)}
            <i />
            {icon("New slide", "+ Slide", () => insert(true), full)}
            {icon("Duplicate slide", "Duplicate", () => addSlide(slide), full)}
            {icon("Move slide earlier", "↑", () => setSlides(move(slides, page, page - 1), page - 1), page === 0)}
            {icon("Move slide later", "↓", () => setSlides(move(slides, page, page + 1), page + 1), page === slides.length - 1)}
            {icon(
              "Remove slide",
              "Remove",
              () =>
                setSlides(
                  slides.filter((_, i) => i !== page),
                  Math.min(page, slides.length - 2),
                ),
              slides.length === 1,
            )}
            <i />
            {icon("Text box", "Text box", () => add(words(140, 180, 720, 160, 44, "Add text")))}
            {icon("Picture", "Picture", () => open(true))}
            {icon("Rectangle", "Rectangle", () => shape("box"))}
            {icon("Oval", "Oval", () => shape("oval"))}
            <i />
            <label>
              Theme{" "}
              <Select value={slide.theme} aria-label="Theme" onValueChange={(nextValue) => modify({ theme: nextValue as Theme })}>
                {Object.keys(themes).map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </Select>
            </label>
            {icon(
              "Apply theme to all slides",
              "Apply to all",
              () => change({ ...state, deck: { version: 1, slides: slides.map((s) => ({ ...s, theme: slide.theme })) } }),
              slides.every((s) => s.theme === slide.theme),
            )}
            {icon("Speaker notes", "Notes", () => expand(!notes), false, notes)}
            {icon("Format", "Format", () => panel(!options), false, options)}
            <Button size="sm" variant="primary" onClick={() => present(true)}>
              Present
            </Button>
          </div>
          {warning && (
            <p role="alert" className="files-warning">
              {warning}
            </p>
          )}
          <div className="deck-workspace">
            <Filmstrip deck={deck} index={page} go={go} hints />
            <div className="deck-main">
              <div className="deck-holder">
                <Stage key={page} slide={slide} edit={{ selected: layer, select, update, editText, dragging, cursors }} />
              </div>
              {notes && (
                <label className="deck-speaker">
                  <span>Speaker notes · Included in the file</span>
                  <TextControl
                    aria-label="Speaker notes"
                    rows={3}
                    maxLength={8000}
                    value={slide.notes}
                    placeholder="Add speaker notes"
                    onChange={(e) => modify({ notes: e.target.value }, layer, "notes")}
                  />
                </label>
              )}
            </div>
            {options && (
              <aside className="deck-properties" aria-label="Format">
                <header>Format{icon("Close format panel", "×", () => panel(false))}</header>
                <label>
                  Object
                  <Select aria-label="Object" value={layer} onValueChange={(nextValue) => select(Number(nextValue))}>
                    <option value={-1}>Select an object</option>
                    {slide.layers.map((b, i) => (
                      <option key={i} value={i}>
                        {i + 1} · {describe(b, i)}
                      </option>
                    ))}
                  </Select>
                </label>
                {active ? (
                  <>
                    {active.kind === "text" && (
                      <>
                        <label>
                          Text
                          <TextControl
                            ref={text}
                            value={active.text}
                            aria-label="Object text"
                            maxLength={2000}
                            rows={4}
                            placeholder={active.placeholder}
                            onChange={(e) => edit({ text: e.target.value }, "text")}
                          />
                        </label>
                        <div className="deck-line">
                          <Select
                            aria-label="Typeface"
                            value={active.font}
                            onValueChange={(nextValue) => edit({ font: nextValue as TextLayer["font"] })}
                          >
                            {fonts.map((v) => (
                              <option key={v}>{v}</option>
                            ))}
                          </Select>
                          <BoundNumber label="Size" value={active.size} lower={11} upper={156} set={(v) => edit({ size: v })} />
                        </div>
                        <div className="deck-line">
                          {icon("Bold", <strong>B</strong>, () => edit({ bold: !active.bold }), false, active.bold)}
                          {icon("Italic", <em>I</em>, () => edit({ italic: !active.italic }), false, active.italic)}
                          <Select
                            aria-label="Align"
                            value={active.align}
                            onValueChange={(nextValue) => edit({ align: nextValue as TextLayer["align"] })}
                          >
                            <option value="left">Left</option>
                            <option value="center">Center</option>
                            <option value="right">Right</option>
                          </Select>
                        </div>
                      </>
                    )}
                    {active.kind === "image" ? (
                      <label>
                        Image description
                        <Input
                          value={active.alt}
                          maxLength={300}
                          onChange={(e) => update(layer, { ...active, alt: e.target.value }, "alt")}
                        />
                      </label>
                    ) : (
                      <div className="deck-swatches" role="group" aria-label="Object color">
                        {Object.keys(themes[slide.theme]).map((k) => (
                          <RowAction
                            type="button"
                            key={k}
                            aria-label={"Use " + k + " color"}
                            aria-pressed={active.color === k}
                            title={k}
                            onClick={() => palette(k as Paint)}
                            style={{ backgroundColor: color(slide.theme, k) }}
                          />
                        ))}
                        <InputField
                          aria-label="Custom color"
                          type="color"
                          value={color(slide.theme, active.color)}
                          onChange={(e) => palette(e.target.value)}
                        />
                      </div>
                    )}
                    <div className="deck-numbers">
                      {(["x", "y", "w", "h"] as const).map((k, i) => (
                        <BoundNumber
                          key={k}
                          label={["Left", "Top", "Width", "Height"][i]!}
                          value={active[k]}
                          set={(v) => update(layer, bound(active, { [k]: v }))}
                          lower={i < 2 ? 0 : 4}
                          upper={[W - active.w, H - active.h, W - active.x, H - active.y][i]!}
                        />
                      ))}
                    </div>
                    <div className="deck-line">
                      {icon("Send backward", "Backward", () => rearrange(layer - 1), layer === 0)}
                      {icon("Bring forward", "Forward", () => rearrange(layer + 1), layer === slide.layers.length - 1)}
                    </div>
                    <div className="deck-line">
                      {icon("Duplicate object", "Duplicate", () => add(bound(active, { x: active.x + 28, y: active.y + 28 })))}
                      {icon("Remove object", "Remove", remove)}
                    </div>
                  </>
                ) : (
                  <p>Choose an object to edit it. Drag its corner to resize it.</p>
                )}
              </aside>
            )}
          </div>
          <div className="deck-foot">
            <span>
              Slide {page + 1} of {slides.length}
            </span>
            <span>Drag objects or use arrow keys · Empty placeholders stay out of the presentation</span>
            <span>16∶9 · PPTX</span>
          </div>
          {show && (
            <Slideshow
              deck={deck}
              initial={page}
              close={(i) => {
                go(i);
                present(false);
              }}
            />
          )}
          {adding && (
            <Modal open wide title="New slide" onClose={() => insert(false)} footer={<Button onClick={() => insert(false)}>Cancel</Button>}>
              <div className="deck-layouts">
                {(Object.keys(layouts) as Layout[]).map((key) => (
                  <RowAction
                    type="button"
                    key={key}
                    aria-label={layouts[key]}
                    onClick={() => {
                      addSlide(layout(key, slide.theme));
                      insert(false);
                    }}
                  >
                    <Stage slide={layout(key, slide.theme)} hints />
                    {layouts[key]}
                  </RowAction>
                ))}
              </div>
            </Modal>
          )}
          {image && (
            <Picture
              end={(b) => {
                open(false);
                if (b) add(b);
              }}
            />
          )}
        </div>
      )}
    </NativeFrame>
  );
}
function BoundNumber({
  label,
  value,
  lower,
  upper,
  set,
}: {
  label: string;
  value: number;
  lower: number;
  upper: number;
  set: (n: number) => void;
}) {
  const [tmp, edit] = useState<string>();
  const commit = () => {
    if (tmp !== undefined && tmp !== "") {
      const n = Math.max(lower, Math.min(upper, Math.round(Number(tmp))));
      if (Number.isFinite(n) && n !== value) set(n);
    }
    edit(undefined);
  };
  return (
    <label>
      {label}
      <InputField
        type="number"
        min={lower}
        max={upper}
        value={tmp ?? value}
        onChange={(e) => edit(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
    </label>
  );
}
function Picture({ end }: { end: (b?: Layer) => void }) {
  const [src, choose] = useState(""),
    [alt, type] = useState(""),
    [busy, wait] = useState(false),
    [error, fail] = useState(false);
  async function image(file?: File) {
    if (!file) return;
    wait(true);
    fail(false);
    choose("");
    try {
      choose(await preparePicture(file));
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      open
      title="Add picture"
      onClose={() => end()}
      footer={
        <>
          <Button onClick={() => end()}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!src || !alt.trim() || busy}
            loading={busy}
            onClick={() => end({ kind: "image", src, alt: alt.trim(), x: 320, y: 180, w: 640, h: 360 })}
          >
            Insert picture
          </Button>
        </>
      }
    >
      <div className="deck-picture">
        <label>
          Picture file
          <Input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => void image(e.target.files?.[0])} />
        </label>
        {error && <p role="alert">Try a PNG, JPEG or WebP up to 12 MiB.</p>}
        {src && <picture className="contents"><img decoding="async" src={src} alt="Preview" /></picture>}
        <label>
          Image description
          <Input value={alt} maxLength={300} onChange={(e) => type(e.target.value)} />
        </label>
        <p>A resized copy will be part of the presentation.</p>
      </div>
    </Modal>
  );
}
