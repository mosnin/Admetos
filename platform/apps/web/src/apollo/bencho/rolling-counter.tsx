'use client'
/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
// Adapted for Admetos. Service totals are read-only. See NOTICE.md.
import { useLayoutEffect, useRef } from "react";
import "./rolling-counter.css";

const springOf = (tune: number) => ({
  /* stiffness: how hard it is pulled toward the target */
  k: 0.08 + (tune / 100) * 0.16,
  /* decay, per frame: how much of the velocity survives */
  d: 0.62 + (tune / 100) * 0.2,
});

const { k, d } = springOf(25);
const group = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const percentFormat = new Intl.NumberFormat("en-US", { style: "percent" });

// A place tracks whole tens, hundreds, etc. A carry from 9 to 10 advances
// the last strip by one. New data interrupts a roll at its current position.
function Column({ target, place }: { target: number; place: number }) {
  const strip = useRef<HTMLSpanElement>(null);
  const column = useRef({ pos: target, vel: 0 });
  useLayoutEffect(() => {
    const el = strip.current!;
    const c = column.current;
    if (c.pos === target && !c.vel) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const start = performance.now() + Math.min(place, 4) * 25;
    let raf = 0, prev = 0;
    function paint() {
      const m = ((c.pos % 10) + 10) % 10;
      el.style.transform = `translateY(${-m * 100}%)`;
    }
    function tick(t: number) {
      if (reduced.matches || t - start >= 480) {
        c.pos = target;
        c.vel = 0;
      } else if (t >= start) {
        const dt = prev ? Math.min((t - prev) / 16.67, 2.5) : 1;
        prev = t;
        const gap = target - c.pos;
        if (Math.abs(gap) > 24) c.pos += Math.round((gap - Math.sign(gap) * 24) / 10) * 10;
        c.vel += (target - c.pos) * k * dt;
        c.vel *= Math.pow(d, dt);
        c.pos += c.vel * dt;
        if (Math.abs(target - c.pos) < 0.004 && Math.abs(c.vel) < 0.004) {
          c.pos = target;
          c.vel = 0;
        }
      }
      paint();
      if (c.pos !== target || c.vel) raf = requestAnimationFrame(tick);
    }
    tick(performance.now());
    return () => cancelAnimationFrame(raf);
  }, [target, place]);
  return <span className="rct-col">
    <span className="rct-strip" ref={strip} style={{ transform: `translateY(${-(target % 10) * 100}%)` }}/>
  </span>;
}

// Keep a single, selectable value for copying, assistive technology and print.
export function RollingCounter({ value, percent = false }: { value: number; percent?: boolean }) {
  const text = (percent ? percentFormat : group).format(value);
  const count = Number(text.replace(/[,%]/g, ""));
  if (!Number.isSafeInteger(count) || count < 0 || count > 9_999_999) return <>{text}</>;
  const places = String(count).length;
  return <span className="rct-num" data-orbit-bencho="rolling-counter">
    <span className="rct-value">{text}</span>
    <span className="rct-wheels" aria-hidden="true">
      {Array.from({ length: places }, (_, i) => {
        const p = places - 1 - i;
        return <span className="rct-pair" key={p}>
          <Column target={Math.floor(count / 10 ** p)} place={p}/>
          {p > 0 && p % 3 === 0 && ","}
        </span>;
      })}
      {percent && "%"}
    </span>
  </span>;
}
