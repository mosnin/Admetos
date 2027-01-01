import { ChevronLeft as JigChevronLeft, ChevronRight as JigChevronRight, FileText as JigFileText, FullscreenEnter as JigFullscreenEnter, FullscreenExit as JigFullscreenExit, Minus as JigMinus, Pause as JigPause, Play as JigPlay, Plus as JigPlus, Repeat as JigRepeat, RotateCw as JigRotateCw, WorkspaceLayout3Column as JigWorkspaceLayout3Column, X as JigX } from "@orbit/core/icons";
import { IconAction, RowAction } from "../../components/actions";
import { Select } from "../../components/ui";
import { useEffect, useRef, useState, type KeyboardEvent, useEffectEvent } from "react";
import type { DriveItem } from "../../client/types";
import { useClient, useResource } from "../../lib/data";
import { designType } from "./formats";
import { StoredPhoto } from "./stored-photo";
import { FilesWindow } from "./window";
import type { OrbitIcon } from "@orbit/core/icons";
import { usePhotoViewport } from "./photo-viewport";
import { clamp, photoStatus, type Photo, type Reel } from "./photo-model";
import "./photos.css";

function Control({
  name,
  icon: Glyph,
  run,
  disabled,
  active,
  primary,
}: {
  name: string;
  icon: OrbitIcon;
  run: () => void;
  disabled?: boolean;
  active?: boolean;
  primary?: boolean;
}) {
  return (
    <IconAction
      type="button"
      title={name}
      className="files-photo-control"
      data-primary={primary}
      onClick={run}
      disabled={disabled}
      aria-pressed={active}
      aria-label={name}
    >
      <Glyph aria-hidden size={primary ? 22 : 19}/>
    </IconAction>
  );
}

function Strip({
  photos,
  index,
  select,
  thumbnails,
}: {
  photos: Photo[];
  index: number;
  select: (n: number) => void;
  thumbnails: boolean;
}) {
  const from = clamp(index - 3, 0, Math.max(0, photos.length - 7));
  return (
    <div className="files-photo-strip" role="group" aria-label="Nearby photos">
      {photos.slice(from, from + 7).map((photo, i) => {
        const n = from + i;
        return (
          <RowAction
            type="button"
            key={photo.id}
            aria-label={"Go to photo " + (n + 1)}
            aria-current={index === n ? "true" : undefined}
            onClick={() => select(n)}
          >
            <span>{n + 1}</span>
            {thumbnails && photo.thumbnail && (
              <picture className="contents"><img decoding="async"
                alt=""
                draggable={false}
                onError={(e) => {
                  e.currentTarget.hidden = true;
                }}
                src={"/api/drive/files/" + encodeURIComponent(photo.id) + "/thumbnail?v=" + encodeURIComponent(photo.version)}
              /></picture>
            )}
          </RowAction>
        );
      })}
    </div>
  );
}

