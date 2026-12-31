'use client'
/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
import { useEffect, useRef, useState } from "react";
// Admetos changes · controlled selection, navigation, responsive sizing and product media.
import { BenchoSurface as OrbitFrame } from "../components/BenchoSurface";
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const springOf = (tune: number) => ({
  /* stiffness: how hard it is pulled toward the target */
  k: 0.08 + (tune / 100) * 0.16,
  /* decay, per frame: how much of the velocity survives */
  d: 0.62 + (tune / 100) * 0.2,
});

/* Units matter. The snap threshold is absolute, so a caller
   works in pixels or in 0..100 — a spring driven over 0..1
   would be "settled" before it had visibly moved. */
function useSpring(target: number, tune = 50, instant = false) {
  const [at, setAt] = useState(target);
  const cur = useRef(target);
  const vel = useRef(0);
  const raf = useRef(0);

  useEffect(() => {
    if (instant) {
      cur.current = target;
      vel.current = 0;
      setAt(target);
      return;
    }
    const { k, d } = springOf(tune);
    let prev = 0;
    const tick = (t: number) => {
      const dt = prev ? clamp((t - prev) / 16.67, 0, 2.5) : 1;
      prev = t;
      vel.current += (target - cur.current) * k * dt;
      vel.current *= Math.pow(d, dt);
      cur.current += vel.current * dt;
      if (Math.abs(target - cur.current) < 0.02 && Math.abs(vel.current) < 0.02) {
        cur.current = target;
        vel.current = 0;
        setAt(target);
        raf.current = 0;
        return;
      }
      setAt(cur.current);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    };
    /* `tune` sits here beside `target` for the reason
       Brightness spells out: the loop closes over it, so
       without it a knob turned mid-flight would do nothing
       until something else restarted the effect. Restarting
       picks up from the refs, so it continues rather than
       snapping. */
  }, [target, tune, instant]);

  return at;
}

/* Read once, the way the wheel and the pill nav do. A
   preference, not a live input. */
const stillness = () =>
  typeof window !== "undefined" &&
  !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const lift = (open: number) => 0.4 + (clamp(open, 0, 100) / 100) * 2.8;
const fall = (d: number, reach: number) => {
  const s = 0.35 + (clamp(reach, 0, 100) / 100) * 0.9;
  return Math.exp(-((d / s) ** 2));
};
type Photo = { src: string; name: string };
const css = `@scope ([data-orbit-bencho="image-accordion"]) {
  .acc { display: flex; width: 100%; gap: 5px; height: 54px; }
  .acc-cell { position: relative; display: block; padding: 0; flex-basis: 0; overflow: hidden; min-width: 0; border-radius: 11px; }
  .acc-cell img { display: block; width: 100%; height: 100%; object-fit: cover; }
  .acc-cell::after { content: ""; position: absolute; inset: 0; border-radius: inherit; border: 1px solid #ffffff45; }
  .acc-cell[aria-pressed=true]::after { border: 2px solid white; }
  .acc-cell:focus-visible { outline-color: white; }
}`;

export default function ImageAccordion({ photos, active, onChange }: {
  photos: readonly [Photo, Photo, Photo, Photo, Photo];
  active: number;
  onChange: (index: number) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const still = stillness();
  const want = (i: number) => fall(Math.abs(i - (hover ?? active)), 35) * 100;
  const swell = [
    useSpring(want(0), 10, still), useSpring(want(1), 10, still), useSpring(want(2), 10, still),
    useSpring(want(3), 10, still), useSpring(want(4), 10, still),
  ];
  return <OrbitFrame id="image-accordion" css={css}>
    <div className="acc" role="group" aria-label="Featured destinations"
      onPointerLeave={() => setHover(null)} onPointerCancel={() => setHover(null)}>
      {photos.map((photo, i) =>
        <button type="button" className="acc-cell" key={photo.name} aria-label={photo.name}
          aria-pressed={i === active} style={{ flexGrow: 1 + lift(42) * swell[i]! / 100 }}
          onPointerEnter={e => { if (e.pointerType !== "touch") setHover(i); }}
          onFocus={() => setHover(i)} onBlur={() => setHover(null)} onClick={() => onChange(i)}>
          <img src={photo.src} loading="lazy" decoding="async" alt="" draggable={false}/>
        </button>)}
    </div>
  </OrbitFrame>;
}
