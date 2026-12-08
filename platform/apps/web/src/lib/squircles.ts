// Vendored from overkill-setup templates/squircle; changed only: CAP is "tier", and three strict-index guards. The paint path gives Safari and Firefox real squircles.
// Squircle engine (skill squircle-corners). Measures every rounded element and gives it continuous corners whose radius
// is --squircle-ratio × its shorter side, capped (see CAP below). Lives in lib/sync because it synchronises with the DOM
// (guides/code-quality.md). One path generator everywhere: figma-squircle (Figma corner smoothing, --squircle-smoothing).
//
// Three render paths, chosen per browser and per element:
// - native: the browser has `corner-shape` (Chromium). The engine only sets the radius; the browser draws the squircle
//   and borders, shadows and focus rings follow it.
// - paint (Safari, Firefox, every element that is not media): the engine draws the element's own background, border,
//   box-shadows and outline as one SVG on the squircle path and hands it to the element through `border-image`
//   (slice 0 fill, outset for the shadow). The element keeps its box: no wrapper, no pseudo-element, no position
//   change, so layout, hit testing, text selection and stacking are untouched. The native paint is hidden without
//   losing its value: the border is replaced by the border image, the background is clipped to the text (where the
//   text covers it anyway), and box-shadow and outline-style are suppressed while the engine is not reading them.
//   Colours stay live: hover, focus, theme and transitions are read from the computed style and redrawn.
// - clip (media: img, video, canvas, iframe, and [data-squircle="clip"]): clip-path to the squircle. Replaced elements
//   cannot hold an image layer of their own, and media has no border or shadow of its own to keep.
import { getSvgPath } from "figma-squircle";

// Cap mode, the one line a product changes when it vendors the engine:
//   "size": square-ish elements (aspect ≤ 1.25, or data-squircle="full") get the pure ratio, like an iOS icon; longer
//           surfaces stop at --squircle-max.
//   "tier": the corner class names a ceiling (8 / 14 / 20px tiers); each corner is min(ratio × shorter side, ceiling).
const CAP: "size" | "tier" = "tier"; // Podium corner tiers: 8, 14 and 20px ceilings (DESIGN.md, Corners).

const SELECTOR =
  '[data-squircle], [class*="rounded-"]:not(.rounded-full):not(.rounded-none):not(.rounded-\\[inherit\\]):not([data-shape="circle"])';
const CORNERS = ["borderTopLeftRadius", "borderTopRightRadius", "borderBottomRightRadius", "borderBottomLeftRadius"] as const;
const SIDES = ["Top", "Right", "Bottom", "Left"] as const;
const PAINT = "data-squircle-paint";
const READ = "data-squircle-read";
const REPLACED = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "EMBED", "OBJECT", "PICTURE"]);
// Attributes components toggle to restyle an element; a change re-reads the element and the rounded ones inside it.
const STATE_ATTRS = [
  "class", "data-squircle", "data-shape", "data-state", "data-selected", "data-active", "data-highlighted",
  "data-disabled", "data-checked", "data-pressed", "aria-selected", "aria-checked", "aria-pressed", "aria-expanded",
  "aria-current", "aria-invalid", "aria-disabled", "disabled", "open",
];
// Colour transitions the engine follows frame by frame (the rest are hidden, so they are finished on the spot).
const FOLLOWED = /^(background-color|border(-(top|right|bottom|left))?-color)$/;
const SUPPRESSED = new Set(["box-shadow", "outline-color", "outline-width", "outline-offset", "outline-style"]);

type Four = [number, number, number, number]; // top-left, top-right, bottom-right, bottom-left (or top, right, bottom, left)
interface Shadow { x: number; y: number; blur: number; spread: number; color: string; inset: boolean }
interface Outline { width: number; offset: number; color: string }
interface State {
  w: number;
  h: number;
  radii: Four;
  ceilings?: { gen: number; radii: Four };
  shadows: Shadow[];
  outline: Outline | null;
  key: string;
}

