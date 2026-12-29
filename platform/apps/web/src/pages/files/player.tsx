import { useLayoutEffect, useEffect, useRef, useState } from "react";
import { sourcePosition } from "./citation";
import { SourceFrame } from "./source-region";
import { useSearchParams } from "react-router";
import type { CaptionTrack } from "@admetos/contracts";
import { Button } from "../../components/ui";
import { useClient } from "../../lib/data";
import type { DriveItem } from "../../client/types";
import { useFileReview } from "../../lib/file-review";
import { cueText } from "./captions";
import { Transcript, type Publish } from "./transcript";
import { useUnsupported } from "./guide";
import { usePosition } from "./position";
import { duration } from "./review";
import "./player.css";
import {PlayCounts} from "./play-counts";
import { useRendition } from "./rendition";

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
    function end() {
      clearTimeout(timer);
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
    video.onseeked = () => {
      if (!live) return;
      const canvas = strip.current?.querySelectorAll("canvas")[n];
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx || !video.videoWidth || !video.videoHeight) return problem();
      const scale = Math.min(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const w = video.videoWidth * scale,
        h = video.videoHeight * scale;
      try {
        ctx.drawImage(video, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
        n++;
        loaded(n);
        frame();
      } catch {
        problem();
      }
    };
    video.onerror = problem;
    wait();
    video.src = src;
    return end;
  }, [src, count, total]);
  return (
    <div className="files-scenes" ref={strip}>
      {Array.from({ length: count }, (_, i) => (
        <button key={i} onClick={() => seek(Math.round((1000 * total * i) / count))} aria-label={"Seek to " + duration((total * i) / count)}>
          <canvas width="224" height="126" aria-hidden="true" data-ready={i < ready} />
          <time>{duration((total * i) / count)}</time>
        </button>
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
  src,
  video,
  personal,
  editable,
  refresh,
}: {
  item: DriveItem;
  refresh?: () => void;
  src: string;
  video: boolean;
  personal: boolean;
  editable: boolean;
}) {
  const client = useClient(),
    review = useFileReview(),
    [params] = useSearchParams();
  const { saved, write } = usePosition(personal ? item : undefined, "time");
  const [el, bind] = useState<HTMLMediaElement | null>(null);
  const [total, length] = useState(0),
    [now, clock] = useState(0);
  const [played,markPlayed]=useState(false);
  const [rate, speed] = useState(1);
  const [failed, fail] = useState(false),
    [scenes, sample] = useState(false);
  const [tracks, set] = useState<CaptionTrack[]>();
  const [trackError, problem] = useState(false),
    [attempt, retry] = useState(0);
  const id = item.id,
    version = item.versionId;
  const cited = sourcePosition(params, personal ? version : undefined);
  const fromSearch = cited?.timeMs;
  const [language, select] = useState(fromSearch !== undefined ? (params.get("language") ?? "") : "");
  const [show, transcript] = useState(fromSearch !== undefined && !cited?.area);
  const [lowData, reduce] = useState(false);
  const proxy = useRendition(video && personal ? item : undefined, "mobile", lowData);
  const backup = useRef<{ time: number; playing: boolean; rate: number } | undefined>(undefined);
  const selected = lowData && proxy.state === "ready" && proxy.source?.url ? proxy.source.url : src;
  const changeQuality = () => {
    if (proxy.state === "failed") {
      proxy.retry();
      return;
    }
    fail(false);
    reduce(!lowData);
  };
  const quality =
    proxy.state === "disabled" || (proxy.state === "checking" && !lowData) ? null : (
      <Button
        size="sm"
        onClick={changeQuality}
        aria-pressed={lowData}
        title="Generate a smaller playback copy of eligible videos up to 4 minutes"
      >
        {!lowData
          ? "Data saver"
          : proxy.state === "failed"
            ? "Retry data saver"
            : proxy.state === "ready"
              ? "480p · Use original"
              : "Preparing 480p · Cancel"}
      </Button>
    );
  const track = tracks?.find((t) => t.language === language);
  const fallback = useCaptions(el, track);
  const last = useRef(0),
    moved = useRef(false),
    requested = useRef(false);
  const position = (media: HTMLMediaElement, force = false) => {
    if (!personal || media.currentTime === 0 || !Number.isFinite(media.currentTime)) return;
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
  const publish: Publish = async (lang, revision, data) => {
    if (!version || !editable || !personal) throw new Error("Check your permission to edit this file.");
    const updated = await client.files({ op: "updateTrack", id, version, language: lang, revision, track: data });
    set((list) => [...(list ?? []).filter((t) => t.language !== lang), ...(updated ? [updated] : [])]);
    select(updated?.language ?? "");
    refresh?.();
  };
  const seek = (value: number) => {
    if (!el || !Number.isFinite(value)) return;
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
    if (!el || !total || requested.current || moved.current) return;
    const t = fromSearch ?? saved;
    if (t === undefined || !Number.isFinite(t) || t < 0 || t >= total * 1000) return;
    requested.current = true;
    seek(t);
  }, [el, total, fromSearch, saved]);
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
  const currentUrl = useRef(src);
  // Snapshot the time immediately before the browser swaps streams. The
  // reader, transcript and original revision remain mounted throughout.
  useLayoutEffect(() => {
    if (!el || selected === currentUrl.current) return;
    backup.current = { time: now / 1000, playing: !el.paused, rate };
    currentUrl.current = selected;
  }, [el, selected]);
  const common = {
    src: selected,
    controls: true,
    preload: "metadata",
    ref: bind,
    "aria-label": item.name,
    onError: () => fail(true),
    onDurationChange: (e: React.SyntheticEvent<HTMLMediaElement>) => length(e.currentTarget.duration || 0),
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const current = e.currentTarget;
      length(current.duration || 0);
      const last = backup.current;
      if (last) {
        backup.current = undefined;
        current.currentTime = last.time;
        current.playbackRate = last.rate;
        if (last.playing) void current.play().catch(() => {});
      }
    },
    onPlaying:()=>markPlayed(true),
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
      clock(Math.round(media.currentTime * 1000));
      if (moved.current) position(media);
    },
    onRateChange: (e: React.SyntheticEvent<HTMLMediaElement>) => speed(e.currentTarget.playbackRate),
  };
  const clockText = duration(now / 1000);
  const active = track?.cues.find((c) => c.start <= now && c.end > now);
  const moments = review?.points.filter((p) => p.at.timeMs !== undefined) ?? [];
  const captioned = !!tracks?.length;
  useUnsupported(item,failed);
  if (failed)
    return (
      <p className="files-message" role="alert">
        This browser can’t play this stream. Download the original to open it on your device.
        {quality}
      </p>
    );
  return (
    <div
      className="files-reader files-player"
      onKeyDown={(e) => {
        if (
          !el ||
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
        <Button size="sm" variant="ghost" title="Back 10 seconds (J)" aria-label="Back 10 seconds" onClick={() => seek(now - 10000)}>
          −10 s
        </Button>
        <time className="tabular">
          {clockText}
          {Number.isFinite(total) && total > 0 ? " / " + duration(total) : ""}
        </time>
        <Button size="sm" variant="ghost" title="Forward 10 seconds (L)" aria-label="Forward 10 seconds" onClick={() => seek(now + 10000)}>
          +10 s
        </Button>
        <select
          aria-label="Playback speed"
          value={rate}
          onChange={(e) => {
            if (el) el.playbackRate = Number(e.target.value);
          }}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
        {quality}
        {proxy.state === "failed" && <span role="status">Data saver is unavailable for this file. Using the original.</span>}
        {video && Number.isFinite(total) && total > 0.01 && (
          <Button size="sm" aria-pressed={scenes} onClick={() => sample(!scenes)}>
            Scenes
          </Button>
        )}
        {captioned && (
          <select aria-label="Captions" value={language} onChange={(e) => select(e.target.value)}>
            <option value="">Captions off</option>
            {tracks?.map((t) => (
              <option key={t.language} value={t.language}>
                {t.label} · {t.language}
              </option>
            ))}
          </select>
        )}
        {personal && trackError && (
          <Button size="sm" onClick={() => retry(attempt + 1)}>
            Retry captions
          </Button>
        )}
        {video&&personal&&version&&<PlayCounts key={version} id={id} version={version} played={played}/>}
        {personal && tracks && (editable || captioned) && (
          <Button size="sm" variant={show ? "primary" : "secondary"} aria-pressed={show} onClick={() => transcript(!show)}>
            {captioned ? "Transcript" : "Captions"}
          </Button>
        )}
        {review?.canComment && (
          <Button
            size="sm"
            onClick={() => {
              el?.pause();
              review.comment({ timeMs: Math.round((el?.currentTime ?? 0) * 1000) });
            }}
          >
            Comment at {clockText}
          </Button>
        )}
      </div>
      {cited?.trackRevision && tracks && tracks.find(t=>t.language===cited.language)?.revision !== cited.trackRevision && (
        <p className="files-warning" role="status">The cited captions were changed or removed. Check the recording at the marked time.</p>
      )}
      <div className="files-playback">
        <div className="files-reader">
          <div className="files-media files-reader-body" data-video={video}>
            {video && cited?.area && fromSearch !== undefined && el instanceof HTMLVideoElement &&
              <SourceFrame area={cited.area} el={el} show={Math.abs(fromSearch-now)<120} />}
            {video ? (
              <video {...common} playsInline />
            ) : (
              <div className="files-audio">
                <h3>{item.name}</h3>
                <audio {...common} />
              </div>
            )}
          </div>
          {(!video || fallback) && track && (
            <div className="files-audio-caption" dir="auto">
              {active?.text}
            </div>
          )}
          {!!moments.length && (
            <div className="files-moments" aria-label="Comments by time">
              {moments
                .sort((a, b) => a.at.timeMs! - b.at.timeMs!)
                .map(({ thread, at }) => (
                  <button
                    key={thread.id}
                    aria-pressed={thread.id === review?.active}
                    onClick={() => {
                      el?.pause();
                      review?.jump(thread);
                    }}
                  >
                    <time>{duration(at.timeMs! / 1000)}</time> {thread.comments[0]?.body.slice(0, 80)}
                  </button>
                ))}
            </div>
          )}
          {scenes && Number.isFinite(total) && total > 0.01 && <Scenes src={selected} total={total} seek={seek} />}
        </div>
        {personal && show && tracks && (
          <Transcript
            recording={editable&&version?{id,version}:undefined}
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
