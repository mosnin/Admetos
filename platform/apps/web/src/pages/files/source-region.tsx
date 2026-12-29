import { useEffect, useState } from "react";
import type { SourcePosition } from "./citation";

type Area = NonNullable<SourcePosition["area"]>;
export function SourceRegion({ area }: { area: Area }) {
  return (
    <span
      className="files-cited-region"
      role="img"
      aria-label="Cited region"
      style={{ left: area.x / 100 + "%", top: area.y / 100 + "%", width: area.width / 100 + "%", height: area.height / 100 + "%" }}
    />
  );
}

/** Map the recognition rectangle to the video itself, excluding letterboxing.
 * Do not leave an obsolete mark floating over other frames during playback. */
export function SourceFrame({ area, el, show }: { area: Area; el: HTMLVideoElement; show: boolean }) {
  const [box, set] = useState<{ width: number; height: number }>();
  const [paused, pause] = useState(el.paused);
  useEffect(() => {
    const measure = () => {
      if (!el.videoWidth || !el.videoHeight) return;
      const ratio = Math.min(el.clientWidth / el.videoWidth, el.clientHeight / el.videoHeight);
      set({ width: ratio * el.videoWidth, height: ratio * el.videoHeight });
    };
    const update = () => pause(el.paused);
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    el.addEventListener("loadedmetadata", measure);
    el.addEventListener("resize", measure);
    el.addEventListener("play", update);
    el.addEventListener("pause", update);
    measure();
    update();
    return () => {
      resize.disconnect();
      el.removeEventListener("loadedmetadata", measure);
      el.removeEventListener("resize", measure);
      el.removeEventListener("play", update);
      el.removeEventListener("pause", update);
    };
  }, [el]);
  return paused && show && box ? (
    <div className="files-cited-frame" style={box}>
      <SourceRegion area={area} />
    </div>
  ) : null;
}