const n = (v: number) => String(Math.round(v * 100) / 100);
const clear = (color: string) =>
  !color || color === "transparent" || /rgba\([^)]*,\s*0\)$/.test(color) || /\/\s*0\)$/.test(color);

/** Splits a computed list on top-level commas or spaces (colour functions keep their own). */
function split(value: string, by: "," | " "): string[] {
  const out: string[] = [];
  let depth = 0;
  let token = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && (by === "," ? ch === "," : /\s/.test(ch))) {
      if (token.trim()) out.push(token.trim());
      token = "";
    } else token += ch;
  }
  if (token.trim()) out.push(token.trim());
  return out;
}

export function parseShadows(value: string): Shadow[] {
  if (!value || value === "none") return [];
  return split(value, ",").flatMap((layer) => {
    const lengths: number[] = [];
    let color = "black";
    let inset = false;
    for (const token of split(layer, " ")) {
      if (token === "inset") inset = true;
      else if (/^-?[\d.]+(e-?\d+)?(px)?$/.test(token)) lengths.push(parseFloat(token));
      else color = token;
    }
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
    return clear(color) ? [] : [{ x, y, blur, spread, color, inset }];
  });
}

/** The squircle for a box at (x, y), from figma-squircle, moved into place. */
function squircle(x: number, y: number, w: number, h: number, radii: Four, smoothing: number): string {
  if (w <= 0 || h <= 0) return "";
  const d = getSvgPath({
    width: w,
    height: h,
    topLeftCornerRadius: radii[0],
    topRightCornerRadius: radii[1],
    bottomRightCornerRadius: radii[2],
    bottomLeftCornerRadius: radii[3],
    cornerSmoothing: smoothing,
  });
  // figma-squircle writes absolute M and L commands and relative curves, so moving the path moves those two.
  return d.replace(/([ML])\s*(-?[\d.]+(?:e-?\d+)?)\s+(-?[\d.]+(?:e-?\d+)?)/g, (_, c, a, b) => `${c}${n(+a + x)} ${n(+b + y)}`);
}

/** Grows (or shrinks) a squircle by `by` on every side; rounded corners grow with it, square ones stay square. */
const grown = (radii: Four, by: number) => radii.map((r) => (r > 0 ? Math.max(0, r + by) : 0)) as Four;

interface Paint {
  fill: string;
  image: boolean;
  borders: Four;
  colors: string[];
  shadows: Shadow[];
  outline: Outline | null;
}

