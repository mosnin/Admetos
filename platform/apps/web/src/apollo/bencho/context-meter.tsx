/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

// Orbit Context Meter. One dot per exact read, grouped by app in catalog order.
// The limit is the size of a proposed list. Permissions are decided in Accounts.
function Roll({ text, up }: { text: string; up: boolean }) {
  const reduced = useReducedMotion();
  if (reduced) return <span aria-hidden>{text}</span>;
  const chars = text.split("");
  /* places counted from the right, so a new leading digit does not
     shift the keys of the ones already there */
  return (
    <span className="ctx-roll" aria-hidden="true">
      {chars.map((c, i) => {
        const place = chars.length - 1 - i;
        if (!/[0-9]/.test(c)) return <span key={`s${place}`} className="ctx-sym">{c}</span>;
        return (
          <span key={`p${place}`} className="ctx-wheel">
            <AnimatePresence initial={false} mode="popLayout">
              <motion.span
                key={c}
                className="ctx-digit"
                initial={{ y: up ? "0.18em" : "-0.18em", opacity: 0, filter: "blur(2px)" }}
                animate={{ y: "0em", opacity: 1, filter: "blur(0px)" }}
                exit={{ opacity: 0, filter: "blur(2px)", transition: { duration: 0.16 } }}
                transition={{ duration: 0.2, ease: [0.165, 0.84, 0.44, 1], delay: i * 0.025 }}
              >
                {c}
              </motion.span>
            </AnimatePresence>
          </span>
        );
      })}
    </span>
  );
}

type Group = { id: string; name: string; count: number };
const colors = ["#6255e1", "#119884", "#c44e73", "#3679cd", "#aa5cd6", "#b35e19", "#268790", "#99604b"];

export function ContextMeter({ groups, limit, clear }: {
  groups: Group[];
  limit: number;
  clear: () => void;
}) {
  const [focus, highlight] = useState<string | null>(null);
  const [pinned, pin] = useState<string | null>(null);
  const active = groups.filter(g => g.count > 0);
  const used = active.reduce((total, g) => total + g.count, 0);
  const hot = active.find(g => g.id === (focus || pinned));
  const target = hot?.count ?? used;
  const previous = useRef(target);
  useEffect(() => { previous.current = target; }, [target]);
  const owners = groups.flatMap((g, index) => Array<number>(g.count).fill(index));
  const tone = (index: number) => ({ "--ctx-dot": colors[index % colors.length] } as CSSProperties);
  return <div className="ctx-meter" aria-label="Reads by app" role="group">
    <div className="ctx-overview">
      <div role="status">
        <span className="orbit-sr">{used} selected out of a maximum of {limit} reads</span>
        <Roll text={String(target)} up={target >= previous.current}/>
        <span aria-hidden>{hot ? hot.name + " reads" : "selected · " + limit + " max"}</span>
      </div>
      <button className="orbit-link" type="button" onClick={clear}>Clear list</button>
    </div>
    <div className="ctx-grid" aria-hidden onPointerLeave={() => highlight(null)}>
      {Array.from({ length: limit }, (_, i) => {
        const index = owners[i];
        const group = index === undefined ? undefined : groups[index];
        return <i key={i} style={index === undefined ? undefined : tone(index)}
          data-dim={!!hot && !!group && hot.id !== group.id || undefined}
          onPointerEnter={() => highlight(group?.id || null)}/>;
      })}
    </div>
    <div className="ctx-chips" role="group" aria-label="Highlight an app">
      {groups.map((g, index) => g.count ? <button type="button" key={g.id} style={tone(index)}
        onPointerEnter={() => highlight(g.id)} onPointerLeave={() => highlight(null)}
        onFocus={() => highlight(g.id)} onBlur={() => highlight(null)}
        onClick={() => { pin(g.id === pinned ? null : g.id); highlight(null); }}
        data-hot={g === hot || undefined} aria-pressed={pinned === g.id}>
        <i aria-hidden/>{g.name} <b>{g.count}</b>
      </button> : null)}
    </div>
  </div>;
}
