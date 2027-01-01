import { useEffect, useRef, useState, useEffectEvent } from "react";
import { Button, Select } from "../../components/ui";
import type { DriveItem } from "../../client/types";
import { displayBytes } from "./formats";
import { useRendition } from "./rendition";
import { useStream } from "./stream";
import { nextQuality, qualityName, savesData, type NetworkHint, type Quality, type StreamKind } from "./video-quality";

type ProxySource = { format: Exclude<StreamKind, "original">; url: string; size: number };
type Plan = { choice: Quality; target: StreamKind; playOnLoad?: boolean };

function connection() {
  return (navigator as Navigator & { connection?: NetworkHint & EventTarget }).connection;
}

/** One mounted player represents one authorized revision. Keep the old
 * stream while a new copy is being prepared. Changing the selection
 * cancels the switch, including late completions for a previous choice. */
export function useSelectedStream(media: HTMLMediaElement | null, src: string, item: DriveItem | undefined, seconds: number) {
  const [plan, request] = useState<Plan>({ choice: "original", target: "original" });
  const [active, setActive] = useState<ProxySource>();
  const [renewing, renew] = useState(false);
  const [offered, offer] = useState(false);
  const menu = useRef<HTMLButtonElement>(null);
  const selected = active?.url ?? src;
  const stream = useStream(media, selected);
  const playing = active?.format ?? "original";
  const { target, choice } = plan;
  const format = target === "compact" ? "compact" : "mobile";
  const rendition = useRendition(item, format, target !== "original");
  const { state, source } = rendition;
  const waiting = playing !== target || renewing;
  const failed = waiting && (state === "disabled" || state === "failed");
  const failureMessage =
    rendition.failure === "access"
      ? "This version is unavailable. Check that you still have access."
      : rendition.failure === "capacity"
        ? "The preview limit has been reached. Try again later."
        : "Couldn’t prepare " + qualityName[target] + ". Check the video format and four-minute limit.";
  const interrupted = choice === "auto" && !renewing && (stream.problem === "error" || stream.problem === "format");
  const bytes = item?.sizeBytes ?? null;
  const larger = waiting && !renewing && choice === "auto" && !!source && !savesData(active?.size ?? bytes, source.size);

  const choose = (next: Quality) => {
    renew(false);
    if (next === "original") setActive(undefined);
    request({ choice: next, target: next === "auto" ? playing : next });
  };
  // Keep focus while rechecking the previously offered rendition.
  if (state === "available" && !offered) offer(true);
  else if (state === "disabled" && offered) offer(false);

  // Only a user can enable automatic changes. Ignore outages, policy
  // denials, decode errors and expired leases. No alternative URL is
  // requested to sidestep them. A new manual choice always wins.
  useEffect(() => {
    if (!item || choice !== "auto" || waiting || stream.offline || (stream.problem && stream.problem !== "slow")) return;
    const net = connection();
    const update = () => {
      const lower = nextQuality(playing, net, stream.problem === "slow", bytes, seconds);
      if (lower !== playing) request((prev) => (prev === plan ? { ...prev, target: lower } : prev));
    };
    // Give a just-loaded stream time to clear the previous waiting event.
    const timer = window.setTimeout(update, stream.problem === "slow" ? 500 : 0);
    net?.addEventListener?.("change", update);
    return () => {
      clearTimeout(timer);
      net?.removeEventListener?.("change", update);
    };
  }, [choice, playing, plan, waiting, stream.problem, stream.offline, bytes, seconds, item]);

  const applySource = useEffectEvent(() => {
    if (!source) return;
    if (renewing && active?.url === source.url) stream.reload();
    if (plan.playOnLoad && !renewing && stream.problem === "format") stream.playOnLoad();
    setActive({ format, url: source.url, size: source.size });
    renew(false);
  });
  useEffect(() => {
    if (!waiting || stream.offline || interrupted || larger || !source || state !== "ready") return;
    const pending = requestAnimationFrame(applySource);
    return () => cancelAnimationFrame(pending);
  }, [waiting, stream.offline, interrupted, larger, source, state, renewing, active, format, plan, stream.problem]);

  const retry = () => {
    if (target !== playing) choose(playing);
    if (!active) return stream.reload();
    // Recheck the exact cached variant and renew its lease if it expired.
    // Do not fetch the original automatically after a failed ranged read.
    renew(true);
    rendition.retry();
  };
  const visible = !!item && (choice !== "original" || state === "available" || offered);
  // Never request a playback copy automatically on failure. The renderer
  // independently checks access to this revision before and after conversion.
  const playCompatible =
    visible && playing === "original" && !waiting && !stream.offline && stream.problem === "format"
      ? () => {
          request({ choice: "mobile", target: "mobile", playOnLoad: true });
          menu.current?.focus({ preventScroll: true });
        }
      : undefined;
  const quality = visible ? (
    <label className="files-quality">
      <span>Quality</span>
      <Select
        ref={menu}
        aria-label="Video quality"
        title="Auto lowers quality to save data during slow playback. Smaller copies require a supported video up to 4 minutes."
        disabled={stream.offline}
        value={choice}
        onValueChange={(nextValue) => choose(nextValue as Quality)}
      >
        <option value="original">Original</option>
        <option value="auto">{choice === "auto" ? "Auto · " + qualityName[playing] : "Auto · Save data"}</option>
        <option value="mobile">Up to 480p</option>
        <option value="compact">Up to 240p</option>
      </Select>
    </label>
  ) : null;
  const status =
    visible && waiting ? (
      <div className="files-stream">
        <p role="status">
          {interrupted
            ? "Automatic changes stopped. Check the current stream before switching."
            : failed
              ? failureMessage
              : larger
                ? "This copy won’t save data. Keeping " + qualityName[playing] + "."
                : stream.offline
                  ? "Waiting to reconnect."
                  : "Preparing " + qualityName[target] + " · Current quality " + qualityName[playing]}
        </p>
        {failed && !interrupted && (
          <Button
            size="sm"
            variant="primary"
            disabled={stream.offline}
            onClick={() => {
              rendition.retry();
              menu.current?.focus({ preventScroll: true });
            }}
          >
            Retry conversion
          </Button>
        )}
        <Button
          size="sm"
          onClick={() => {
            choose(playing);
            menu.current?.focus({ preventScroll: true });
          }}
        >
          {failed || larger || interrupted ? "Dismiss" : "Cancel switch"}
        </Button>
      </div>
    ) : visible && active ? (
      <span role="status" className="sr-only">
        {qualityName[active.format]} playback copy · {displayBytes(active.size)}. The original is unchanged.
      </span>
    ) : null;

  return { stream, selected, quality, status, retry, renewing, playCompatible, waiting };
}