/** The element's paint drawn on the squircle as one SVG, sized to the border box plus `out` on every side. */
export function drawPaint(w: number, h: number, radii: Four, paint: Paint, smoothing: number): { svg: string; out: number } {
  const outer = paint.shadows.filter((s) => !s.inset);
  let out = 0;
  for (const s of outer) out = Math.max(out, Math.max(Math.abs(s.x), Math.abs(s.y)) + s.blur + Math.max(0, s.spread));
  if (paint.outline) out = Math.max(out, paint.outline.offset + paint.outline.width);
  out = Math.ceil(out) + 1;
  const W = w + 2 * out;
  const H = h + 2 * out;
  const at = (grow: number, dx = 0, dy = 0) =>
    squircle(out - grow + dx, out - grow + dy, w + 2 * grow, h + 2 * grow, grown(radii, grow), smoothing);
  const body = at(0);
  const [bt, br, bb, bl] = paint.borders;
  const innerRadii: Four = [
    Math.max(0, radii[0] - Math.max(bl, bt)),
    Math.max(0, radii[1] - Math.max(bt, br)),
    Math.max(0, radii[2] - Math.max(br, bb)),
    Math.max(0, radii[3] - Math.max(bb, bl)),
  ];
  const inner = squircle(out + bl, out + bt, w - bl - br, h - bt - bb, innerRadii, smoothing);
  const defs: string[] = [];
  const layers: string[] = [];
  const blurs = new Map<number, string>();
  const blur = (b: number) => {
    if (b <= 0) return "";
    let id = blurs.get(b);
    if (!id) {
      id = `b${blurs.size}`;
      blurs.set(b, id);
      defs.push(`<filter id='${id}' x='-1' y='-1' width='3' height='3'><feGaussianBlur stdDeviation='${n(b / 2)}'/></filter>`);
    }
    return ` filter='url(#${id})'`;
  };
  const frame = `M${-W} ${-H}H${2 * W}V${2 * H}H${-W}Z`;

  // Outer shadows: last in the list paints first; each is clipped to outside the squircle, as box-shadow is.
  if (outer.length) {
    defs.push(`<clipPath id='o'><path clip-rule='evenodd' d='${frame}${body}'/></clipPath>`);
    const shapes = outer
      .slice()
      .reverse()
      .map((s) => `<path d='${at(s.spread, s.x, s.y)}' fill='${s.color}'${blur(s.blur)}/>`);
    layers.push(`<g clip-path='url(#o)'>${shapes.join("")}</g>`);
  }
  if (!paint.image && !clear(paint.fill)) layers.push(`<path d='${body}' fill='${paint.fill}'/>`);
  // Inset shadows sit inside the border, over the background.
  const insets = paint.shadows.filter((s) => s.inset);
  if (insets.length && inner) {
    defs.push(`<clipPath id='i'><path d='${inner}'/></clipPath>`);
    const shapes = insets
      .slice()
      .reverse()
      .map((s) => {
        const hole = squircle(out + bl + s.spread + s.x, out + bt + s.spread + s.y, w - bl - br - 2 * s.spread, h - bt - bb - 2 * s.spread, grown(innerRadii, -s.spread), smoothing);
        return `<path fill-rule='evenodd' d='${frame}${hole}' fill='${s.color}'${blur(s.blur)}/>`;
      });
    layers.push(`<g clip-path='url(#i)'>${shapes.join("")}</g>`);
  }
  // Border: the ring between the squircle and the same squircle inset by the border widths.
  if (bt + br + bb + bl > 0) {
    const ring = `${body}${inner}`;
    const visible = paint.colors.map((c, i) => (paint.borders[i] ?? 0) > 0 && !clear(c));
    if (visible.some(Boolean)) {
      if (paint.colors.every((c, i) => !visible[i] || c === paint.colors[visible.indexOf(true)])) {
        layers.push(`<path fill-rule='evenodd' d='${ring}' fill='${paint.colors[visible.indexOf(true)]}'/>`);
      } else {
        // Sides of different colours meet on the diagonals, as CSS borders do.
        const o = out;
        const quads = [
          [o, o, o + w, o, o + w - br, o + bt, o + bl, o + bt],
          [o + w, o, o + w, o + h, o + w - br, o + h - bb, o + w - br, o + bt],
          [o + w, o + h, o, o + h, o + bl, o + h - bb, o + w - br, o + h - bb],
          [o, o + h, o, o, o + bl, o + bt, o + bl, o + h - bb],
        ];
        quads.forEach((q, i) => {
          if (!visible[i]) return;
          const pts = q.map(n).join(" ");
          // Each side's wedge reaches from the outer corner through the inner one, out past the box.
          defs.push(`<clipPath id='s${i}'><polygon points='${pts}'/></clipPath>`);
          layers.push(`<path fill-rule='evenodd' d='${ring}' fill='${paint.colors[i]}' clip-path='url(#s${i})'/>`);
        });
      }
    }
  }
  // Outline (focus rings): a ring from `offset` to `offset + width` outside the squircle.
  if (paint.outline) {
    const { width, offset, color } = paint.outline;
    layers.push(`<path fill-rule='evenodd' d='${at(offset + width)}${at(offset)}' fill='${color}'/>`);
  }
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='${n(W)}' height='${n(H)}' viewBox='0 0 ${n(W)} ${n(H)}' preserveAspectRatio='none'>` +
    (defs.length ? `<defs>${defs.join("")}</defs>` : "") +
    layers.join("") +
    "</svg>";
  return { svg, out };
}

const url = (svg: string) =>
  `url("data:image/svg+xml,${svg.replace(/%/g, "%25").replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/"/g, "%22")}")`;

