/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
// Orbit adaptation. Personal verification notes exist only while this selection is open.
import "./checklist.css";
import { useEffect, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const LAG = 0.12;
const RUN = 0.72;
const springOf = (tune: number) => ({
  k: 0.08 + (tune / 100) * 0.16,
  d: 0.62 + (tune / 100) * 0.2,
});
function useSpring(target: number, tune = 50, instant = false) {
  const [at, setAt] = useState(target);
  const cur = useRef(target);
  const vel = useRef(0);
  const raf = useRef(0);
  useEffect(() => {
    if (instant || (cur.current === target && vel.current === 0)) {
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
  }, [target, tune, instant]);
  return at;
}
export function ChecklistItem({ label, on, toggle }: { label: string; on: boolean; toggle: () => void }) {
  const still = useReducedMotion();
  const t = useSpring(on ? 1 : 0, 50, !!still);
  const held = clamp(t, 0, 1);
  const cut = clamp((held - LAG) / RUN, 0, 1);
  return <button type="button" className="chk-row" role="checkbox" aria-checked={on} onClick={toggle}>
    <span className="chk-box" aria-hidden="true">
      <span className="chk-fill" style={{ transform: `scale(${t.toFixed(4)})` }}/>
      <svg className="chk-tick" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 12.4 L10.3 16.7 L18 7.6" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - held}/>
      </svg>
    </span>
    <span className="chk-say">
      <span style={{ opacity: 1 - .31 * held }}>{label}</span>
      <span className="chk-rule" aria-hidden="true" style={{ transform: `scaleX(${cut.toFixed(4)})` }}/>
    </span>
  </button>;
}

export default function OrbitChecklist({ labels }: { labels: string[] }) {
  const [checked, mark] = useState<number[]>([]);
  function toggle(n: number) {
    mark(previous => previous.includes(n) ? previous.filter(i => i !== n) : [...previous, n]);
  }
  return <section className="connect-checklist" aria-label="My installation checks">
    <div><strong>My checks</strong><small aria-live="polite">{checked.length} of {labels.length} marked</small></div>
    {labels.map((label, i) => <ChecklistItem key={label} label={label} on={checked.includes(i)} toggle={() => toggle(i)}/>)}
    <small>Only in this tab. Confirm live access in Accounts.</small>
  </section>;
}
