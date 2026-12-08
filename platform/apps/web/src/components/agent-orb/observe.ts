/**
 * One shared IntersectionObserver for every agent orb on the page. Orbs
 * outside the viewport get [data-ao-offscreen], which pauses all of their CSS
 * animations (see agent-orb.css). Fifty orbs cost one observer.
 */

let observer: IntersectionObserver | null = null;

function shared(): IntersectionObserver | null {
  if (typeof IntersectionObserver === "undefined") return null;
  if (!observer) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          if (entry.isIntersecting) el.removeAttribute("data-ao-offscreen");
          else el.setAttribute("data-ao-offscreen", "");
        }
      },
      // A small margin so an orb is already moving when it scrolls in.
      { rootMargin: "64px" },
    );
  }
  return observer;
}

/** Watch one orb. Returns the cleanup. */
export function observeOrb(el: Element): () => void {
  const io = shared();
  if (!io) return () => {};
  io.observe(el);
  return () => io.unobserve(el);
}

/** Watch every `.ao` under `root` (vanilla and Astro pages). Returns the cleanup. */
export function observeOrbs(root: ParentNode = document): () => void {
  const cleanups = Array.from(root.querySelectorAll(".ao")).map(observeOrb);
  return () => cleanups.forEach((stop) => stop());
}
