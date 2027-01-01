import { useLayoutEffect, useRef, useState } from "react";
import { useOnline } from "../../lib/data";

// Keep imperative playback changes on the mounted element, outside React state.
function rateFor(element: HTMLMediaElement, rate: number) {
  element.playbackRate = rate;
}
export function movePlayback(element: HTMLMediaElement, seconds: number) {
  element.currentTime = Math.max(0, Math.min(seconds, Number.isFinite(element.duration) ? element.duration : Infinity));
}

/** One mounted media element and one immutable file revision. A stream change
 * is explicit. Never substitute the original for a failed proxy, guess a new
 * version, or use an unprotected URL when a range request is denied. */
export function useStream(media: HTMLMediaElement | null, src: string) {
  const connected = useOnline();
  const remote = !/^(blob|data):/.test(src);
  const [attempt, repeat] = useState(0);
  const [problem, setProblem] = useState<"error" | "format" | "slow" | "paused">();
  const [rate, speed] = useState(1);
  const [ready, markReady] = useState(false);
  const checkpoint = useRef({ time: 0, playing: false, rate: 1 });
  const loading = useRef(true);
  const last = useRef<{ media: HTMLMediaElement; src: string; attempt: number }>(undefined);
  const keep = (el: HTMLMediaElement) => {
    if (loading.current || el.error || el.readyState < 1 || !Number.isFinite(el.currentTime)) return false;
    checkpoint.current.time = el.currentTime;
    return true;
  };
  const setRate = (value: number) => {
    if (!media) return;
    checkpoint.current.rate = value;
    rateFor(media, value);
    speed(value);
  };
  useLayoutEffect(() => {
    if (!media) return;
    const previous = last.current;
    const changed = !previous || previous.media !== media || previous.src !== src || previous.attempt !== attempt;
    let timer: number | undefined;
    let live = true;
    const place = checkpoint.current;
    const stopWaiting = () => {
      clearTimeout(timer);
      timer = undefined;
      setProblem((p) => (p === "slow" ? undefined : p));
    };
    const wait = () => {
      if (timer !== undefined || media.error || (!loading.current && media.paused && !media.seeking)) return;
      timer = window.setTimeout(
        () => {
          timer = undefined;
          if (media.error || (!loading.current && (media.readyState >= 3 || (media.paused && !media.seeking)))) return;
          setProblem("slow");
        },
        loading.current ? 6500 : 1800,
      );
    };
    const pause = () => {
      if (loading.current || media.error) return;
      place.playing = false;
      keep(media);
      stopWaiting();
    };
    const play = () => {
      place.playing = true;
      if (!media.error) setProblem(undefined);
    };
    const restore = () => {
      stopWaiting();
      markReady(true);
      if (!loading.current) return;
      loading.current = false;
      rateFor(media, place.rate);
      if (place.time > 0) movePlayback(media, place.time);
      if (place.playing && media.paused && !media.ended) {
        void media.play().catch(() => {
          if (!live || !media.paused || media.error || !place.playing) return;
          place.playing = false;
          setProblem("paused");
        });
      }
    };
    const failed = () => {
      if (!media.error) return;
      clearTimeout(timer);
      markReady(false);
      setProblem(media.error.code === 3 || media.error.code === 4 ? "format" : "error");
    };
    const remember = () => {
      keep(media);
    };
    const rememberRate = () => {
      if (loading.current || media.error || !Number.isFinite(media.playbackRate) || media.playbackRate <= 0) return;
      place.rate = media.playbackRate;
      speed(place.rate);
    };
    const events: Partial<Record<keyof HTMLMediaElementEventMap, () => void>> = {
      loadedmetadata: restore,
      playing: stopWaiting,
      canplay: stopWaiting,
      seeked: stopWaiting,
      pause,
      play,
      error: failed,
      waiting: wait,
      stalled: wait,
      seeking: wait,
      timeupdate: remember,
      ratechange: rememberRate,
    };
    for (const [event, fn] of Object.entries(events)) media.addEventListener(event, fn);
    if (changed) {
      if (previous && keep(media)) {
        place.playing = !media.paused && !media.ended;
        rememberRate();
      }
      last.current = { media, src, attempt };
      loading.current = true;
      markReady(false);
      setProblem(undefined);
      // Install listeners and capture the old state *before* assigning src.
      // An explicit retry reloads the very same checked URL.
      if (media.getAttribute("src") !== src) media.setAttribute("src", src);
      else media.load();
    }
    if (loading.current) wait();
    return () => {
      live = false;
      clearTimeout(timer);
      for (const [event, fn] of Object.entries(events)) media.removeEventListener(event, fn);
    };
  }, [media, src, attempt]);
  return {
    ready,
    rate,
    setRate,
    problem,
    keep,
    offline: remote && !connected,
    // A user explicitly chose playback of a compatible copy after the
    // original failed to decode. Wait until the new URL is ready to commit.
    playOnLoad: () => {
      checkpoint.current.playing = true;
    },
    reload: () => repeat((v) => v + 1),
  };
}
