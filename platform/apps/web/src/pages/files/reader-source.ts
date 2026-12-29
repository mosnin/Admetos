import { useEffect, useRef } from "react";
import { useResource } from "../../lib/data";

/** A previously opened file may since have been withdrawn or restricted.
 * Reauthorize on entry, shell updates, return from another app, or BFCache
 * restore. Keep focus changes (including native file pickers) independent
 * from the reader's position and the user's explicit open history. */
export function useReaderSource(id: string, tick: number) {
  const resource = useResource("drive:file:" + id, (c) => c.driveFile(id), "fresh");
  const { reload } = resource;
  const previous = useRef(tick);
  useEffect(() => {
    if (tick !== previous.current) {
      previous.current = tick;
      reload();
    }
  }, [tick, reload]);
  useEffect(() => {
    let pending: number | undefined;
    const check = () => {
      if (document.hidden || pending !== undefined) return;
      pending = window.requestAnimationFrame(() => {
        pending = undefined;
        if (!document.hidden) reload();
      });
    };
    const back = (e: PageTransitionEvent) => {
      if (e.persisted) check();
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("pageshow", back);
    return () => {
      if (pending !== undefined) window.cancelAnimationFrame(pending);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("pageshow", back);
    };
  }, [reload]);
  return resource;
}
