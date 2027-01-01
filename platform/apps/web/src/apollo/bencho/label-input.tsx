'use client'
// Adapted for Admetos by way of Orbit. See NOTICE.md.
/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
import { useId, useLayoutEffect, useRef, useState } from "react";


/* ══ Label input ══════════════════════════════════════════
   A field whose label is its placeholder until you are in it.
   On focus the label lifts into the top edge with a small hop
   running along its letters, the outline darkens in place, and
   the top line parts under the label from its middle outward.

   ── ONE THING MOVES ─────────────────────────────────────
   It used to DRAW its outline out of the notch, both ways
   round the field — and that was the field performing, which
   is too much for a thing you focus forty times a day. Now the
   outline is always whole; focus only changes its ink and
   opens the gap. The label is the event, and the line makes
   room for it.

   The gap is two short paths across the notch, each from the
   middle to one side, retracted from the middle outward by a
   negative dash offset. */

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

const H = 52;
/* the lifted label's size, against its resting one */
const S = 0.78;
/* the stroke sits half a stroke inside the box so none of it
   is clipped by the svg's own edge */
const IN = 0.75;

type Field = Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  label: string;
  value: string;
  onChange: (value: string) => void;
  corner?: number;
};

function LabelInput({ label, corner = 16, value, onChange, ...field }: Field) {
  const r = clamp(corner, 0, H / 2);
  const generated = useId();
  const id = field.id || generated;
  const [focus, setFocus] = useState(false);
  const [W, resize] = useState(280);
  const box = useRef<HTMLDivElement>(null);
  const lab = useRef<HTMLLabelElement>(null);
  const [lw, setLw] = useState(40);
  useLayoutEffect(() => {
    const measure = () => {
      if (lab.current) setLw(lab.current.offsetWidth);
      if (box.current) resize(box.current.offsetWidth);
    };
    const observer = new ResizeObserver(measure);
    if (box.current) observer.observe(box.current);
    if (lab.current) observer.observe(lab.current);
    measure();
    return () => observer.disconnect();
  }, []);
  const up = focus || value.length > 0;

  /* ── where the label sits, and the gap it leaves ─────────
     Never inside the corner's curve: the notch has to open on
     the straight part of the top edge, so a rounder field
     starts its label further in. */
  const lx = Math.max(14, r + 4);
  const x0 = Math.max(r * 0.6, lx - 5);
  const x1 = lx + lw * S + 5;
  const a = r - IN;
  const R = W - IN;
  const B = H - IN;
  const mid = W / 2;
  /* the gap, as two halves from its middle to each side */
  const nm = (x0 + x1) / 2;
  const gapL = `M${nm},${IN} L${x0},${IN}`;
  const gapR = `M${nm},${IN} L${x1},${IN}`;
  /* right: from the notch, clockwise, to the bottom middle */
  const right = r > 0
    ? `M${x1},${IN} L${W - r},${IN} A${a},${a} 0 0 1 ${R},${r} L${R},${H - r} A${a},${a} 0 0 1 ${W - r},${B} L${mid},${B}`
    : `M${x1},${IN} L${R},${IN} L${R},${B} L${mid},${B}`;
  /* left: from the notch, the other way round, to the same point */
  const left = r > 0
    ? `M${x0},${IN} L${r},${IN} A${a},${a} 0 0 0 ${IN},${r} L${IN},${H - r} A${a},${a} 0 0 0 ${r},${B} L${mid},${B}`
    : `M${x0},${IN} L${IN},${IN} L${IN},${B} L${mid},${B}`;

  return (
    <div className="lbi" data-up={up} data-focus={focus} data-filled={value.length > 0}>
      <div
        className="lbi-box" ref={box}
        style={{ width: "100%", height: H, borderRadius: r, "--lbi-x": `${lx}px` } as React.CSSProperties}
      >
        <svg className="lbi-ring" preserveAspectRatio="none" width="100%" height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
          <path d={right} />
          <path d={left} />
          <path className="lbi-gap" d={gapL} pathLength={1} />
          <path className="lbi-gap" d={gapR} pathLength={1} />
        </svg>

        <label className="lbi-label" htmlFor={id} ref={lab}>
          {[...label].map((ch, i) => (
            <span key={i} style={{ "--i": i } as React.CSSProperties}>{ch}</span>
          ))}
        </label>

        <input
          aria-label={label}
          {...field}
          id={id}
          type="text"
          className="lbi-field"
          value={value}
          onFocus={event => { setFocus(true); field.onFocus?.(event); }}
          onBlur={event => { setFocus(false); field.onBlur?.(event); }}
          onChange={event => onChange(event.target.value)}
        />
      </div>
    </div>
  );
}
import { BenchoSurface as OrbitFrame } from "../components/BenchoSurface";
const orbitCss = "@scope ([data-orbit-bencho=\"label-input\"]) {\n:scope { font-size: 14px; line-height: normal; text-align: left; }\n*, *::before, *::after { box-sizing: border-box; }\nbutton, input, textarea, select { font: inherit; color: inherit; letter-spacing: inherit; }\nbutton { cursor: pointer; } button:disabled { cursor: default; }\n/* ══ Label input ═══════════════════════════════════════════\n   lab/LabelInput.tsx. Positioned at the root for the canvas\n   halo — see the note on .gen. */\n.lbi {\n  position: relative;\n  font-family: var(--font-ui);\n  display: grid;\n  place-items: center;\n  /* room above the field for the lifted label */\n  padding-top: 12px;}\n\n/* no fill: the field is only its outline */\n.lbi-box {\n  position: relative;\n  background: transparent;\n  cursor: text;}\n\n/* ── the outline ────────────────────────────────────────────\n   Always whole. At rest a hairline of grey; focused, the ink\n   at a hair heavier; left filled, a grey a step darker than\n   rest. The gap across the top is the only part that moves. */\n.lbi-ring {\n  position: absolute;\n  inset: 0;\n  overflow: visible;\n  pointer-events: none;}\n\n.lbi-ring path {\n  fill: none;\n  stroke: color-mix(in srgb, var(--fill-on, var(--ink)) 32%, var(--fill-slab, #ffffff));\n  stroke-width: 1;\n  stroke-linecap: butt;\n  transition: stroke 220ms ease, stroke-width 220ms ease;}\n\n.lbi[data-focus=\"true\"] .lbi-ring path {\n  stroke: var(--ink);\n  stroke-width: 1.5;}\n\n.lbi[data-filled=\"true\"]:not([data-focus=\"true\"]) .lbi-ring path {\n  stroke: color-mix(in srgb, var(--fill-on, var(--ink)) 32%, var(--fill-slab, #ffffff));}\n\n/* the gap: whole at rest, parting from its middle when the\n   label lifts. The dash is longer than the path so offset 0\n   is the whole line and -1 is none of it. */\n.lbi-gap {\n  stroke-dasharray: 1 2;\n  stroke-dashoffset: 0;\n  transition: stroke 220ms ease, stroke-width 220ms ease,\n    stroke-dashoffset 420ms cubic-bezier(0.22, 1, 0.36, 1);}\n\n.lbi[data-up=\"true\"] .lbi-gap { stroke-dashoffset: -1; }\n\n/* ── the label ──────────────────────────────────────────────\n   Its placeholder self in the middle of the field, and its\n   lifted self centred on the top edge — the second is the\n   first moved up by half the field and scaled from its left. */\n.lbi-label {\n  position: absolute;\n  left: var(--lbi-x);\n  top: 50%;\n  font-size: 16px;\n  line-height: 1;\n  letter-spacing: -0.01em;\n  white-space: pre;\n  color: var(--ink-4);\n  transform-origin: left center;\n  transform: translateY(-50%);\n  transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1), color 220ms ease;\n  cursor: text;\n  -webkit-user-select: none;\n  user-select: none;}\n\n.lbi[data-up=\"true\"] .lbi-label {\n  transform: translateY(-50%) translateY(-26px) scale(0.78);\n  color: var(--ink-3);}\n\n.lbi[data-focus=\"true\"] .lbi-label { color: var(--fill-on, var(--ink)); }\n\n.lbi-label span { display: inline-block; }\n\n/* the hop: each letter lifts a hair and settles, one after the\n   next, so the word ripples as it rises */\n.lbi[data-focus=\"true\"] .lbi-label span {\n  animation: lbi-hop 460ms cubic-bezier(0.3, 0.7, 0.3, 1) both;\n  animation-delay: calc(var(--i) * 24ms);}\n\n.lbi-field {\n  position: absolute;\n  inset: 0;\n  width: 100%;\n  height: 100%;\n  padding: 0 0 0 var(--lbi-x);\n  border: 0;\n  border-radius: inherit;\n  background: transparent;\n  font: inherit;\n  font-size: 16px;\n  letter-spacing: -0.01em;\n  color: var(--fill-on, var(--ink));\n  outline: none;}\n\n/* the reveal: the text passes through a soft blur rather than\n   snapping between dots and letters. Two names so a second\n   press restarts it. */\n.lbi-field[data-flip=\"1\"] { animation: lbi-flip-a 260ms ease-out; }\n\n.lbi-field[data-flip=\"0\"] { animation: lbi-flip-b 260ms ease-out; }\n\n.lbi-eye {\n  position: absolute;\n  right: 10px;\n  top: 50%;\n  width: 30px;\n  height: 30px;\n  margin-top: -15px;\n  display: grid;\n  place-items: center;\n  padding: 0;\n  border: 0;\n  border-radius: 999px;\n  background: transparent;\n  color: var(--ink-4);\n  cursor: pointer;\n  transition: color 160ms ease, scale 160ms cubic-bezier(0.22, 1, 0.36, 1);}\n\n.lbi-eye:hover { color: var(--fill-on, var(--ink)); }\n\n.lbi-eye:active { scale: 0.96; }\n\n/* the two icons in one place, trading places */\n.lbi-eye svg {\n  grid-area: 1 / 1;\n  transition: opacity 220ms ease, scale 220ms cubic-bezier(0.22, 1, 0.36, 1), filter 220ms ease;}\n\n.lbi-eye svg:last-child { opacity: 0; scale: 0.7; filter: blur(2px); }\n\n.lbi-eye[data-show=\"true\"] svg:first-child { opacity: 0; scale: 0.7; filter: blur(2px); }\n\n.lbi-eye[data-show=\"true\"] svg:last-child { opacity: 1; scale: 1; filter: none; }\n\n@media (prefers-reduced-motion: reduce) {\n  .lbi-ring path,\n    .lbi-gap,\n    .lbi-label { transition-duration: 160ms; }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .lbi[data-focus=\"true\"] .lbi-label span,\n    .lbi-field { animation: none; }\n}\n\n@keyframes lbi-hop {\n  0% { transform: translateY(0); }\n  38% { transform: translateY(-3px); }\n  100% { transform: translateY(0); }}\n\n@keyframes lbi-flip-a { from { filter: blur(3px); opacity: 0.5; } }\n\n@keyframes lbi-flip-b { from { filter: blur(3px); opacity: 0.5; } }\nbutton, [role=button] {font-weight:var(--bench-weight) !important;}\nbutton:focus-visible, [role=button]:focus-visible, [role=slider]:focus-visible {outline:2px solid var(--signal);outline-offset:3px;}\nbutton svg.lucide { flex-shrink: 0; }\n@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; scroll-behavior:auto !important; } }\n}";
export default function OrbitLabelInput(props: import("react").ComponentProps<typeof LabelInput>) {return <OrbitFrame id="label-input" css={orbitCss}><LabelInput {...props}/></OrbitFrame>}
