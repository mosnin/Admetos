import { floorPath } from "../../../../../packages/site-kit/src/gradient-floor";

export const phase = () => Date.now() % 3000 / 3000 * Math.PI * 2;

export function animateFloor(el:HTMLElement) {
  const color = el.querySelector(".ui-gf-color path");
  const light = el.querySelector(".ui-gf-light path");
  if (!color || !light) return;
  const still = matchMedia("(prefers-reduced-motion: reduce), (forced-colors: active), (prefers-reduced-transparency: reduce)");
  let frame = 0, drawn = 0;
  let visible = typeof IntersectionObserver === "undefined";
  const tick = (now:number) => {
    frame = requestAnimationFrame(tick);
    if (now - drawn < 32) return;
    drawn = now;
    const t = phase();
    color.setAttribute("d",floorPath("color",t));
    light.setAttribute("d",floorPath("light",t));
  };
  const sync = () => {
    cancelAnimationFrame(frame);
    const paused = !visible || document.hidden || still.matches;
    el.toggleAttribute("data-paused",paused);
    if (!paused) frame = requestAnimationFrame(tick);
  };
  const observer = visible ? undefined : new IntersectionObserver(entries => {
    visible = !!entries[0]?.isIntersecting;
    sync();
  });
  observer?.observe(el);
  still.addEventListener("change",sync);
  document.addEventListener("visibilitychange",sync);
  sync();
  return () => {
    observer?.disconnect();
    cancelAnimationFrame(frame);
    still.removeEventListener("change",sync);
    document.removeEventListener("visibilitychange",sync);
  };
}
