import { RowAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import { sourcePosition } from "./citation";
import { SourceFrame } from "./source-region";
import { useSearchParams } from "react-router";
import type { CaptionTrack } from "@admetos/contracts";
import { Button, Select } from "../../components/ui";
import { useClient } from "../../lib/data";
import type { DriveItem } from "../../client/types";
import { useFileReview } from "../../lib/file-review";
import { cueText } from "./captions";
import { Transcript, type Publish } from "./transcript";
import { useUnsupported } from "./guide";
import { usePosition } from "./position";
import { duration } from "./comment-position";
import { CommentMoments } from "./moments";
import "./player.css";
import { PlayCounts } from "./play-counts";
import { useSelectedStream } from "./quality-picker";
import type { MatchLink } from "./section-toolbar";
import { PositionLink } from "./position-link";

function SkipIcon({ back = false }: { back?: boolean }) {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M11 2L15 5.2 11 8.4M14.5 5.2H11.5a8.3 8.3 0 1 0 8.3 8.3 8.2 8.2 0 0 0-.8-3.6"
        transform={back ? "translate(24 0) scale(-1 1)" : undefined}
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <text x="11.7" y="16.9" textAnchor="middle" fill="currentColor" fontSize="8.7" fontWeight="650">
        10
      </text>
    </svg>
  );
}

/** Sample at most eight frames on demand, through the regular checked range
 * endpoint. No thumbnails are uploaded, shared or persisted. */
function Scenes({ src, total, seek }: { src: string; total: number; seek: (ms: number) => void }) {
  const strip = useRef<HTMLDivElement>(null);
  const [error, fail] = useState(false);
  const [ready, loaded] = useState(0);
  const count = Math.min(8, Math.max(1, Math.ceil(total / 1.5)));
  useEffect(() => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    let n = 0,
      live = true;
    let timer: number;
    let repaint: number | undefined;
    function end() {
      clearTimeout(timer);
      if (repaint !== undefined) cancelAnimationFrame(repaint);
      if (!live) return;
      live = false;
      video.removeAttribute("src");
      video.load();
    }
    const problem = () => {
      if (live) {
        fail(true);
        end();
      }
    };
    const wait = () => {
      clearTimeout(timer);
      timer = window.setTimeout(problem, 10000);
    };
    function frame() {
      if (!live) return;
      if (n >= count) return end();
      wait();
      video.currentTime = Math.min(total - 0.001, ((n + 0.2) * total) / count);
    }
    video.onloadedmetadata = frame;
    const paint = () => {
      if (!live) return;
      // A seek event can precede the first drawable frame, especially
      // when the decoder reconfigures. The existing deadline still applies.
      if (video.seeking || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        repaint = requestAnimationFrame(paint);
        return;
      }
      const canvas = strip.current?.querySelectorAll("canvas")[n];
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return problem();
      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const w = video.videoWidth * scale,
        h = video.videoHeight * scale;
      try {
        // WebKit can draw a transparent canvas from a paused video even
        // after decoding has completed. Use the actual decoded frame
        // when available, then release it before seeking to the next one.
        const draw = (source: CanvasImageSource) => ctx.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
        let snapshot: VideoFrame | undefined;
        try {
          snapshot = new VideoFrame(video);
          draw(snapshot);
        } catch {
          draw(video);
        } finally {
          snapshot?.close();
        }
        n++;
        loaded(n);
        frame();
      } catch {
        problem();
      }
    };
    video.onseeked = () => {
      if (repaint !== undefined) cancelAnimationFrame(repaint);
      paint();
    };
    video.onerror = problem;
    wait();
    video.src = src;
    return end;
  }, [src, count, total]);
  return (
    <div className="files-scenes" ref={strip}>
      {Array.from({ length: count }, (_, i) => (
        <RowAction
          key={i}
          onClick={() => seek(Math.round((1000 * total * i) / count))}
          aria-label={"Seek to " + duration((total * i) / count)}
        >
          <canvas width="224" height="126" aria-hidden="true" data-ready={i < ready} />
          <time>{duration((total * i) / count)}</time>
        </RowAction>
      ))}
      {error && <p role="status">Some frames are unavailable.</p>}
    </div>
  );
}

