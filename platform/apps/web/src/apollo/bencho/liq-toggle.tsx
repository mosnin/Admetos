// Controlled field, accessible name and reduced motion adapted for Admetos. See NOTICE.md.
'use client'
/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
import { useEffect, useMemo, useRef, useState } from "react";
import { animate, motion, useMotionValue, useSpring, useTransform, useVelocity } from "motion/react";

/* ── what this block expects the page to provide ───────

#liq-goo — an SVG filter the stylesheet points at. Mount it once,
   anywhere in the page, inside an <svg width="0" height="0"
   style={{ position: "absolute" }}><defs>…</defs></svg>:

   <filter id="liq-goo" x="-50%" y="-50%" width="200%" height="200%"
           colorInterpolationFilters="sRGB">
     <feGaussianBlur in="SourceGraphic" stdDeviation={7} result="smear" />
     <feColorMatrix
       in="smear"
       type="matrix"
       values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -10"
     />
   </filter>
*/

/* ══ Liquid ═══════════════════════════════════════════════
   Three metaball studies: a toggle, a reorderable list, and
   a create menu.

   RECONSTRUCTED. The original file was destroyed; this is
   rebuilt against the surviving stylesheet, which specifies
   the geometry, the layering and the timing exactly. The
   behaviour matches what index.css and the catalog demos
   require. The original's internal reasoning is not
   recoverable and is not reproduced here.

   ── the shared constraint ───────────────────────────────
   Everything on a filtered layer must be OPAQUE. The goo
   filter thresholds alpha, so a translucent fill under it
   disappears. That is why each of these has two layers: an
   opaque blob layer that carries the filter, and an unfiltered
   layer above it carrying the text — antialiased type would
   be eaten by the same threshold. */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* ══ 1 · Toggle ═══════════════════════════════════════════
   Two blobs, not one. The thumb crosses at once and a smaller
   drop follows it late, so for most of the crossing the pair
   is stretched into a single waisted capsule. They must stay
   OVERLAPPED — a goo bridge across a real gap comes out thin
   and reads as two blobs and a thread. */

const TRACK = 92;
/* ── the droplet, and the air round it ─────────────────────
   36 in a 46 track, so five pixels of track show all the way
   round. It was 40 with three, which is a thumb pressed into
   its slot; five is a droplet sitting in one.

   PAD is the same five, and it has to be: the inset at the
   ends and the inset above and below are the same gap seen
   twice, and at 40/4 they were 3 and 4 — near enough to look
   like a mistake rather than a decision.

   The size is handed to the stylesheet as `--liq-thumb`
   rather than written there as well. The travel maths needs
   it and so does the circle, and two copies of a number that
   must agree is one copy too many. */
const THUMB = 36;
const PAD = (46 - THUMB) / 2;

/* the two ends of the thumb's travel, and the line between */
const SHUT_X = PAD;
const OPEN_X = TRACK - THUMB - PAD;
const MID_X = (SHUT_X + OPEN_X) / 2;

/* 23 is half of the 46px track — the pill it already is. The
   thumb stays round whatever this says: it is a droplet, and
   the whole component is about liquid. */