type Props = { reel: Reel; close: () => void; open: (file: DriveItem) => void; tick: number; thumbnails: boolean };
const empty = { width: 0, height: 0 };
const options = [2, 3, 5, 10, 15];
export default function PhotoShow({ reel, close, open, tick, thumbnails }: Props) {
  const client = useClient();
  const [images, setImages] = useState(reel.images);
  const [index, setIndex] = useState(reel.start);
  const [playing, play] = useState(images.length > 1);
  const [interval, delay] = useState(5);
  const [loop, repeat] = useState(false);
  const [expanded, expand] = useState(false);
  const [strip, showStrip] = useState(false);
  const [notice, announce] = useState("");
  const [epoch, renew] = useState(0);
  const [visible, show] = useState(!document.hidden);
  const root = useRef<HTMLDivElement>(null);
  const image = images[index]!;
  const token = [image.id, image.version, epoch, tick].join(":");
  const source = useResource("files:photo:" + token, (c) => c.driveFile(image.id), "fresh");
  const data = source.data;
  const status = source.status === "loading" ? "loading" : data ? photoStatus(image, data) : "unavailable";
  const item = status === "ready" && visible ? data?.item : undefined;
  const [loaded, mark] = useState<{ key: string; width: number; height: number; converted?: boolean }>();
  const failed = loaded?.key === token && !loaded.width;
  const ready = !!item && loaded?.key === token && !failed;
  const unavailable = !["ready", "loading"].includes(status) || failed;
  const last = images.length - 1;
  const multiple = last > 0;
  const pause = () => play(false);
  const changeImage = (to: number, automatic = false) => {
    if (!automatic) pause();
    announce("");
    if (to === index) return;
    mark(undefined);
    setIndex(to);
  };
  const destination = (delta: 1 | -1) => loop ? (index + delta + images.length) % images.length : clamp(index + delta, 0, last);
  const viewport = usePhotoViewport(ready ? loaded! : empty, pause, delta => changeImage(destination(delta)));
  const go = (to:number, automatic = false) => {
    if (to !== index) viewport.reset();
    changeImage(to, automatic);
  };
  const move = (delta: 1 | -1) => go(destination(delta));
  const { view, rect } = viewport;
  const reload = () => {
    viewport.reset();
    mark(undefined);
    renew((n) => n + 1);
  };
  const toggle = () => {
    if (playing) pause();
    else {
      if (index === last) go(0, true);
      viewport.reset();
      announce("");
      play(true);
    }
  };
  const full = async () => {
    const el = root.current;
    if (!el) return;
    try {
      if (document.fullscreenElement === el) await document.exitFullscreen();
      else await el.requestFullscreen();
    } catch {
      announce("Full screen is unavailable in this browser.");
      pause();
    }
  };
  // Reload all access information before showing anything on return. Never
  // include an old name or URL in an unavailable or changed photo state.
  useEffect(() => {
    const back = () => {
      show(!document.hidden);
      renew((n) => n + 1);
      mark(undefined);
      pause();
    };
    const page = (e: PageTransitionEvent) => {
      if (e.persisted) back();
    };
    const focus = () => {
      if (!document.hidden && document.fullscreenElement !== root.current) back();
    };
    const screen = () => expand(document.fullscreenElement === root.current);
    const frame = requestAnimationFrame(() => root.current?.focus({ preventScroll: true }));
    document.addEventListener("visibilitychange", back);
    document.addEventListener("fullscreenchange", screen);
    window.addEventListener("pageshow", page);
    window.addEventListener("focus", focus);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", back);
      document.removeEventListener("fullscreenchange", screen);
      window.removeEventListener("pageshow", page);
      window.removeEventListener("focus", focus);
    };
  }, []);
  const advance = useEffectEvent(go);
  if (playing && unavailable) pause();
  useEffect(() => {
    if (!playing || !ready || !visible || !multiple) return;
    // Count only time for which a decoded image is actually on screen.
    const timer = window.setTimeout(() => {
      if (document.hidden) {
        pause();
        return;
      }
      if (index === last && !loop) {
        pause();
        announce("End of slideshow");
        return;
      }
      advance(index === last ? 0 : index + 1, true);
    }, interval * 1000);
    return () => clearTimeout(timer);
  }, [index, playing, interval, last, loop, ready, visible, unavailable, token, multiple]);
  function key(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented) return;
    const target = event.target as Element;
    if (target.closest("select,input")) return;
    const k = event.key;
    if (k === " " && multiple && !unavailable && !target.closest("button")) toggle();
    else if (k === "Home") go(0);
    else if (k === "End") go(last);
    else if (k === "ArrowLeft" || k === "ArrowRight") {
      const delta = k === "ArrowRight" ? 1 : -1;
      if (ready && view.zoom > 1 && !event.shiftKey) viewport.pan(-delta * 80, 0);
      else move(delta);
    } else if (ready && view.zoom > 1 && (k === "ArrowUp" || k === "ArrowDown")) viewport.pan(0, k === "ArrowUp" ? 80 : -80);
    else if (ready && (k === "+" || k === "=")) viewport.zoom(view.zoom * 1.5);
    else if (ready && k === "-") viewport.zoom(view.zoom / 1.5);
    else if (ready && k === "0") viewport.zoom(1);
    else if (ready && k.toLowerCase() === "r") viewport.rotate();
    else if (k.toLowerCase() === "f" && document.fullscreenEnabled) void full();
    else return;
    event.preventDefault();
  }

  const position = index + 1 + " of " + images.length;
  const label = playing ? "Pause slideshow" : index === last ? "Replay slideshow" : "Play slideshow";
  return (
    <FilesWindow title={multiple ? "Photo slideshow" : "Photo viewer"} onClose={close}>
      <div
        className="files-photos"
        ref={root}
        tabIndex={-1}
        onKeyDown={key}
        data-fullscreen={expanded}
        onCopy={(e) => {
          if (data?.delivery?.denied.includes("copy")) e.preventDefault();
        }}
        onContextMenu={(e) => {
          if (data?.delivery?.denied.includes("copy")) e.preventDefault();
        }}
      >
        <header>
          <Control name="Back to preview" run={close} icon={JigX} />
          <div className="files-photo-heading">
            <h2 dir="auto" title={item?.name}>
              {item?.name ?? (status === "loading" ? "Opening photo…" : "Photo")}
            </h2>
            <span>
              {multiple ? position : ready ? loaded.width + " × " + loaded.height : "Image"}
              {ready && loaded.converted && (data?.mediaType === designType ? " · PSD composite" : data?.mediaType === "image/tiff" ? " · First page" : " · Preview")}
            </span>
          </div>
          <div className="files-photo-toolbar">
            <Control name="Zoom out" icon={JigMinus} run={() => viewport.zoom(view.zoom / 1.5)} disabled={!ready || view.zoom <= 1} />
            <IconAction
              type="button"
              className="files-photo-control files-photo-ratio"
              aria-label={Math.round(view.zoom * 100) + "% · Fit to screen"}
              title="Fit to screen (0)"
              onClick={() => viewport.zoom(1)}
              disabled={!ready}
            >
              {Math.round(view.zoom * 100)}%
            </IconAction>
            <Control name="Zoom in" icon={JigPlus} run={() => viewport.zoom(view.zoom * 1.5)} disabled={!ready || view.zoom >= 8} />
            <Control name="Rotate photo" icon={JigRotateCw} run={viewport.rotate} disabled={!ready} />
            {document.fullscreenEnabled && (
              <Control name={expanded ? "Exit full screen" : "Full screen"} icon={expanded ? JigFullscreenExit : JigFullscreenEnter} run={() => void full()} />
            )}
          </div>
        </header>
        <div className="files-photo-stage" ref={viewport.stage} {...viewport.handlers} data-zoomed={ready && view.zoom > 1}>
          {item && !failed && (
            <StoredPhoto
              alt={item.name}
              key={token}
              item={{ ...item, mediaType: data?.mediaType }}
              source={client.driveContentUrl(item.id, { version: image.version })}
              draggable={false}
              onLoad={(e) =>
                mark({
                  key: token,
                  width: e.currentTarget.naturalWidth,
                  height: e.currentTarget.naturalHeight,
                  converted: !!e.currentTarget.dataset.converted,
                })
              }
              unavailable={() => mark({ key: token, ...empty })}
              style={{
                width: rect.width,
                height: rect.height,
                visibility: ready ? "visible" : "hidden",
                transform: `translate(calc(-50% + ${rect.x}px),calc(-50% + ${rect.y}px)) rotate(${view.turns * 90}deg)`,
              }}
            />
          )}
          {!ready &&
            visible &&
            (unavailable ? (
              <div className="files-photo-warning" role="alert">
                <JigFileText aria-hidden size={31} />
                <p>
                  {status === "changed"
                    ? "This photo changed since you opened " + (multiple ? "the slideshow." : "the viewer.")
                    : status === "unsupported" || failed
                      ? "This browser can’t show this photo."
                      : "This photo is unavailable. Check your access or try again."}
                </p>
                {status === "changed" && data?.item.versionId ? (
                  <RowAction
                    type="button"
                    onClick={() => {
                      setImages(
                        images.map((p, i) =>
                          i === index ? { id: p.id, version: data.item.versionId!, thumbnail: !!data.item.thumbnail } : p,
                        ),
                      );
                      reload();
                    }}
                  >
                    Show current version
                  </RowAction>
                ) : (
                  <RowAction type="button" onClick={reload}>
                    Try again
                  </RowAction>
                )}
              </div>
            ) : (
              <p role="status">Opening photo…</p>
            ))}
        </div>
        <div role="status" className="files-photo-status">
          {notice}
        </div>
        {strip && multiple && visible && (
          <Strip key={epoch + ":" + tick} photos={images} index={index} select={go} thumbnails={thumbnails && !!item && !failed} />
        )}
        <footer>
          {multiple ? (
            <div className="files-photo-options">
              <Control
                name="Photo strip"
                icon={JigWorkspaceLayout3Column}
                active={strip}
                run={() => {
                  pause();
                  showStrip(!strip);
                }}
              />
              <label>
                <Select value={interval} aria-label="Time per photo" onValueChange={(nextValue) => delay(Number(nextValue))}>
                  {options.map((n) => (
                    <option key={n} value={n}>
                      {n} s
                    </option>
                  ))}
                </Select>
              </label>
              <Control name="Loop slideshow" icon={JigRepeat} active={loop} run={() => repeat(!loop)} />
            </div>
          ) : (
            <div />
          )}
          {multiple ? (
            <div className="files-photo-transport">
              <Control name="Previous photo" icon={JigChevronLeft} disabled={!loop && index === 0} run={() => move(-1)} />
              <Control name={label} icon={playing ? JigPause : JigPlay} disabled={unavailable} primary run={toggle} />
              <Control name="Next photo" icon={JigChevronRight} disabled={!loop && index === last} run={() => move(1)} />
            </div>
          ) : (
            <span>Photo viewer</span>
          )}
          <RowAction type="button" className="files-photo-open" disabled={!ready} onClick={() => item && open(item)}>
            Open file <JigChevronRight aria-hidden size={15} />
          </RowAction>
        </footer>
      </div>
    </FilesWindow>
  );
}
