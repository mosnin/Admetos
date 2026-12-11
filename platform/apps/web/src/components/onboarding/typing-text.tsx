// Types a line out a character at a time, so setup's greeting reads as written in front of you. Ported from
// Chippi's typing-text.tsx (the owner's own code). The whole line is in the DOM for screen readers; reduced
// motion shows it at once. The caret is a steady bar that leaves when typing ends (no blinking: no pulses).
import { useEffect, useRef, useState } from "react";

const reduced = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function TypingText({ text, charsPerSecond = 24, startDelayMs = 250, className }: { text: string; charsPerSecond?: number; startDelayMs?: number; className?: string }) {
  const [count, setCount] = useState(() => (reduced() ? text.length : 0));
  const countRef = useRef(count);
  useEffect(() => {
    if (reduced()) {
      setCount(text.length);
      return;
    }
    countRef.current = 0;
    setCount(0);
    let tick: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      tick = setInterval(
        () => {
          const next = Math.min(countRef.current + 1, text.length);
          countRef.current = next;
          setCount(next);
          if (next >= text.length && tick) clearInterval(tick);
        },
        Math.max(8, Math.round(1000 / charsPerSecond)),
      );
    }, startDelayMs);
    return () => {
      clearTimeout(start);
      if (tick) clearInterval(tick);
    };
  }, [text, charsPerSecond, startDelayMs]);
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      <span aria-hidden>{text.slice(0, count)}</span>
      {count < text.length ? <span aria-hidden className="ob-caret" /> : null}
    </span>
  );
}