function Toggle({
  /* how much the droplet lengthens into its own travel,
     0..100 — the dragging ball's knob, and the same idea */
  stretch = 36,
  checked: on, onChange: setOn, disabled, label,
  /* how fast it crosses, 0..100 */
  speed = 50,
}: {
  stretch?: number;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label: string;
  speed?: number;
}) {
  /* held, so the settling spring knows to keep out of the way
     while a finger owns the thumb */
  const [held, setHeld] = useState(false);
  /* the pointer is over the switch. State and not `:hover`,
     because what it drives is a spring in the same transform
     the position lives in — see the note on `swell`. */
  const [hot, setHot] = useState(false);
  /* ── NO GOO. There is nothing left for it to merge. ──────
     The filter existed to fuse the thumb with the straggler
     running behind it: blur everything, then threshold the
     alpha, and two overlapping circles come out as one waisted
     capsule. With the straggler gone it had one circle to
     work on, and a blur-then-threshold pass over a single
     round shape cannot improve it — it can only soften the
     edge, which is exactly what it was doing. That is the
     answer to "why does the dot look low definition": it was
     being rasterised, blurred nine pixels and re-cut at a
     contrast of 19, every frame, for no gain.

     A plain DOM circle with a border-radius is drawn by the
     browser at device resolution and stays crisp at any zoom
     the wall or the canvas asks for. The stretch is a CSS
     transform now rather than a deformation the filter had to
     carry, so nothing here needs the pass. */
  const rail = useRef<HTMLButtonElement | null>(null);
  const grip = useRef<{ id: number; grab: number | null; moved: boolean } | null>(null);

  /* ── ONE POSITION, WRITTEN TWO WAYS ──────────────────────
     The thumb's x is a motion value rather than a prop, which
     is what lets a finger and a spring both drive it without
     one of them having to know about the other: a drag writes
     it directly, a release animates it, and nothing re-renders
     either way.

     The straggler is a SPRING FOLLOWING that value. It used to
     be the same target with a delay on it, which is a good
     description of a click and a poor one of a drag — a delay
     means the drop sets off late and arrives at a place the
     thumb left; a spring means it is always chasing wherever
     the thumb is now, and it stretches by exactly as much as
     you are moving. Drag slowly and the pair stays one shape;
     flick and the goo necks out behind it. */
  const x = useMotionValue<number>(on ? OPEN_X : SHUT_X);

  /* ── ONE BODY. STRETCH, NOT A TRAIL. ─────────────────────
     There was a second, smaller blob running behind this one
     on a lagging spring, and the goo between them necked into
     a thread — which is what a trail IS, and what it looks
     like: a droplet dragging a tail, or at speed two separate
     circles. The dragging ball had the same thing and lost it
     for the same reason; its note is the long version.

     What replaces it is the ball's own answer. The ONE body
     lengthens along its direction of travel and thins across
     it, so the elasticity is in the shape of the thing moving
     rather than in something left behind — and there is
     nothing to leave behind, because there is nothing behind
     it.

     Area is kept: scaleY is 1/scaleX, so the thumb is the same
     amount of droplet whatever it is doing. */
  const vel = useVelocity(x);
  const eased = useSpring(vel, { stiffness: 380, damping: 34, mass: 0.6 });
  /* ── the divisor is the whole tuning ─────────────────────
     The thumb's peak speed on a 44px crossing is about 150px
     a second, so dividing by 1400 asked it to reach 1400 to
     mean anything: measured, the stretch peaked at 1.039 —
     arithmetically present and invisible. 600 puts the peak at
     about 1.09 at the default, which is the ball's own kind of
     give, and the cap at 0.4 leaves the top of the knob
     somewhere to go. */
  const lengthen = (v: number) =>
    1 + Math.min(0.4, Math.abs(v) / 600) * (clamp(stretch, 0, 100) / 100);

  /* ── the hover swell goes in the SAME transform ──────────
     It was the CSS `scale` property, on the reasoning that
     `scale` is its own property and would compose with
     whatever the transform was doing. It composes, but not
     independently: the individual transform properties apply
     BEFORE `transform`, so `scale: 1.035` scaled the
     coordinate system that `translateX(51px)` then moved
     through — 51 became 52.8, and the droplet drifted toward
     the end of the track it was already sitting at.

     It only showed on the ON state, and the arithmetic says
     why: the error is the translate times 3.5%, and the
     translate is 5 when the switch is off and 51 when it is
     on. Measured at 51 — the right margin should have gone
     5 to 4.37 and went to 2.58 instead.

     Multiplied into scaleX and scaleY here, it is a swell
     about the droplet's own centre and the position is
     untouched. The stretch stays area-preserving inside it. */
  const swell = useSpring(hot ? 1.035 : 1, {
    stiffness: 380,
    damping: 34,
    mass: 0.6,
  });
  const wide = useTransform([eased, swell], ([v = 0, s = 1]: number[]) => lengthen(v) * s);
  const tall = useTransform([eased, swell], ([v = 0, s = 1]: number[]) => s / lengthen(v));

  /* ── how the thumb lands when it is let go ───────────────
     Bounce is the damping and Speed is the stiffness, so both
     knobs are properties of one spring rather than of a curve.

     SOFTER THAN IT WAS. At 220/20 the default zeta was 0.71
     and the crossing was quick with a visible snap at the end
     — a switch throwing itself to the other side. 170/21.5 is
     zeta 0.87: it still arrives with a hint of give, and the
     hint is the whole of it. The dragging ball is the
     reference, and what makes that one feel gentle is not a
     slow spring but the absence of a hard stop; the same
     applies here, and the goo doing the necking is the other
     half of it.

     Damping is a constant now. It was the Bounce knob, and a
     switch is not a thing anybody wants a bounce dial on: the
     whole range from dead to lively is the difference between
     a control that works and one that is showing off, and 21.5
     is the answer. Speed still moves, because how fast a
     switch crosses is a real question. */
  const settle = useMemo(
    () => ({
      type: "spring" as const,
      stiffness: 170 - (50 - speed) * 1.1,
      damping: 21.5,
      mass: 0.9,
    }),
    [speed],
  );

  /* Rest is wherever `on` says, and it is only ever applied
     when nothing is holding the thumb. The cleanup stopping
     the animation is what makes grabbing it mid-flight work:
     `held` turning true tears down the settle and leaves the
     value exactly where the spring had got to. */
  useEffect(() => {
    if (held) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      x.jump(on ? OPEN_X : SHUT_X);
      return;
    }
    const run = animate(x, on ? OPEN_X : SHUT_X, settle);
    return () => run.stop();
  }, [on, held, x, settle]);

  /* the component is drawn at whatever fraction the card
     allows, so a client delta has to be divided back out
     before it means anything in the track's own units */
  const local = (clientX: number) => {
    const el = rail.current;
    if (!el) return 0;
    const b = el.getBoundingClientRect();
    const k = b.width / (el.offsetWidth || b.width) || 1;
    return (clientX - b.left) / k;
  };

  const down = (e: React.PointerEvent) => {
    /* ── NO OFFSET YET. It is taken at the first MOVE. ──────
       This used to decide here: grabbed on the thumb it kept
       the offset you took hold of, and grabbed anywhere else
       it set the offset to half a thumb so the droplet "came
       to the finger and centred under it". It did not come —
       it TELEPORTED. `x.set()` is a hard write with no spring
       behind it, so the first pointermove after an off-thumb
       press moved the droplet the whole way in a single frame.
       Measured: pressed at 80 with the droplet at 5, it went
       46px between two frames.

       Taking the offset at the first move instead means that
       move produces no displacement at all and every one after
       it tracks the delta — so a drag always starts from where
       the droplet actually is. There is no press anywhere on
       this control that can make it jump.

       What it costs: an off-thumb press-and-drag no longer
       brings the droplet under your finger, it moves it by how
       far you dragged. On a 92px track you are never far from
       the thumb, and a 46px teleport is the worse of the
       two. */
    grip.current = { id: e.pointerId, grab: null, moved: false };
    setHeld(true);
    /* it throws if the id is not a live pointer — a synthetic
       event from a test or a rehearsal is exactly that — and
       the drag is perfectly usable without it, so it must not
       take the grab down with it */
    try { rail.current?.setPointerCapture(e.pointerId); } catch { /* not live */ }
  };

  const move = (e: React.PointerEvent) => {
    const g = grip.current;
    if (!g || g.id !== e.pointerId) return;
    const at = local(e.clientX);
    /* the offset, taken from where the droplet IS — see the
       note in `down`. The first move therefore asks for
       exactly the position it already has. */
    if (g.grab === null) g.grab = at - x.get();
    const next = clamp(at - g.grab, SHUT_X, OPEN_X);
    if (Math.abs(next - x.get()) > 0.4) g.moved = true;
    x.set(next);
    /* the continuous voice, pitched to where it has got to and
       floored so a fast sweep is a rise and not a rattle */
    /* it flips as it passes the middle rather than on release,
       so the track answers under your finger */
    const past = next > MID_X;
    if (past !== on) { setOn(past); }
  };

  const up = (e: React.PointerEvent) => {
    const g = grip.current;
    if (!g) return;
    grip.current = null;
    /* ── AND THE RELEASE IS GUARDED TOO ────────────────────
       `releasePointerCapture` throws if the pointer was never
       captured — which is now possible, because the capture in
       `down` is itself guarded and can quietly fail. Unguarded
       it threw before `setHeld(false)`, and a switch left
       `held` never settles: the rest spring is torn down while
       held, so the droplet stopped wherever the drag ended and
       stayed there. Caught in a test, where the synthetic
       pointer made the capture fail every time — but a real
       pointer that is gone by the time the handler runs does
       the same thing. */
    try { rail.current?.releasePointerCapture?.(e.pointerId); } catch { /* never captured */ }
    /* A press that never travelled is a CLICK, and a click
       toggles — the switch has to keep working as a switch. */
    if (!g.moved) { setOn(!on); }
    setHeld(false);
  };

  return (
    <div className="liq-well" style={{ "--liq-thumb": `${THUMB}px` } as React.CSSProperties}>
      <button
        ref={rail}
        className="liq-sw"
        data-on={on}
        role="switch"
        aria-checked={on}
        aria-label={label}
        type="button"
        disabled={disabled}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={() => { grip.current = null; setHeld(false); }}
        onPointerEnter={() => setHot(true)}
        onPointerLeave={() => setHot(false)}
        onClick={e => { if (e.detail === 0) setOn(!on); }}
      >
        <span className="liq-sw-blobs" aria-hidden="true">
          <motion.span className="liq-thumb" style={{ x, scaleX: wide, scaleY: tall }} />
        </span>
      </button>
    </div>
  );
}
import { BenchoSurface as OrbitFrame } from "../components/BenchoSurface";
const orbitCss = "@scope ([data-orbit-bencho=\"liq-toggle\"]) {\n:scope { font-size: 14px; line-height: normal; text-align: left; }\n*, *::before, *::after { box-sizing: border-box; }\nbutton, input, textarea, select { font: inherit; color: inherit; letter-spacing: inherit; }\nbutton { cursor: pointer; } button:disabled { cursor: default; }\n/* ── the rest of them ────────────────────────────────────────\n   Not every block has a ::before to hang a border on, and\n   giving each one a pseudo-element it does not otherwise need\n   is a lot of stylesheet for a hairline. A 1px spread shadow\n   is the same mark by another means — the create menu has\n   used exactly this since it was written, for exactly this\n   reason — and it composites without touching layout.\n\n   This is what makes Stroke honest on every entry rather than\n   on the dozen that happened to be built on a glass pane. */\n[data-stroke=\"on\"] .bal,\n[data-stroke=\"on\"] .bar-rail,\n[data-stroke=\"on\"] .fan-core,\n[data-stroke=\"on\"] .step-pill,\n[data-stroke=\"on\"] .liq-sw,\n[data-stroke=\"on\"] .deck-card,\n[data-stroke=\"on\"] .tick-row,\n/* NOT the rows. Stroke is a question about the block's own\n   edge, and hanging it on every row inside drew four\n   hairlines in the middle of a panel that still had none\n   round it. `.lab` already carries the ::before this control\n   was built for, and the roster's box is a .lab. */\n\n/* ── a ring on a metaball ────────────────────────────────────\n   The reorder list's rows are blobs on a filtered layer, and a\n   spread shadow drawn there does not survive: the blur smears\n   it and the alpha row then crushes what is left to nothing,\n   so Stroke appeared to do nothing on this block in either\n   theme.\n\n   The ring goes on the UNFILTERED twin instead. Every row is\n   drawn twice — a blob that merges and an ink layer above it\n   that carries the avatar and the name — and the two share\n   their geometry exactly, so an outline on the top one traces\n   the shape of the bottom one for free. */\n/* ── and the node card ─────────────────────────────────────\n   It drew its hairline unconditionally for a revision, which\n   is the one thing a block with a Stroke control must not do:\n   the control then reads as broken in the Off position,\n   because the edge it promises to remove is still there. The\n   ring follows the card's own corner, which is a knob. */\n[data-stroke=\"on\"] .nod-card {\n  box-shadow: 0 0 0 1px var(--pane-edge);\n  border-radius: var(--nod-r, 20px);}\n\n/* ════ liquid ═══════════════════════════════════════════════\n   Three studies in one filter. Prefix liq-.\n\n   Every one of these is two layers in register: opaque shapes\n   on a layer carrying url(#liq-goo), and anything that needs\n   a crisp edge — text, a hit area — riding above on a layer\n   that carries no filter at all. The goo eats translucency\n   and mangles glyphs, so nothing else can share the layer. */\n\n/* ── 1 · liquid toggle ───────────────────────────────────── */\n.liq-well {\n  width: 240px; height: 130px;\n  display: grid; place-items: center;}\n\n/* ── BLACK AND WHITE, AND NO EDGE OF ITS OWN ────────────────\n   The on state was a green wash with a green ring, which made\n   this the only block on the bench asserting a colour nothing\n   else uses — and a switch does not need a hue to say it is\n   on. It inverts instead: a light track with a dark thumb\n   becomes a dark track with a light one, which is the strongest\n   thing two colours can say and the only thing this component\n   has to say.\n\n   `--fill-on` / `--fill-slab` rather than --ink / --board, so\n   the pair follows the Fill control the entry declares instead\n   of naming a colour twice.\n\n   And no inset ring. It carried one unconditionally, which is\n   an edge the Stroke switch cannot take away — the same bug\n   the sleep pill, the command bar and the Notify pill all had.\n   Stroke's own rule is a few hundred lines up. */\n.liq-sw {\n  position: relative;\n  width: 92px; height: 46px;\n  padding: 0; border: 0;\n  /* ── ALWAYS A PILL ────────────────────────────────────────\n     It took a Corner knob for a while and does not any more.\n     A switch is a pill: that is the shape the gesture is named\n     after, and squaring it turns a thing you slide into a\n     thing you click. The droplet inside followed the knob too,\n     concentrically, and the same argument applies twice over —\n     one number that could only ever make the component less\n     like itself. */\n  border-radius: 999px;\n  /* ── OFF IS THE SLAB, NOT A GREY ─────────────────────────\n     The two states are the two ends of the fill's own ramp,\n     and OFF is the light end of it: the track is the slab —\n     white on a light fill, near-black on a dark one — and the\n     dot is a grey mixed toward it. ON is the inversion, ink\n     track and slab dot, which is what it always was.\n\n     Read across the pair, the TRACK carries the state and the\n     dot is along for the ride. It was the other way round:\n     the off track was a 12% wash and the dot was full ink, so\n     the loud half of the switch was the part that only moves.\n\n     It reads because the card behind is not white — the stage\n     is the board's own grey, so a white pill on it is an\n     object. Stroke's hairline is there for anywhere it is\n     not. */\n  background: var(--fill-slab, var(--card));\n  cursor: pointer;\n  /* it is a rail you can push along, not only a button */\n  touch-action: none;\n  transition: background 420ms ease;}\n\n.liq-sw[data-on=\"true\"] { background: var(--fill-on, var(--ink)); }\n\n.liq-sw-blobs {\n  position: absolute; inset: 0;}\n\n/* opaque on purpose: a goo filter over a translucent fill\n   thresholds the alpha away and the shape disappears */\n/* left: 0 is not optional. These are inline elements, so with\n   left: auto the static position is wherever the line box put\n   them — and the button they sit in centres its text, which\n   pushed both blobs to the middle of the track and the thumb\n   clean off the end of it. */\n/* ── the droplet, and it is the ONLY body ───────────────────\n   There was a second, smaller blob running behind it on a\n   lagging spring; the goo between them necked into a thread,\n   which is what a trail is and what it looks like. It is one\n   body that stretches now — see the note in Liquid.tsx, and\n   the dragging ball's, which lost the same thing first.\n\n   `left: 0` is not optional. It is an inline element, so with\n   `left: auto` the static position is wherever the line box\n   put it — and the button it sits in centres its text, which\n   pushed the thumb to the middle of the track.\n\n   OPAQUE on purpose: a goo filter over a translucent fill\n   thresholds the alpha away and the shape disappears. Which\n   is why the grey is a `color-mix` and not an alpha — see the\n   note where the off colour is chosen. */\n.liq-thumb {\n  position: absolute;\n  left: 0; top: 50%;\n  /* the size comes from Liquid.tsx, which also needs it for the\n     travel — one number, so the circle and the distance it\n     crosses cannot disagree */\n  width: var(--liq-thumb, 36px); height: var(--liq-thumb, 36px);\n  margin-top: calc(var(--liq-thumb, 36px) / -2);\n  border-radius: 999px;\n  background: color-mix(in srgb, var(--fill-on, var(--ink)) 19%, var(--fill-slab, var(--card)));\n  /* transform is Framer's — a CSS transition on the same\n     property re-interpolates every frame the spring writes,\n     and what you see is the easing, not the spring. The colour\n     is the only thing here that eases, and it is the only one\n     that can: everything else about this element is written\n     into one transform by Framer. */\n  transition: background 420ms ease;}\n\n/* ON inverts the pair: ink track, slab droplet. The two states\n   are the two ends of the fill's ramp and never two values of\n   the same one. */\n.liq-sw[data-on=\"true\"] .liq-thumb { background: var(--fill-slab, var(--board)); }\n\n@media (prefers-reduced-motion: reduce) {\n  .liq-thumb, .liq-pill, .liq-bead { transition-duration: 160ms; }\n}\nbutton, [role=button] {font-weight:var(--bench-weight) !important;}\nbutton:focus-visible, [role=button]:focus-visible, [role=slider]:focus-visible {outline:2px solid var(--signal);outline-offset:3px;}\nbutton svg[data-jiggicon] { flex-shrink: 0; }\n@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; scroll-behavior:auto !important; } }\n}";
export default function OrbitToggle(props: import("react").ComponentProps<typeof Toggle>) {return <OrbitFrame id="liq-toggle" css={orbitCss}><Toggle {...props}/></OrbitFrame>}