function useCaptions(media: HTMLMediaElement | null, track: CaptionTrack | undefined) {
  const tracks = useRef(new Map<string, TextTrack>());
  const [fallback, show] = useState(false);
  useEffect(() => {
    if (!media || !track) return;
    const id = track.language;
    const native = tracks.current.get(id) ?? media.addTextTrack("captions", track.label, id);
    tracks.current.set(id, native);
    const remove = () => {
      native.mode = "hidden";
      for (const cue of Array.from(native.cues ?? [])) native.removeCue(cue);
      native.mode = "disabled";
    };
    try {
      native.mode = "hidden";
      for (const c of track.cues) native.addCue(new VTTCue(c.start / 1000, c.end / 1000, cueText(c.text)));
      native.mode = "showing";
      show(false);
    } catch {
      remove();
      show(true);
    }
    return remove;
  }, [media, track]);
  return fallback;
}

export default function Player({
  item,
  link,
  src,
  video,
  personal,
  allowCopy,
  editable,
  refresh,
}: {
  item: DriveItem;
  link?: MatchLink | undefined;
  refresh?: () => void;
  src: string;
  video: boolean;
  personal: boolean;
  allowCopy: boolean;
  editable: boolean;
}) {
  const client = useClient(),
    review = useFileReview(),
    [params] = useSearchParams();
  const { saved, write } = usePosition(personal ? item : undefined, "time");
  const [el, bind] = useState<HTMLMediaElement | null>(null);
  const [total, length] = useState(0),
    [now, clock] = useState(0);
  const [played, markPlayed] = useState(false);
  const [scenes, sample] = useState(false);
  const [tracks, set] = useState<CaptionTrack[]>();
  const [trackError, problem] = useState(false),
    [attempt, retry] = useState(0);
  const id = item.id,
    version = item.versionId;
  const cited = sourcePosition(params, personal ? version : undefined);
  const fromSearch = cited?.timeMs;
  const [language, select] = useState(fromSearch !== undefined ? (params.get("language") ?? "") : "");
  const [show, transcript] = useState(fromSearch !== undefined && !!cited?.language);
  const {
    selected,
    stream,
    quality,
    status,
    retry: retryPlayback,
    renewing,
    playCompatible,
    waiting,
  } = useSelectedStream(el, src, video && personal ? item : undefined, total);
  const retryable = stream.problem === "error" || stream.problem === "format" || stream.problem === "slow";
  const track = tracks?.find((t) => t.language === language);
  const fallback = useCaptions(el, track);
  const last = useRef(0),
    moved = useRef(false),
    requested = useRef(false);
  const position = (media: HTMLMediaElement, force = false) => {
    if (!personal || !stream.keep(media) || media.currentTime === 0 || !Number.isFinite(media.currentTime)) return;
    const value = Math.round(media.currentTime * 1000);
    if (media.ended) {
      write(null);
      last.current = 0;
      return;
    }
    if (Math.abs(last.current - value) > (force ? 100 : 15000)) {
      last.current = value;
      write(value);
    }
  };
  useEffect(() => {
    if (!personal || !version) return;
    let alive = true;
    problem(false);
    void client.files({ op: "captions", id, version }).then(
      (t) => {
        if (alive) set(t);
      },
      () => {
        if (alive) problem(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [id, personal, version, attempt, client]);
  const publish: Publish = async (lang, revision, data, stamp) => {
    if (!version || !editable || !personal) throw new Error("Check your permission to edit this file.");
    const updated = await client.files({
      op: "updateTrack",
      id,
      version,
      language: lang,
      revision,
      track: data,
      ...(stamp ? { stamp } : {}),
    });
    set((list) => [...(list ?? []).filter((t) => t.language !== lang), ...(updated ? [updated] : [])]);
    select(updated?.language ?? "");
    refresh?.();
  };
  const seek = (value: number) => {
    if (!el || !stream.ready || !Number.isFinite(value)) return;
    moved.current = true;
    el.currentTime = Math.max(0, Math.min(value / 1000, Number.isFinite(el.duration) ? el.duration : Infinity));
    clock(Math.round(el.currentTime * 1000));
    if (el.paused) position(el, true);
  };
  useEffect(() => {
    if (!el || !total || review?.target?.timeMs === undefined) return;
    el.pause();
    seek(review.target.timeMs);
  }, [el, review?.target, total]);
  useEffect(() => {
    if (!el || !stream.ready || !total || requested.current || moved.current) return;
    const t = fromSearch ?? saved;
    if (t === undefined || !Number.isFinite(t) || t < 0 || t >= total * 1000) return;
    requested.current = true;
    seek(t);
  }, [el, total, fromSearch, saved, stream.ready]);
  useEffect(() => {
    if (!el) return;
    const persist = () => {
      if (moved.current) position(el, true);
    };
    document.addEventListener("visibilitychange", persist);
    return () => {
      document.removeEventListener("visibilitychange", persist);
      persist();
    };
  }, [el, write]);
  const common = {
    controls: true,
    preload: "metadata",
    ref: bind,
    "aria-label": item.name,
    onDurationChange: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const value = e.currentTarget.duration;
      if (value > 0) length(value);
    },
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => length(e.currentTarget.duration || 0),
    onPlaying: () => markPlayed(true),
    onPlay: () => {
      moved.current = true;
    },
    onPause: (e: React.SyntheticEvent<HTMLMediaElement>) => position(e.currentTarget, true),
    onEnded: () => {
      write(null);
      last.current = 0;
    },
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const media = e.currentTarget;
      if (!stream.keep(media)) return;
      clock(Math.round(media.currentTime * 1000));
      if (moved.current) position(media);
    },
  };
  const clockText = duration(now / 1000);
  const active = track?.cues.find((c) => c.start <= now && c.end > now);
  const captioned = !!tracks?.length;
  const videoProblem = video && stream.problem === "format" && !stream.offline;
  useUnsupported(item, stream.problem === "format" && !stream.offline);
  const notice = stream.offline
    ? retryable
      ? "You’re offline. Reconnect to retry."
      : "You’re offline. Playback can continue while buffered."
    : stream.problem === "slow"
      ? "Waiting for more data. You can retry from this position."
      : stream.problem === "paused"
        ? "Your place is saved. Press play to continue."
        : stream.problem === "format"
          ? "This stream couldn’t open. Check your access or use a compatible player."
          : stream.problem === "error"
            ? "Playback was interrupted. Check your connection and retry."
            : "";
  return (
    <div
      className="files-reader files-player"
      onKeyDown={(e) => {
        if (
          !el ||
          !stream.ready ||
          e.metaKey ||
          e.altKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.defaultPrevented ||
          !e.currentTarget.contains(e.target as Node) ||
          (e.target as Element).closest("input,textarea,select,.files-transcript,.files-plays")
        )
          return;
        const key = e.key.toLowerCase();
        if (["arrowright", "arrowleft", "l", "j", "k"].includes(key)) {
          e.preventDefault();
          e.stopPropagation();
          if (key === "k") {
            if (el.paused) void el.play().catch(() => {});
            else el.pause();
          } else seek(el.currentTime * 1000 + (key === "l" || key === "arrowright" ? 10000 : -10000));
        }
      }}
    >
      <div className="files-reader-tools">
        <Button
          size="sm"
          variant="ghost"
          title="Back 10 seconds (J)"
          disabled={!stream.ready}
          aria-label="Back 10 seconds"
          aria-keyshortcuts="J"
          onClick={() => seek(now - 10000)}
        >
          <SkipIcon back />
        </Button>
        <time className="tabular">
          {clockText}
          {Number.isFinite(total) && total > 0 ? " / " + duration(total) : ""}
        </time>
        <Button
          size="sm"
          variant="ghost"
          title="Forward 10 seconds (L)"
          disabled={!stream.ready}
          aria-label="Forward 10 seconds"
          aria-keyshortcuts="L"
          onClick={() => seek(now + 10000)}
        >
          <SkipIcon />
        </Button>
        <Select
          aria-label="Playback speed"
          value={stream.rate}
          onValueChange={(nextValue) => {
            stream.setRate(Number(nextValue));
          }}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </Select>
        {quality}
        {video && Number.isFinite(total) && total > 0.01 && (
          <Button size="sm" aria-pressed={scenes} onClick={() => sample(!scenes)}>
            Scenes
          </Button>
        )}
        {captioned && (
          <Select aria-label="Captions" value={language} onValueChange={(nextValue) => select(nextValue)}>
            <option value="">Captions off</option>
            {tracks?.map((t) => (
              <option key={t.language} value={t.language}>
                {t.label} · {t.language}
              </option>
            ))}
          </Select>
        )}
        {personal && trackError && (
          <Button size="sm" onClick={() => retry(attempt + 1)}>
            Retry captions
          </Button>
        )}
        {video && personal && version && <PlayCounts key={version} id={id} version={version} played={played} />}
        {personal && tracks && (editable || captioned) && (
          <Button size="sm" variant={show ? "primary" : "secondary"} aria-pressed={show} onClick={() => transcript(!show)}>
            {captioned ? "Transcript" : "Captions"}
          </Button>
        )}
        {link && stream.ready && el && total > 0 && Number.isFinite(total) && total < 10000000 && (
          <PositionLink
            link={link}
            kind="time"
            target={() => {
              // At the end, choose the last playable millisecond. A cue at
              // exactly the duration would otherwise fall back to resume.
              const timeMs = Math.max(0, Math.min(Math.round(el.currentTime * 1000), Math.floor(total * 1000) - 1));
              return { at: { timeMs }, label: duration(timeMs / 1000) };
            }}
          />
        )}
        {review?.canComment && stream.ready && now <= 604800000 && (
          <Button
            size="sm"
            onClick={() => {
              el?.pause();
              const timeMs = Math.round((el?.currentTime ?? 0) * 1000);
              if (Number.isSafeInteger(timeMs) && timeMs >= 0 && timeMs <= 604800000) review.comment({ timeMs });
            }}
          >
            Comment at {clockText}
          </Button>
        )}
      </div>
      {!videoProblem && status}
      {notice && !renewing && !videoProblem && (
        <div className="files-stream">
          <p role="status">{notice}</p>
          {retryable && (
            <Button size="sm" disabled={stream.offline} onClick={retryPlayback}>
              Retry stream
            </Button>
          )}
        </div>
      )}
      {cited?.trackRevision &&
        tracks &&
        !tracks.some(
          (t) => t.language === cited.language && t.revision === cited.trackRevision && (!cited.trackStamp || cited.trackStamp === t.stamp),
        ) && (
          <p className="files-warning" role="status">
            The cited captions were changed or removed. Check the recording at the marked time.
          </p>
        )}
      <div className="files-playback">
        <div className="files-reader">
          <div className="files-media files-reader-body" data-video={video}>
            {video && !videoProblem && cited?.area && fromSearch !== undefined && el instanceof HTMLVideoElement && (
              <SourceFrame area={cited.area} el={el} show={Math.abs(fromSearch - now) < 120} />
            )}
            {video ? (
              <video {...common} playsInline hidden={videoProblem} />
            ) : (
              <div className="files-audio">
                <h3>{item.name}</h3>
                <audio {...common} />
              </div>
            )}
            {videoProblem && (
              <div className="files-video-recovery">
                <div>
                  <h3>{waiting ? "MP4 preview" : playCompatible ? "Try a compatible preview" : "Video unavailable"}</h3>
                  {waiting ? (
                    status
                  ) : (
                    <>
                      <p role="status">
                        {playCompatible
                          ? "This browser couldn’t play the original. For videos up to four minutes, Files can make a private MP4 preview at 480p or lower."
                          : notice}
                      </p>
                      <div className="files-video-actions">
                        {playCompatible && (
                          <Button variant="primary" onClick={playCompatible}>
                            <span className="files-play" aria-hidden="true" />
                            Play as MP4
                          </Button>
                        )}
                        <Button onClick={retryPlayback}>{playCompatible ? "Retry original" : "Retry stream"}</Button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
          {(!video || fallback) && track && (
            <div className="files-audio-caption" dir="auto">
              {active?.text}
            </div>
          )}
          {review && <CommentMoments review={review} media={el} seconds={total} clockMs={now} />}
          {scenes && Number.isFinite(total) && total > 0.01 && <Scenes key={selected} src={selected} total={total} seek={seek} />}
        </div>
        {personal && show && tracks && (
          <Transcript
            exportSource={allowCopy && version ? { id, version } : undefined}
            recording={editable && version ? { id, version } : undefined}
            tracks={tracks}
            choice={track}
            select={select}
            publish={editable ? publish : undefined}
            ms={now}
            seek={seek}
            close={() => transcript(false)}
          />
        )}
      </div>
    </div>
  );
}
