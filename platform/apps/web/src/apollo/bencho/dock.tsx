'use client'
// Adapted for Admetos by way of Orbit. See NOTICE.md.
/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
import type { LucideIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

type Item = { key: string; label: string; Icon: LucideIcon };

/* ══ dock, distance based magnification ═══════════════════
   Scale falls off with distance from the cursor rather than
   applying only to the hovered item, which is what stops it
   reading as a row of buttons that happen to grow. */

function GlassDock({
  items: DOCK, active, onSelect: setActive,
  /* what the glyph under the cursor grows to */
  magnify = 1.32,
  /* how many neighbours either side feel it. This is the knob
     that decides whether the dock reads as a row of buttons
     that happen to grow or as a sheet being pushed up from
     underneath — at 0 it is the former, and no amount of
     magnification rescues it. */
  spread = 2,
  /* how far the nearest glyph rises out of the bar */
  lift = 8,
  /* the name that appears over whatever is under the cursor */
  labels = true,
}: {
  items: readonly Item[];
  active: string;
  onSelect: (key: string) => void;
  magnify?: number;
  spread?: number;
  lift?: number;
  labels?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);

  /* ── THE BAR READS THE POINTER, THE ITEMS DO NOT ─────────
     Each item used to carry its own onMouseEnter, which fails
     on a touch screen twice over. A mouse event is the smaller
     half of it — the real problem is that a touch is captured
     to whatever it started on, so sliding a finger along the
     dock keeps sending every event to the first icon you
     landed on and nothing else ever learns the finger arrived.

     One handler on the bar, and the index comes from where the
     pointer is: the nearest item centre to the pointer's x.
     Measured rather than derived from the index, because the
     items are not all the same width once one of them is
     magnified — the geometry moves as you sweep, which is
     exactly what makes a dock a dock, and an arithmetic guess
     would lag it. */
  const bar = useRef<HTMLElement | null>(null);
  const down = useRef(false);
  /* set when a finger has already chosen on lift, so the click
     the browser sends afterwards — aimed at whichever item the
     touch STARTED on, which is not the one it ended over — does
     not undo the choice. A mouse never sets it. */
  const chose = useRef(false);

  const at = (clientX: number) => {
    const items = bar.current?.querySelectorAll(".gdock-item");
    if (!items?.length) return null;
    let best = 0;
    let gap = Infinity;
    items.forEach((el, i) => {
      const b = el.getBoundingClientRect();
      const d = Math.abs(clientX - (b.left + b.width / 2));
      if (d < gap) { gap = d; best = i; }
    });
    return best;
  };

  /* Crossing onto a glyph, not hovering one: a sound on hover
     fires on every pixel of a sweep. Quiet, floored, and
     pitched by position so running along the dock is a scale. */
  const to = (i: number | null) => {
    setHover((_was) => {
      return i;
    });
  };

  const track = (e: React.PointerEvent) => {
    /* a mouse magnifies on hover, the way it always did; a
       finger has to be down, or the bar would answer a scroll
       passing over it */
    if (e.pointerType !== "mouse" && !down.current) return;
    to(at(e.clientX));
  };

  return (
    <nav
      className="gdock"
      aria-label="Dock"
      ref={bar}
      /* ── CAPTURE PHASE, and no pointer capture ───────────
         Two different things with confusingly similar names.

         The phase is capture because each item stops
         pointerdown propagating — it has to, or the wall card
         behind it treats a press on the dock as a press on the
         card. Bubbling handlers here never ran: measured, the
         magnification sat on item 0 through a full sweep.
         Capture runs top-down, before the child can stop it.

         What this does NOT do is call setPointerCapture. The
         touch is already captured to the item it began on
         whether we ask or not, and those events reach here
         with their real coordinates, which is all this needs.
         Capturing on the bar as well would retarget the click
         and take it from the item — breaking the mouse to fix
         the finger. */
      onPointerDownCapture={(e) => {
        down.current = true;
        /* ── disarmed HERE, not by the click ────────────────
           `chose` used to be cleared by the click it was meant
           to swallow, which assumes a click always follows a
           touch. It does not: a finger that lands on one item
           and lifts over another is a drag, and a browser is
           entitled to send no click at all. Measured — the flag
           stayed armed and ate the next real mouse click, so
           the dock ignored the first thing you pressed after
           any touch sweep. Cleared at the start of the next
           gesture instead, which is true whatever the browser
           decided to do with the last one. */
        chose.current = false;
        to(at(e.clientX));
      }}
      onPointerMoveCapture={track}
      /* ── and the touch has to CHOOSE something ────────────
         With the bar holding the capture the button underneath
         never gets its click, so the lift is where a finger
         picks: whichever item it came to rest over. A mouse is
         untouched by this — it still clicks the button. */
      onPointerUpCapture={(e) => {
        if (down.current && e.pointerType !== "mouse") {
          const i = at(e.clientX);
          if (i !== null) {
            chose.current = true;
            if (DOCK[i]!.key !== active) {
              setActive(DOCK[i]!.key);
            }
          }
        }
        down.current = false;
        if (e.pointerType !== "mouse") to(null);
      }}
      onPointerCancelCapture={() => { down.current = false; to(null); }}
      onPointerLeave={() => { if (!down.current) to(null); }}
    >
      {DOCK.map(({ key, label, Icon }, i) => {
        const d = hover === null ? 99 : Math.abs(i - hover);
        /* A raised cosine over the reach, rather than the three
           hand-picked steps this used to carry. Those could not
           be made adjustable without also picking every
           intermediate value by hand, and a curve is what the
           effect was always imitating: 1 under the cursor,
           easing to 0 at the edge of the reach, and flat zero
           past it. */
        const f =
          d > spread ? 0 : (1 + Math.cos((Math.PI * d) / (spread + 1))) / 2;
        const scale = 1 + (magnify - 1) * f;
        return (
          <button
            key={key}
            type="button"
            className="gdock-item"
            aria-label={label}
            aria-current={active === key ? "page" : undefined}
            data-near={d <= 1 ? d : undefined}
            data-active={active === key}
            /* Crossing onto a glyph, not hovering one: a sound
               on hover fires on every pixel of a mouse sweep.
               Quiet, floored, and pitched by position so
               running along the dock is a scale. */
            onClick={(event) => {
              /* the lift already chose — see `chose` */
              if (event.detail && chose.current) return;
              setActive(key);
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {/* the glyph magnifies, not the button. Scaling the
                whole item dragged the dot and the label along
                with it — the label ended up 15px further from
                the bar purely as a side effect of the zoom. */}
            <span
              className="gdock-glyph"
              style={{ transform: `translateY(${-lift * f}px) scale(${scale})` }}
            >
              <Icon size={20} strokeWidth={2} />
            </span>
            <span className="gdock-dot" data-on={active === key} />
          </button>
        );
      })}
      {labels && <DockTip items={DOCK} bar={bar} at={hover} />}
    </nav>
  );
}

/* ── ONE TIP THAT TRAVELS ─────────────────────────────────
   After the avatar tooltip in transitions.dev's share dialog: not a
   label per icon blinking on and off, but one pill that slides
   along to whichever icon is under the pointer and changes width to
   fit the new word as it goes, both on one short curve. It keeps the
   last word while it fades, so leaving the dock does not empty it
   mid-fade. Its place is read off the item it sits over, centre to
   centre, since a magnified dock does not lay out evenly. */
function DockTip({ items: DOCK, bar, at }: { items: readonly Item[]; bar: React.RefObject<HTMLElement | null>; at: number | null }) {
  const [last, setLast] = useState(0);
  const [place, setPlace] = useState<{ x: number; w: number } | null>(null);
  const word = useRef<HTMLSpanElement>(null);
  /* the first placing must not slide in from the bar's left edge:
     until it has been placed once it moves without a transition */
  const [ready, setReady] = useState(false);
  if (at !== null && at !== last) setLast(at);

  useLayoutEffect(() => {
    const nav = bar.current;
    const item = nav?.querySelectorAll<HTMLElement>(".gdock-item")[last];
    const text = word.current;
    if (!nav || !item || !text) return;
    /* offsetLeft is layout, so the glyph's own scale does not skew it */
    const w = Math.ceil(text.scrollWidth) + 24;
    setPlace({ x: item.offsetLeft + item.offsetWidth / 2 - w / 2, w });
  }, [last, bar]);
  useLayoutEffect(() => {
    if (!place || ready) return;
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, [place, ready]);

  return (
    <span
      className="gdock-tip"
      aria-hidden="true"
      data-on={at !== null && !!place}
      data-ready={ready || undefined}
      style={place ? { width: place.w, transform: `translateX(${place.x}px)` } : undefined}
    >
      <span ref={word}>{DOCK[last]?.label}</span>
    </span>
  );
}
import { BenchoSurface as OrbitFrame } from "../components/BenchoSurface";
const orbitCss = "@scope ([data-orbit-bencho=\"dock\"]) {\n:scope { font-size: 14px; line-height: normal; text-align: left; }\n*, *::before, *::after { box-sizing: border-box; }\nbutton, input, textarea, select { font: inherit; color: inherit; letter-spacing: inherit; }\nbutton { cursor: pointer; } button:disabled { cursor: default; }\n/* ── glass navigation ──────────────────────────────────────\n   Same recipe as .gcard: 60% white, 2px frost, refraction,\n   lit inner edge. Shapes differ, the material does not. */\n\n/* The bare pane. Same recipe as .gnav and .gdock, with no\n   layout of its own — for components that are just a surface\n   and want to arrange themselves. A card with a title in one\n   corner and a chip in the other is a house style, not a\n   requirement, and most things do not need either. */\n.gpane, .gnav, .gdock {\n  position: relative;\n  background: var(--pane);\n  -webkit-backdrop-filter:\n    blur(var(--g-blur, 2px)) saturate(var(--g-sat, 150%)) brightness(var(--g-bright, 100%));\n  backdrop-filter:\n    blur(var(--g-blur, 2px)) saturate(var(--g-sat, 150%)) brightness(var(--g-bright, 100%));\n  isolation: isolate;\n  color: var(--ink);}\n\n.gpane::before, .gnav::before, .gdock::before {\n  content: \"\";\n  position: absolute;\n  inset: 0;\n  border-radius: inherit;\n  /* transparent unless Stroke says otherwise — see the\n     stroke block below */\n  border: 1px solid transparent;\n  pointer-events: none;\n  z-index: 3;}\n\n/* dock */\n.gdock {\n  display: inline-flex;\n  align-items: flex-end;\n  gap: 12px;\n  padding: 12px 16px;\n  border-radius: 28px;\n  /* sideways is the dock's, up and down stays the page's — a\n     finger passing over this on the way down the wall is\n     scrolling, not picking. See .tick-row. */\n  touch-action: pan-y;}\n\n/* no tile behind the icon: scaling a translucent rectangle over\n   glass is what made this look cheap. The glyph scales instead,\n   and SVG scales cleanly at any size. */\n.gdock-item {\n  position: relative;\n  width: 44px; height: 44px;\n  border: 0;\n  background: none;\n  color: var(--ink);\n  opacity: 0.42;\n  display: grid; place-items: center;\n  cursor: pointer;\n  transition: opacity 220ms ease;}\n\n/* the magnification lives here, so the dot and the label keep\n   their own size and their own distance from the bar */\n.gdock-glyph {\n  display: grid; place-items: center;\n  transform-origin: center bottom;\n  transition: transform 420ms cubic-bezier(0.24, 1.34, 0.38, 1);}\n\n.gdock-item[data-near=\"1\"] { opacity: 0.66; }\n\n.gdock-item[data-near=\"0\"] { opacity: 1; }\n\n.gdock-item[data-active=\"true\"] { opacity: 1; }\n\n.gdock-item:focus-visible { outline: 1.5px solid var(--ink); outline-offset: 3px; border-radius: 10px; }\n\n/* the running dot, the only persistent mark in the dock */\n.gdock-dot {\n  position: absolute;\n  /* inside the item, not slung underneath it. The glyph is\n     20px in a 44px box, so anything hung off the bottom edge\n     lands 17px from the mark it belongs to. */\n  left: 50%; bottom: 3px;\n  width: 3px; height: 3px;\n  margin-left: -1.5px;\n  border-radius: 50%;\n  background: var(--ink);\n  opacity: 0;\n  transform: scale(0.4);\n  transition: opacity 220ms ease, transform 420ms cubic-bezier(0.24, 1.34, 0.38, 1);}\n\n.gdock-dot[data-on=\"true\"] { opacity: 0.55; transform: scale(1); }\n\n/* ONE tip for the whole dock (after transitions.dev's avatar\n   tooltip): a dark pill above the bar that slides to the icon under\n   the pointer and grows or shrinks to the word, both on the same\n   160ms curve, and fades in 120ms. The word is centred in a box\n   whose width animates, and the box clips it, so a longer word is\n   uncovered rather than squeezed. */\n.gdock-tip {\n  position: absolute;\n  left: 0;\n  bottom: calc(100% + 8px);\n  height: 32px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  overflow: hidden;\n  border-radius: 999px;\n  background: var(--fill-on, var(--ink));\n  color: var(--fill-slab, var(--on-ink));\n  font-family: var(--font-ui);\n  font-size: 12px;\n  font-weight: 400;\n  line-height: 32px;\n  white-space: nowrap;\n  opacity: 0;\n  pointer-events: none;\n  z-index: 2;\n  transition:\n    transform 160ms cubic-bezier(0.22, 1, 0.36, 1),\n    width 160ms cubic-bezier(0.22, 1, 0.36, 1),\n    opacity 160ms cubic-bezier(0.22, 1, 0.36, 1);\n  letter-spacing: 0em;}\n\n.gdock-tip > span { flex: none; }\n\n.gdock-tip:not([data-ready]) { transition: opacity 160ms cubic-bezier(0.22, 1, 0.36, 1); }\n\n.gdock-tip[data-on=\"true\"] { opacity: 1; }\n\n/* ── flat panes ────────────────────────────────────────────\n   Set data-surface=\"flat\" on any ancestor and every glass\n   surface under it becomes a solid fill with a hairline. The\n   inner buttons already sit on rgba(var(--ink-rgb), 0.05)\n   with no border, which is what flat wants anyway, so they\n   need nothing.\n\n   The frost is switched off at the element rather than through\n   a token. A var() holding a url() filter cannot be validated\n   at parse time, so the browser would treat it as invalid at\n   computed-value time and drop the property outright — which\n   breaks the two-declaration fallback the glass depends on. */\n/* ══ stroke ═════════════════════════════════════════════════\n   Whether a component draws a hairline round itself. OFF by\n   default, which is the change: every glass surface carried\n   one unconditionally, and a grey line round everything makes\n   a wall of components look like a wall of boxes rather than\n   a wall of things.\n\n   The line is not load-bearing. A flat pane is a fill against\n   a different fill and reads on its own; the ring was there\n   to sharpen an edge that was already there.\n\n   Placed ABOVE the glass rules on purpose. Glass draws its\n   own lit rim, and that rim is the material rather than a\n   stroke — it is what gives a pane thickness. So glass wins\n   the border wherever the two meet, and Stroke governs the\n   drawn line that flat surfaces would otherwise have. */\n[data-stroke=\"on\"] .lab::before,\n[data-stroke=\"on\"] .gcard::before,\n[data-stroke=\"on\"] .gpane::before,\n[data-stroke=\"on\"] .gnav::before,\n[data-stroke=\"on\"] .gdock::before,\n/* the playful blocks. None of them is glass, so none has a\n   lit rim for the stroke to lose to — the hairline is the\n   only edge they can have, and it is the whole of what this\n   control does for them. */\n[data-stroke=\"on\"] .esc-btn::before,\n[data-stroke=\"on\"] .slo-track::before,\n[data-stroke=\"on\"] .sek-skin::before {\n  border-color: var(--pane-edge);}\n\n/* ── the rim ─────────────────────────────────────────────────\n   Every glass surface already drew a 1px ring in one flat\n   colour. A flat rim is the single clearest tell that a thing\n   is a rectangle with a border rather than a pane with\n   thickness: real edges are lit unevenly, and evenly lit ones\n   read as ink.\n\n   So the ring becomes a gradient — bright at the corner\n   facing the light, almost nothing along the sides that run\n   edge-on to it, and a second weaker catch at the far corner\n   where the light has come through the pane and out again.\n\n   Painting a gradient in a border needs the border box filled\n   and the padding box punched out of it, which is what the\n   two masks do: one covers the whole element, one covers only\n   the inside, and compositing them apart leaves the rim. It\n   is the only way to get a gradient into a border without a\n   second element to draw it on.\n\n   Only under glass. Flat keeps its honest hairline, which is\n   what a solid pane should have. */\n[data-surface=\"glass\"] .lab::before,\n[data-surface=\"glass\"] .gcard::before,\n[data-surface=\"glass\"] .cmd::before,\n[data-surface=\"glass\"] .gpane::before,\n[data-surface=\"glass\"] .gnav::before,\n[data-surface=\"glass\"] .gdock::before {\n  border-color: transparent;\n  background:\n    linear-gradient(\n      142deg,\n      rgba(255, 255, 255, var(--g-edge-hi, 0)) 0%,\n      rgba(255, 255, 255, var(--g-edge-lo, 0)) 26%,\n      rgba(255, 255, 255, var(--g-edge-lo, 0)) 62%,\n      rgba(255, 255, 255, var(--g-edge-far, 0)) 100%\n    ) border-box;\n  -webkit-mask:\n    linear-gradient(#000 0 0) padding-box,\n    linear-gradient(#000 0 0);\n  -webkit-mask-composite: xor;\n  mask:\n    linear-gradient(#000 0 0) padding-box,\n    linear-gradient(#000 0 0);\n  mask-composite: exclude;}\n\n/* ── thickness ───────────────────────────────────────────────\n   Three marks, and between them they are the difference\n   between a pane and a wash.\n\n   The lit line along the top is where light enters the edge of\n   a real sheet. The ring is the sheet's own thickness seen\n   from straight on. The shadow underneath says the pane is\n   ABOVE the page rather than painted onto it — which is the\n   one thing a backdrop-filter alone can never say, because a\n   filter has no depth.\n\n   All three ride on --glass and are gone at zero, where the\n   fallbacks take over and the surface is flat. */\n[data-surface=\"glass\"] .lab,\n[data-surface=\"glass\"] .gcard,\n[data-surface=\"glass\"] .cmd,\n[data-surface=\"glass\"] .gpane,\n[data-surface=\"glass\"] .gnav,\n[data-surface=\"glass\"] .gdock {\n  box-shadow: var(--g-shadow,\n    /* the top face, catching light through the thickness of\n       the pane — inside the rim, not on it */\n    inset 0 1px 0 rgba(255, 255, 255, var(--g-spec, 0)),\n    /* And what it casts on the page below — wide and soft\n       rather than tight and close. It is a different claim\n       about how far the pane floats, and the softer one is\n       what reads as a sheet resting above the page instead of\n       a card stuck to it. */\n    0 10px 40px rgba(var(--shadow-rgb), var(--g-lift, 0)));}\n\n[data-surface=\"flat\"] .lab,\n[data-surface=\"flat\"] .gcard,\n[data-surface=\"flat\"] .cmd,\n[data-surface=\"flat\"] .gnav,\n[data-surface=\"flat\"] .gdock {\n  -webkit-backdrop-filter: none;\n  backdrop-filter: none;}\n\n/* ── a flat rim, for comparison ──────────────────────────────\n   Reverts the graded rim to one colour all the way round —\n   which is what almost every published glass snippet does,\n   Apple's own included. It is here so the two can be judged\n   against each other on the same ground rather than taken on\n   trust, and it applies only inside a test board. */\n.gtry[data-rim=\"flat\"] .lab::before,\n.gtry[data-rim=\"flat\"] .gcard::before,\n.gtry[data-rim=\"flat\"] .cmd::before,\n.gtry[data-rim=\"flat\"] .gpane::before,\n.gtry[data-rim=\"flat\"] .gnav::before,\n.gtry[data-rim=\"flat\"] .gdock::before {\n  border-color: var(--try-edge, transparent);\n  background: none;\n  -webkit-mask: none;\n  mask: none;}\nbutton, [role=button] {font-weight:var(--bench-weight) !important;}\nbutton:focus-visible, [role=button]:focus-visible, [role=slider]:focus-visible {outline:2px solid var(--signal);outline-offset:3px;}\nbutton svg[data-jiggicon] { flex-shrink: 0; }\n@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; scroll-behavior:auto !important; } }\n}";
export default function OrbitGlassDock(props: import("react").ComponentProps<typeof GlassDock>) {return <OrbitFrame id="dock" css={orbitCss}><GlassDock {...props}/></OrbitFrame>}
