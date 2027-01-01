/*! Free Bencho blocks only. https://bencho.dev/licence

MIT License

Copyright (c) 2026 Lorenzo Cabra

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the “Software”), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE. */
import { SmilePlus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import "./emoji-reactions.css";

const KIND: Record<string, string> = {
  "🚀": "launch", "🔥": "flicker", "🎉": "confetti", "👀": "glance", "✅": "tick",
  "👍": "nod", "😂": "laugh", "😮": "wow", "😢": "droop", "🙏": "bow",
  "❤️": "beat", "🧡": "beat", "💛": "beat", "💚": "beat", "💙": "beat", "💜": "beat",
};

/* the emoji, wearing its own motion when `play` is on. The party
   popper's confetti is six dots flung out at set angles */
function Emo({ e, play }: { e: string; play: boolean }) {
  const k = KIND[e] ?? "nod";
  return (
    <i className="rxn-p" data-k={k} data-play={play || undefined}>
      {e}
      {play && k === "confetti" && (
        <span className="rxn-bits" aria-hidden="true">
          {[0, 60, 120, 180, 240, 300].map((a, i) => (
            <b key={a} style={{ "--a": `${a + 15}deg`, "--c": ["#f5a524", "#e5484d", "#2f6bff", "#12a150", "#a855f7", "#f5a524"][i] } as React.CSSProperties} />
          ))}
        </span>
      )}
    </i>
  );
}
/* a count whose digits roll */
function Count({ n }: { n: number }) {
  const s = String(Math.max(0, n));
  return (
    <span className="rxn-count" aria-label={s}>
      {s.split("").map((d, i) => (
        <span key={s.length - i} className="rxn-col">
          <span className="rxn-strip" style={{ transform: `translateY(${-Number(d) * 1.4}em)` }}>
            {"0123456789".split("").map((x) => <span key={x}>{x}</span>)}
          </span>
        </span>
      ))}
    </span>
  );
}

// Admetos keeps the message in view and uses the server's confirmed chips.
// Moving between records never carries a count or an optimistic grant across.
const reactions = [
  ["👍", "Like"], ["🎉", "Celebrate"], ["👀", "Looking"], ["✅", "Done"],
  ["❤️", "Love"], ["🚀", "Launch"], ["🙏", "Thanks"], ["😂", "Laugh"],
] as const;
type Reaction = { emoji: string; count: number; mine: boolean };
type Props = {
  values: Reaction[];
  disabled: boolean;
  onChange: (emoji: string, on: boolean) => Promise<void>;
};

export default function EmojiReactions({ values, disabled, onChange }: Props) {
  const [open, show] = useState(false);
  const [active, highlight] = useState("");
  const [saving, save] = useState(false);
  const [failed, fail] = useState(false);
  const still = useReducedMotion();
  const button = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const blocked = saving || disabled;
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Node && !root.current?.contains(e.target)) show(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  function close() {
    show(false);
    highlight("");
    button.current?.focus({ preventScroll: true });
  }
  async function pick(emoji: string, mine: boolean) {
    if (blocked) return;
    if (open) close();
    save(true);
    fail(false);
    try { await onChange(emoji, !mine); }
    catch { fail(true); }
    finally { save(false); }
  }
  return <div ref={root} className="rxn" data-orbit-bencho="emoji-reactions" onKeyDown={e => {
    if (open && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }} onBlur={e => {
    if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) show(false);
  }}>
    <div className="rxn-row" role="group" aria-label="Reactions">
      <AnimatePresence initial={false}>
        {values.map(({ emoji, mine, count }) => <motion.button key={emoji} type="button"
          className="rxn-chip" disabled={blocked} aria-pressed={mine} aria-label={emoji + " " + count + (mine ? ", yours" : "")}
          initial={still ? false : { scale: .65, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
          exit={{ opacity: 0, scale: still ? 1 : .7 }} transition={{ duration: still ? 0 : .16 }}
          onClick={() => void pick(emoji, mine)}>
          <span aria-hidden className="rxn-chip-e"><Emo e={emoji} play={mine && !still}/></span><Count n={count}/>
        </motion.button>)}
      </AnimatePresence>
      <button type="button" ref={button} className="rxn-add" aria-label="Add a reaction"
        aria-expanded={open} aria-controls={open ? id : undefined} aria-disabled={blocked}
        onClick={() => { if (!blocked) show(!open); }}>
        <SmilePlus size={17} strokeWidth={1.8}/>
      </button>
    </div>
    {open && <motion.div id={id} className="rxn-pill" role="group" aria-label="Choose a reaction"
      initial={still ? false : { opacity: 0, scale: .94 }} animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: .12 }} onPointerLeave={() => highlight("")}>
      {reactions.map(([emoji, label], i) => {
        const mine = !!values.find(v => v.emoji === emoji)?.mine;
        return <motion.button key={emoji} type="button" className="rxn-emo" disabled={blocked}
          title={label} aria-label={"React " + emoji} aria-pressed={mine}
          initial={still ? false : { opacity: 0, y: 4, scale: .68 }}
          animate={{ opacity: 1, y: 0, scale: !still && active === emoji ? 1.18 : 1 }}
          transition={{ duration: still ? 0 : .12, opacity: { delay: still ? 0 : i * .013 } }}
          onPointerEnter={() => highlight(emoji)} onFocus={() => highlight(emoji)} onBlur={() => highlight("")}
          onClick={() => void pick(emoji, mine)}>
          <Emo e={emoji} play={!still && active === emoji}/>
        </motion.button>;
      })}
    </motion.div>}
    {failed && <p role="alert">Couldn’t update your reaction. Check the discussion and try again.</p>}
  </div>;
}