export function startSquircles(root: Document | Element = document): () => void {
  const html = document.documentElement;
  const vars = getComputedStyle(html);
  const number = (name: string, fallback: number) => {
    const value = parseFloat(vars.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  };
  const ratio = number("--squircle-ratio", 0.22);
  const max = number("--squircle-max", Number.POSITIVE_INFINITY);
  const smoothing = number("--squircle-smoothing", 0.6);
  // data-squircle-force="paint" on <html> turns the native path off (to check the Safari path in Chromium).
  const native = typeof CSS !== "undefined" && CSS.supports("corner-shape", "squircle") && html.dataset.squircleForce !== "paint";
  html.dataset.squircleMode = native ? "native" : "paint";
  let gen = 0;

  const states = new WeakMap<HTMLElement, State>();
  const isClip = (el: HTMLElement) => el.dataset.squircle === "clip" || REPLACED.has(el.tagName);

  // The radius each corner's class declares (0 = that corner is square), read with the engine's own value cleared.
  // Re-read when the viewport changes, so responsive classes (max-md:rounded-none) apply.
  const ceilings = (el: HTMLElement, state: State | undefined): Four => {
    if (state?.ceilings && state.ceilings.gen === gen) return state.ceilings.radii;
    let radii: Four;
    if (el.hasAttribute("data-squircle") && el.dataset.squircle !== "clip") radii = [max, max, max, max];
    else {
      CORNERS.forEach((corner) => (el.style[corner] = ""));
      const style = getComputedStyle(el);
      radii = CORNERS.map((corner) => parseFloat(style[corner]) || 0) as Four;
      if (el.dataset.squircle === "clip" && radii.every((r) => r === 0)) radii = [max, max, max, max];
    }
    if (state) state.ceilings = { gen, radii };
    return radii;
  };

  const radiiFor = (el: HTMLElement, w: number, h: number, declared: Four): Four => {
    const short = Math.min(w, h);
    if (CAP === "tier") {
      const ideal = short * ratio;
      return declared.map((c) => (c > 0 ? Math.round(Math.min(ideal, c, max) * 100) / 100 : 0)) as Four;
    }
    const squareish = Math.max(w, h) / short <= 1.25 || el.dataset.squircle === "full";
    const radius = Math.round((squareish ? short * ratio : Math.min(short * ratio, max)) * 100) / 100;
    return declared.map((c) => (c > 0 ? radius : 0)) as Four;
  };

  // ── paint path ────────────────────────────────────────────────────────────────────────────────────────────────
  const pending = new Set<HTMLElement>();
  let frame = 0;
  const finishHidden = (el: HTMLElement) => {
    for (const a of el.getAnimations()) {
      const property = (a as Animation & { transitionProperty?: string }).transitionProperty;
      if (property && SUPPRESSED.has(property)) a.finish();
    }
  };

  const readPaint = (el: HTMLElement, state: State, lifted: boolean): Paint => {
    const s = getComputedStyle(el);
    if (lifted) {
      state.shadows = parseShadows(s.boxShadow);
      const width = parseFloat(s.outlineWidth) || 0;
      state.outline = s.outlineStyle !== "none" && width > 0 && !clear(s.outlineColor)
        ? { width, offset: parseFloat(s.outlineOffset) || 0, color: s.outlineColor }
        : null;
    }
    return {
      fill: s.backgroundColor,
      image: s.backgroundImage !== "none",
      borders: SIDES.map((side) => (s.getPropertyValue(`border-${side.toLowerCase()}-style`) === "none" ? 0 : parseFloat(s.getPropertyValue(`border-${side.toLowerCase()}-width`)) || 0)) as Four,
      colors: SIDES.map((side) => s.getPropertyValue(`border-${side.toLowerCase()}-color`)),
      shadows: state.shadows,
      outline: state.outline,
    };
  };

  const render = (el: HTMLElement, state: State, paint: Paint) => {
    const shows =
      (!paint.image && !clear(paint.fill)) ||
      paint.borders.some((b, i) => b > 0 && !clear(paint.colors[i] ?? "transparent")) ||
      paint.shadows.length > 0 ||
      paint.outline !== null;
    if (!shows) {
      if (state.key) {
        el.removeAttribute(PAINT);
        el.style.removeProperty("--squircle-paint");
        el.style.removeProperty("--squircle-outset");
        state.key = "";
      }
      return false;
    }
    const key = JSON.stringify([state.w, state.h, state.radii, paint]);
    if (key === state.key) return false;
    const { svg, out } = drawPaint(state.w, state.h, state.radii, paint, smoothing);
    el.style.setProperty("--squircle-paint", url(svg));
    el.style.setProperty("--squircle-outset", `${out}px`);
    const mode = paint.image ? "image" : "";
    const added = !el.hasAttribute(PAINT);
    if (el.getAttribute(PAINT) !== mode) el.setAttribute(PAINT, mode);
    state.key = key;
    return added;
  };

  /** Reads and redraws a batch. `lift` re-reads box-shadow and outline (hidden while painted) under one style pass. */
  const flush = (els: Iterable<HTMLElement>, lift = true) => {
    const batch = [...els].filter((el) => el.isConnected && states.has(el) && !isClip(el));
    if (!batch.length) return;
    const lifted = lift ? batch.filter((el) => el.hasAttribute(PAINT)) : [];
    lifted.forEach((el) => el.setAttribute(READ, ""));
    lifted.forEach(finishHidden);
    const paints = batch.map((el) => readPaint(el, states.get(el)!, lift));
    lifted.forEach((el) => el.removeAttribute(READ));
    const changed = batch.filter((el, i) => render(el, states.get(el)!, paints[i]!));
    // Suppressing a shadow (newly painted, or after a read) must not start a fade of the native one.
    [...lifted, ...changed].forEach(finishHidden);
  };

  const schedule = (els: Iterable<HTMLElement>) => {
    for (const el of els) if (states.has(el)) pending.add(el);
    if (!frame && pending.size) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        const batch = [...pending];
        pending.clear();
        flush(batch);
      });
    }
  };
  const tracked = (node: Element) => {
    const found: HTMLElement[] = [];
    if (node instanceof HTMLElement && states.has(node)) found.push(node);
    node.querySelectorAll<HTMLElement>(SELECTOR).forEach((el) => states.has(el) && found.push(el));
    return found;
  };

  // Colour transitions: follow them frame by frame (box-shadow and outline are kept as last read).
  const following = new Map<HTMLElement, number>();
  let followFrame = 0;
  const follow = () => {
    followFrame = 0;
    flush(following.keys(), false);
    if (following.size) followFrame = requestAnimationFrame(follow);
  };

  // ── shared: radius on resize ─────────────────────────────────────────────────────────────────────────────────
  const apply = (el: HTMLElement, w: number, h: number): boolean => {
    if (w <= 0 || h <= 0) return false;
    let state = states.get(el);
    if (!state) {
      state = { w, h, radii: [0, 0, 0, 0], shadows: [], outline: null, key: "" };
      states.set(el, state);
    }
    const radii = radiiFor(el, w, h, ceilings(el, state));
    CORNERS.forEach((corner, i) => (el.style[corner] = `${radii[i]}px`));
    state.w = w;
    state.h = h;
    state.radii = radii;
    if (native) return false;
    if (isClip(el)) {
      el.style.clipPath = `path('${squircle(0, 0, w, h, radii, smoothing)}')`;
      return false;
    }
    return true;
  };

  const resize = new ResizeObserver((entries) => {
    const painted: HTMLElement[] = [];
    for (const entry of entries) {
      const box = entry.borderBoxSize?.[0];
      const el = entry.target as HTMLElement;
      if (apply(el, box ? box.inlineSize : entry.contentRect.width, box ? box.blockSize : entry.contentRect.height)) painted.push(el);
    }
    // Drawn before this frame paints, so a resized element never shows a stretched corner.
    flush(painted);
  });

  const watched = new WeakSet<Element>();
  const watch = (el: Element) => {
    if (watched.has(el) || !(el instanceof HTMLElement)) return;
    watched.add(el);
    resize.observe(el, { box: "border-box" });
  };
  const unwatch = (el: Element) => {
    if (!watched.has(el)) return;
    watched.delete(el);
    resize.unobserve(el);
  };
  const scan = (node: Element) => {
    if (node.matches(SELECTOR)) watch(node);
    node.querySelectorAll(SELECTOR).forEach(watch);
  };
  const forget = (el: HTMLElement) => {
    states.delete(el);
    following.delete(el);
    CORNERS.forEach((corner) => (el.style[corner] = ""));
    el.style.clipPath = "";
    el.removeAttribute(PAINT);
    el.style.removeProperty("--squircle-paint");
    el.style.removeProperty("--squircle-outset");
  };

  const start = root instanceof Document ? root.documentElement : root;
  scan(start);
  const mutations = new MutationObserver((records) => {
    const restyled = new Set<HTMLElement>();
    for (const record of records) {
      record.removedNodes.forEach((node) => {
        if (!(node instanceof Element) || node.isConnected) return;
        unwatch(node);
        node.querySelectorAll(SELECTOR).forEach(unwatch);
      });
      record.addedNodes.forEach((node) => node instanceof Element && scan(node));
      const el = record.target;
      if (record.type !== "attributes" || !(el instanceof HTMLElement)) continue;
      if (record.attributeName === "class" || record.attributeName === "data-squircle" || record.attributeName === "data-shape") {
        // The corner class may have changed: forget the element and measure it again.
        if (states.has(el)) forget(el);
        unwatch(el);
        if (el.matches(SELECTOR)) watch(el);
      }
      if (!native) tracked(el).forEach((t) => restyled.add(t));
    }
    if (restyled.size) schedule(restyled);
  });
  mutations.observe(start, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: native ? ["class", "data-squircle", "data-shape"] : STATE_ATTRS,
  });
  const onViewport = () => gen++;
  window.addEventListener("resize", onViewport);

  // State that no attribute carries (:hover, :active, :focus-visible, :focus-within, validity): re-read the elements
  // on the event's path, and the rounded descendants of a `group` or `peer` whose state they may follow.
  const onState = (event: Event) => {
    const found = new Set<HTMLElement>();
    for (const node of event.composedPath()) {
      if (!(node instanceof HTMLElement)) continue;
      if (states.has(node)) found.add(node);
      if (/(^|\s)(group|peer)(\/|\s|$)/.test(node.className)) tracked(node).forEach((t) => found.add(t));
      if (node === start) break;
    }
    schedule(found);
  };
  const onTransition = (event: Event) => {
    const e = event as TransitionEvent;
    const el = e.target;
    if (!(el instanceof HTMLElement) || !states.has(el) || !FOLLOWED.test(e.propertyName)) return;
    const count = (following.get(el) ?? 0) + (e.type === "transitionrun" ? 1 : -1);
    if (count > 0) following.set(el, count);
    else {
      following.delete(el);
      schedule([el]);
    }
    if (following.size && !followFrame) followFrame = requestAnimationFrame(follow);
  };
  const scheme = window.matchMedia("(prefers-color-scheme: dark)");
  const onScheme = () => schedule(tracked(start));
  const stateEvents = ["pointerover", "pointerout", "pointerdown", "pointerup", "pointercancel", "focusin", "focusout", "input", "change"];
  const transitionEvents = ["transitionrun", "transitionend", "transitioncancel"];
  if (!native) {
    stateEvents.forEach((type) => document.addEventListener(type, onState, { capture: true, passive: true }));
    transitionEvents.forEach((type) => document.addEventListener(type, onTransition, { capture: true, passive: true }));
    scheme.addEventListener("change", onScheme);
  }

  return () => {
    resize.disconnect();
    mutations.disconnect();
    window.removeEventListener("resize", onViewport);
    stateEvents.forEach((type) => document.removeEventListener(type, onState, { capture: true }));
    transitionEvents.forEach((type) => document.removeEventListener(type, onTransition, { capture: true }));
    scheme.removeEventListener("change", onScheme);
    cancelAnimationFrame(frame);
    cancelAnimationFrame(followFrame);
  };
}
