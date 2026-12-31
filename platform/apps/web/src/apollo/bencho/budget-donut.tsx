'use client'
/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

import { money } from "../../lib/format";
import { BenchoSurface as OrbitFrame } from "../components/BenchoSurface";

// Orbit budget donut. Amounts stay in integer microdollars until display.
// The parent supplies the largest contributors and groups the remaining rows.
export type Charge = { id: string; name: string; amount: number };
const shade = ["#6960f5", "#43b398", "#ec8870", "#efa832", "#829af5", "#bd7be5"];

const PLOT = 320; /* the card's inner width */
const VIEWS = ["3D", "Flat"] as const;
type View = (typeof VIEWS)[number];
const H = 204; /* the drawing's height, the same in both styles */
const CX = PLOT / 2;
const CY = H / 2; /* and where the figure sits in both */
/* each pair is [Flat, 3D] */
const BIG = [92, 130] as const; /* outer radius */
const TILT = [1, 0.6] as const; /* 1 is straight down */
const ROUND = [8, 10] as const; /* a slice's corners */
const GAP = 5; /* air between two slices */
const SWELL = 7; /* Flat: how far a picked slice grows outward */
const LIFT_OUT = 16; /* 3D: how far it moves out along its middle */
const LIFT_UP = 12; /* and how far up at the back; a slice at the front only comes
   forward, or the two would cancel and it would hardly move */
const DROP = 46; /* 3D: px the slices fall from on first view */
const mix = (p: readonly [number, number], t: number) => p[0] + (p[1] - p[0]) * t;

const fmt = (n: number) => n > 0 && n < 5000 ? "<$0.01" : money(n, { cents: true });
const rad = (a: number) => ((a - 90) * Math.PI) / 180;
type Pt = [number, number];

/* a slice from above, clockwise. Each corner is a small circle touching
   both the arc and the cut */
function outline(a0: number, a1: number, ri: number, ro: number, c: number): Pt[] {
  // Do not allow caps to overlap in a thin slice.
  const width = ri * Math.sin(Math.min(Math.PI / 2, (a1 - a0) * Math.PI / 360));
  c = Math.min(c, width * 0.56);
  const off = Math.min(GAP / 2, width * 0.23) + c;
  const out: Pt[] = [];
  const bend = (x: number, y: number, rr: number, from: number, to: number, n: number) => {
    for (let k = 0; k <= n; k++) { const t = from + ((to - from) * k) / n; out.push([x + rr * Math.cos(t), y + rr * Math.sin(t)]); }
  };
  const A = rad(a0), B = rad(a1), Q = Math.PI / 2;
  const go = Math.asin(off / (ro - c)), gi = Math.asin(off / (ri + c));
  const at = (t: number, rr: number): Pt => [rr * Math.cos(t), rr * Math.sin(t)];
  bend(...at(A + go, ro - c), c, A - Q, A + go, 6);
  bend(0, 0, ro, A + go, B - go, Math.ceil((a1 - a0) / 3));
  bend(...at(B - go, ro - c), c, B - go, B + Q, 6);
  bend(...at(B - gi, ri + c), c, B + Q, B - gi + Math.PI, 6);
  bend(0, 0, ri, B - gi, A + gi, Math.ceil((a1 - a0) / 3));
  bend(...at(A + gi, ri + c), c, A + gi - Math.PI, A - Q, 6);
  /* where two bends meet the point is there twice, which would cut a wall in two */
  return out.filter((p, k) => { const q = out[(k + 1) % out.length]!; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4; });
}

/* the stretches of an outline that face you: the ones running right to left */
function facing(pts: Pt[]): Pt[][] {
  const n = pts.length, runs: Pt[][] = [];
  const near = pts.map((p, k) => pts[(k + 1) % n]![0] < p[0] - 1e-6);
  const start = near.findIndex((v, k) => v && !near[(k + n - 1) % n]!);
  for (let k = 0; k < n && start >= 0; k++) {
    const j = (start + k) % n;
    if (!near[j]!) continue;
    if (!near[(j + n - 1) % n]!) runs.push([pts[j]!]);
    runs[runs.length - 1]!.push(pts[(j + 1) % n]!);
  }
  return runs;
}
const line = (pts: Pt[]) => pts.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join(" L ");

/* a spring per value, integrated by hand so one loop moves them all */
type Spring = { x: number; v: number; to: number };
const settle = (s: Spring) => Math.abs(s.x - s.to) < 0.001 && Math.abs(s.v) < 0.001;

function Figure({ v, up }: { v: string; up: boolean }) {
  const reduced = useReducedMotion();
  if (reduced) return <span aria-hidden>{v}</span>;
  return (
    <span className="bdg-roll" aria-hidden="true">
      {v.split("").map((c, i) => (
        <span key={`${v.length - i}`} className="bdg-wheel">
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={c}
              className="bdg-digit"
              initial={{ y: up ? "0.3em" : "-0.3em", opacity: 0, filter: "blur(3px)" }}
              animate={{ y: "0em", opacity: 1, filter: "blur(0px)" }}
              exit={{ opacity: 0, filter: "blur(3px)", transition: { duration: 0.14 } }}
              transition={{ duration: 0.45, ease: [0.34, 1.45, 0.64, 1], delay: i * 0.03 }}
            >
              {c}
            </motion.span>
          </AnimatePresence>
        </span>
      ))}
    </span>
  );
}

function BudgetDonut({ charges }: { charges: Charge[] }) {
  const CATS = charges;
  const depth = 24, hole = 69;
  const TOTAL = charges.reduce((total, charge) => total + charge.amount, 0);
  const pct = (amount: number) => amount / TOTAL < 0.005 ? "<1" : Math.round(amount / TOTAL * 100);
  let edge = 0;
  const SPANS = charges.map(c => {
    const start = edge;
    edge += c.amount / TOTAL * 360;
    return [start, edge] as const;
  });
  const reduced = useReducedMotion();
  const root = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [hot, setHot] = useState<number | null>(null);
  const [, setFrame] = useState(0);
  /* the slice drawn last: the lifted one, and still the one coming down
     until another is lifted, so it never sinks under its neighbours
     on the way back into the ring */
  const top = useRef<number | null>(null);
  const lift = useRef<Spring[]>(CATS.map(() => ({ x: 0, v: 0, to: 0 })));
  const hov = useRef<Spring[]>(CATS.map(() => ({ x: 0, v: 0, to: 0 })));
  const drop = useRef<Spring[]>(CATS.map(() => ({ x: 1, v: 0, to: 1 })));
  const uid = useId();
  const [view, setView] = useState<View>(reduced ? "Flat" : "3D");
  const solid = view === "3D";
  const tip = useRef<Spring>({ x: solid ? 1 : 0, v: 0, to: solid ? 1 : 0 });
  const rise = useRef<Spring[]>(CATS.map(() => ({ x: solid ? 1 : 0, v: 0, to: solid ? 1 : 0 })));
  const raf = useRef(0);
  const seen = useRef(false);
  const prevSel = useRef<number | null>(null);

  const kick = () => {
    if (reduced) {
      for (const s of [tip.current, ...lift.current, ...hov.current, ...drop.current, ...rise.current]) {
        s.x = s.to;
        s.v = 0;
      }
      setFrame(f => f + 1);
      return;
    }
    if (raf.current) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(1 / 30, (now - last) / 1000);
      last = now;
      let moving = false;
      const run = (s: Spring, k: number, c: number) => {
        /* two half steps keep a stiff spring stable at 30fps */
        for (let n = 0; n < 2; n++) {
          const a = -k * (s.x - s.to) - c * s.v;
          s.v += a * (dt / 2);
          s.x += s.v * (dt / 2);
        }
        if (settle(s)) { s.x = s.to; s.v = 0; } else moving = true;
      };
      lift.current.forEach((s) => run(s, 320, 22)); /* zeta 0.61: up a touch past, settles */
      hov.current.forEach((s) => run(s, 500, 40));
      drop.current.forEach((s) => run(s, 260, 20));
      run(tip.current, 40, 12.6); /* critically damped: a ring tipping past flat would look broken */
      rise.current.forEach((s) => run(s, 190, 17));
      setFrame((f) => f + 1);
      raf.current = moving ? requestAnimationFrame(step) : 0;
    };
    raf.current = requestAnimationFrame(step);
  };

  useEffect(() => () => { cancelAnimationFrame(raf.current); raf.current = 0; }, []);

  /* first view: the slices fall into the ring one after another */
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    if (reduced || !("IntersectionObserver" in window)) {
      drop.current.forEach(s => { s.x = s.to = 0; });
      kick();
      return;
    }
    const timers: number[] = [];
    const io = new IntersectionObserver((es) => {
      if (!es.some((e) => e.isIntersecting) || seen.current) return;
      seen.current = true;
      CATS.forEach((_, i) => {
        timers.push(window.setTimeout(() => { drop.current[i]!.to = 0; kick(); }, 120 + i * 90));
      });
    });
    io.observe(el);
    return () => { io.disconnect(); timers.forEach(clearTimeout); };
  }, []);

  /* a change of view: over it goes, and the slices rise once it is on
     its way down; standing up, they sink first */
  const was = useRef(solid);
  useEffect(() => {
    if (was.current === solid) return;
    was.current = solid;
    const to = solid ? 1 : 0;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      [tip.current, ...rise.current].forEach((s) => { s.x = s.to = to; s.v = 0; });
      kick();
      return;
    }
    const timers = CATS.map((_, i) => window.setTimeout(() => { rise.current[i]!.to = to; kick(); }, solid ? 340 + i * 80 : i * 30));
    timers.push(window.setTimeout(() => { tip.current.to = to; kick(); }, solid ? 0 : 120));
    return () => timers.forEach(clearTimeout);
  }, [solid]);

  const pick = (i: number | null) => {
    const next = i === sel ? null : i;
    lift.current.forEach((s, k) => { s.to = k === next ? 1 : 0; });
    if (next !== null) {
      top.current = next;
    }
    prevSel.current = sel;
    setSel(next);
    kick();
  };

  const point = (i: number | null) => {
    if (i === hot) return;
    hov.current.forEach((s, k) => { s.to = k === i ? 1 : 0; });
    setHot(i);
    kick();
  };

  const t = tip.current.x;
  const tilt = mix(TILT, t), big = mix(BIG, t), table = CY + (depth / 2) * t;

  /* one slice as it is this frame: its top, and the walls under it */
  const slice = (i: number) => {
    const [s0, s1] = SPANS[i]!, turn = 360 * t, m = rad((s0 + s1) / 2 + turn);
    const L = lift.current[i]!.x, up = hov.current[i]!.x * (1 - Math.min(1, Math.max(0, L))), d = drop.current[i]!.x;
    const ro = big + (L * SWELL + up * 2 - d * 14) * (1 - t);
    const pts = outline(s0 + turn, s1 + turn, (big * hole) / 100 - d * 14 * (1 - t), ro, mix(ROUND, t));
    const tall = Math.max(0, depth * rise.current[i]!.x);
    const ox = CX + Math.cos(m) * L * LIFT_OUT * t;
    const oy = table + Math.sin(m) * L * LIFT_OUT * t * tilt - (L * LIFT_UP * (1 - Math.max(0, Math.sin(m))) + up * 3 + d * DROP) * t;
    const at = (z: number) => ([x, y]: Pt): Pt => [ox + x, oy + y * tilt - z];
    return {
      top: `M ${line(pts.map(at(tall)))} Z`,
      walls: tall < 0.3 ? [] : facing(pts).map((run) => ({
        d: `M ${line(run.map(at(tall + 0.5)))} L ${line([...run].reverse().map(at(0)))} Z`,
        y: run.reduce((sum, p) => sum + p[1], 0) / run.length,
      })),
    };
  };

  const colour = (i: number) => shade[i % shade.length]!;

  const all = CATS.map((_, i) => slice(i));
  /* nearly home, it goes back to its own place in the order */
  const last = top.current !== null && lift.current[top.current]!.x > 0.08 ? top.current : null;
  const rest = CATS.map((_, i) => i).filter((i) => i !== last);
  const walls = rest.flatMap((i) => all[i]!.walls.map((w, k) => ({ ...w, i, k }))).sort((a, b) => a.y - b.y);
  const props = (i: number) => ({
    style: { ["--c" as string]: colour(i), opacity: Math.min(1, Math.max(0, 1 - drop.current[i]!.x) ** 2) },
    "data-dim": (sel !== null && sel !== i) || undefined,
    onPointerEnter: () => point(i),
    onClick: (e: React.MouseEvent) => { e.stopPropagation(); pick(i); },
  });

  const shown = sel === null ? TOTAL : CATS[sel]!.amount;
  const up = sel === null ? prevSel.current !== null : true;
  return (
    <div className="bdg" ref={root} data-tone="colour">
      <div className="bdg-head">
        <h3 className="bdg-title">Recent charges</h3>
        <div className="bdg-seg" role="group" aria-label="Chart view">
          {VIEWS.map((x) => (
            <button key={x} type="button" aria-pressed={view === x} className="bdg-seg-opt" onClick={() => setView(x)}>
              {view === x && <motion.span layoutId={`${uid}-thumb`} className="bdg-seg-thumb" transition={{ type: "spring", stiffness: 380, damping: 39 }} />}
              <span className="bdg-seg-text">{x}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="bdg-plot" style={{ height: H }} onPointerLeave={() => point(null)} onClick={() => sel !== null && pick(null)}>
        <svg width={PLOT} height={H} viewBox={`0 0 ${PLOT} ${H}`} aria-hidden>
          {walls.map(({ i, k, d }) => <path key={`w${i}${k}`} className="bdg-wall" d={d} {...props(i)} />)}
          {rest.map((i) => <path key={`t${i}`} className="bdg-top" d={all[i]!.top} {...props(i)} />)}
          {last !== null && (
            <g>
              {all[last]!.walls.map((w, k) => <path key={k} className="bdg-wall" d={w.d} {...props(last)} />)}
              <path className="bdg-top" d={all[last]!.top} {...props(last)} />
            </g>
          )}
        </svg>

        <div className="bdg-mid" style={{ top: CY }}>
          <span className="bdg-fig" style={{ fontSize: Math.min(26, 158 / fmt(shown).length) }} aria-live="polite" role="img" aria-label={sel === null ? `Total ${fmt(shown)}` : `${CATS[sel]!.name} ${fmt(shown)}`}><Figure v={fmt(shown)} up={up} /></span>
        </div>
      </div>

      <div className="bdg-keys" role="group" aria-label="Contributors">
        {CATS.map((c, i) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={sel === i}
            className="bdg-key"
            data-dim={(sel !== null && sel !== i) || undefined}
            style={{ ["--c" as string]: colour(i) }}
            onClick={() => pick(i)}
            onPointerEnter={() => point(i)}
            onPointerLeave={() => point(null)}
          >
            <span className="bdg-dot" />
            <span className="bdg-key-name">{c.name}</span>
            <span className="bdg-key-cash">{fmt(c.amount)}</span>
            <span className="bdg-key-pct">{pct(c.amount)}%</span>
          </button>
        ))}
      </div>
    </div>
  );
}



const orbitCss = "@scope ([data-orbit-bencho=\"budget-donut\"]) {\n:scope { font-size: 14px; line-height: normal; text-align: left; }\n*, *::before, *::after { box-sizing: border-box; }\nbutton, input, textarea, select { font: inherit; color: inherit; letter-spacing: inherit; }\nbutton { cursor: pointer; } button:disabled { cursor: default; }\n/* ══ Budget donut ══════════════════════════════════════════\n   A solid ring seen at an angle: tops in the category's colour, walls\n   the same colour walked toward black, so the light reads as from\n   above. A lifted slice keeps its colour; the rest step back to a\n   soft tint of theirs. Header and legend in the Skill's sizes */\n.bdg {\n  --on: var(--fill-on, var(--ink, var(--ink)));\n  --sl: var(--fill-slab, var(--card, #fff));\n  --mute: color-mix(in srgb, var(--on) 50%, var(--sl));\n  box-sizing: border-box;\n  padding: 20px;\n  border-radius: 20px;\n  background: var(--sl);\n  color: var(--on);\n  font-family: var(--font-ui);\n  letter-spacing: 0;}\n\n.bdg[data-stroke=\"on\"], [data-stroke=\"on\"] .bdg { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--on) 10%, var(--sl)); }\n\n.bdg-head { display: flex; align-items: flex-start; justify-content: space-between; height: 24px; }\n\n.bdg-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: var(--bench-weight); letter-spacing: 0.005em; }\n\n.bdg-seg { display: inline-flex; flex: none; height: 32px; padding: 2px; gap: 2px; box-sizing: border-box; border-radius: 9px; background: color-mix(in srgb, var(--on) 4%, var(--sl)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--on) 9%, var(--sl)); }\n\n/* bencho-ok: the skill's numbers, as Ring chart */\n.bdg-seg-opt { position: relative; min-width: 44px; padding: 0 12px; border: 0; border-radius: 7px; background: none; color: var(--mute); font: inherit; font-size: 13px; font-weight: var(--bench-weight); cursor: pointer; transition: color 160ms ease, scale 160ms ease; }\n\n/* bencho-ok */\n.bdg-seg-opt[aria-pressed=\"true\"] { color: var(--on); }\n\n.bdg-seg-opt:active { scale: 0.96; }\n\n.bdg-seg-opt:focus-visible { outline: 2px solid var(--signal, var(--signal)); outline-offset: 2px; }\n\n.bdg-seg-thumb { position: absolute; inset: 0; border-radius: inherit; background: var(--sl); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--on) 9%, var(--sl)), 0 1px 2px rgba(0, 0, 0, 0.035); }\n\n/* bencho-ok: the skill's resting lift */\n.bdg-seg-text { position: relative; }\n\n.bdg-plot { position: relative; margin-top: 24px; cursor: pointer; -webkit-tap-highlight-color: transparent; }\n\n.bdg-plot svg { display: block; overflow: visible; }\n\n/* a wall is a deeper step of the slice's own colour */\n.bdg-top, .bdg-wall { transition: fill 260ms ease; }\n\n.bdg-top { fill: var(--c); }\n\n.bdg-wall { fill: color-mix(in oklab, var(--c) 78%, #000); }\n\n/* with one picked, the rest go to a single grey, none of their own colour */\n.bdg-top[data-dim] { fill: color-mix(in srgb, var(--on) 10%, var(--sl)); }\n\n.bdg-wall[data-dim]! { fill: color-mix(in srgb, var(--on) 20%, var(--sl)); }\n\n[data-fill=\"dark\"] .bdg-top[data-dim] { fill: color-mix(in srgb, var(--on) 22%, var(--sl)); }\n\n[data-fill=\"dark\"] .bdg-wall[data-dim]! { fill: color-mix(in srgb, var(--on) 13%, var(--sl)); }\n\n.bdg-mid { position: absolute; left: 0; right: 0; display: flex; flex-direction: column; align-items: center; translate: 0 -50%; pointer-events: none; }\n\n.bdg-fig { font-size: 30px; line-height: 36px; font-weight: var(--bench-weight); letter-spacing: 0; font-variant-numeric: proportional-nums; }\n\n.bdg-roll { display: inline-flex; }\n\n.bdg-wheel { position: relative; display: inline-block; height: 1.15em; overflow: hidden; }\n\n.bdg-digit { display: block; line-height: 1.15em; }\n\n.bdg-keys { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 2px; margin-top: 20px; }\n\n.bdg-key { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px; border: 0; border-radius: 999px; background: none; color: var(--on); font: inherit; font-size: 12px; cursor: pointer; transition: color 150ms ease, background 150ms ease, scale 160ms ease; }\n\n@media (hover: hover) and (pointer: fine) {\n  .bdg-key:hover { background: color-mix(in srgb, var(--on) 5%, var(--sl)); }\n}\n\n.bdg-key:active { scale: 0.96; }\n\n.bdg-key:focus-visible { outline: 2px solid color-mix(in srgb, var(--on) 72%, var(--sl)); outline-offset: 2px; }\n\n.bdg-key[aria-pressed=\"true\"] { background: color-mix(in srgb, var(--on) 6%, var(--sl)); }\n\n.bdg-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--c); transition: background 260ms ease; }\n\n.bdg-key-pct { color: var(--mute); font-variant-numeric: tabular-nums; }\n\n.bdg-key[data-dim] { color: var(--mute); }\n\n.bdg-key[data-dim] .bdg-dot { background: color-mix(in srgb, var(--on) 20%, var(--sl)); }\n\n@media (prefers-reduced-motion: reduce) {\n  .bdg-plot path, .bdg-dot, .bdg-key { transition-duration: 1ms; }\n}\n\n/* bencho-ok: a white knob in both themes */\n\n/* ══ The December blocks on a dark fill ═════════════════════\n   The same percentages of ink are fainter on near black than on white,\n   so dark takes its own: words at 70 (7:1 or better), edges and wells\n   about double, and whatever is selected is LIGHTER than its track. */\n[data-fill=\"dark\"] :is(.dth, .rgc, .wsr, .bdg, .bdc, .wkp, .krv, .ibm, .lvs) {\n  --mute: color-mix(in srgb, var(--on) 70%, var(--sl));\n  --signal: #9aa8ff; /* bencho-ok: the focus ring, light enough to see here */}\n\n[data-fill=\"dark\"] :is(.rgc-seg, .bdc-seg, .bdg-seg, .dth-tabs) { background: color-mix(in srgb, var(--on) 10%, var(--sl)); }\n\n[data-fill=\"dark\"] :is(.rgc-seg, .bdc-seg, .bdg-seg) { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--on) 16%, var(--sl)); }\n\n[data-fill=\"dark\"] :is(.rgc-seg-thumb, .bdc-seg-thumb, .bdg-seg-thumb, .dth-thumb, .wkp-seg-thumb) { background: color-mix(in srgb, var(--on) 26%, var(--sl)); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--on) 38%, var(--sl)); }\nbutton, [role=button] {font-weight:var(--bench-weight) !important;}\nbutton:focus-visible, [role=button]:focus-visible, [role=slider]:focus-visible {outline:2px solid var(--signal);outline-offset:3px;}\nbutton svg[data-jiggicon] { flex-shrink: 0; }\n@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition-duration: 0.01ms !important; animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; scroll-behavior:auto !important; } }\n\n.bdg { width: 100%; min-width: 0; }\n.bdg-plot { margin: 14px auto 4px; width: 100%; max-width: 320px; }\n.bdg-plot svg { width: 100%; }\n.bdg-keys { display: grid; margin-top: 14px; grid-template-columns: minmax(0,1fr); gap: 1px; }\n.bdg-key { width: 100%; min-height: 40px; height: auto; gap: 9px; padding: 8px; border-radius: 12px; }\n.bdg-key-name { margin-right: auto; min-width: 0; overflow-wrap: anywhere; text-align: left; white-space: normal; line-height: 1.32; }\n.bdg-key-pct { min-width: 36px; text-align: right; color: var(--orbit-secondary); }\n.bdg-key-cash { font-variant-numeric: tabular-nums; }\n.bdg-key[data-dim] { opacity: 1; color: var(--orbit-secondary); }\n.bdg-key[aria-pressed=true] { background: var(--orbit-hover); }\n.bdg-key:focus-visible,.bdg-seg-opt:focus-visible { outline: 2px solid var(--orbit-accent); }\n.bdg-dot { flex-shrink: 0; }\n}";
export default function OrbitBudgetDonut({ charges }: { charges: Charge[] }) {
  if (!charges.length) return null;
  // Rebuild the per-slice springs when a refresh changes the set or order.
  return <OrbitFrame id="budget-donut" css={orbitCss}>
    <BudgetDonut key={JSON.stringify(charges.map(c => c.id))} charges={charges}/>
  </OrbitFrame>;
}
