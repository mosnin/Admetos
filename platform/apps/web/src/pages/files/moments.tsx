import { RowAction } from "../../components/actions";
import { useLayoutEffect, useRef, useState } from "react";
import type { ReviewTools } from "../../lib/file-review";
import { duration, plainComment, timelineGroups } from "./comment-position";
import "./moments.css";

type Props = { review: ReviewTools; media: HTMLMediaElement | null; seconds: number; clockMs: number };
export function CommentMoments({ review, media, seconds, clockMs }: Props) {
  const ruler = useRef<HTMLDivElement>(null),
    active = useRef<HTMLButtonElement>(null);
  const [width, track] = useState(0);
  const items = review.points
    .flatMap(({ thread, at }) => {
      if (at.timeMs === undefined) return [];
      const first = thread.comments.find((r) => !r.deleted);
      if (!first) return [];
      return [{ thread, time: at.timeMs, label: duration(at.timeMs / 1000), text: plainComment(first.body).slice(0, 100) }];
    })
    .sort((a, b) => a.time - b.time);
  const available = items.length > 0 && Number.isFinite(seconds) && seconds > 0;
  useLayoutEffect(() => {
    const el = ruler.current;
    if (!el) return;
    const measure = () => track(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [available]);
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [review.active, items.length, width]);
  if (!items.length) return null;
  const groups = timelineGroups(
    items.map((e) => e.time),
    seconds * 1000,
    width,
  );
  function jump(i: number) {
    media?.pause();
    review.jump(items[i]!.thread);
  }
  return (
    <div className="files-timed-comments">
      {available && (
        <div className="files-time-ruler" ref={ruler} role="group" aria-label="Comment timeline">
          <div aria-hidden="true">
            <span style={{ width: Math.min(100, Math.max(0, clockMs / seconds / 10)) + "%" }} />
          </div>
          {groups.map(({ pct, indices }) => {
            const index = indices.findIndex((i) => items[i]!.thread.id === review.active);
            const next = indices[(index + 1) % indices.length]!;
            const moment = items[next]!;
            const label =
              indices.length === 1
                ? "Open comment at " + moment.label
                : "Next of " + indices.length + " nearby comments at " + moment.label;
            return (
              <RowAction
                type="button"
                key={indices[0]}
                style={{ left: pct + "%" }}
                aria-label={label}
                aria-pressed={index >= 0}
                title={label + " · " + moment.text}
                onClick={() => jump(next)}
              >
                <span>{indices.length > 1 ? indices.length : ""}</span>
              </RowAction>
            );
          })}
        </div>
      )}
      <div className="files-moments" role="group" aria-label="Comments by time">
        {items.map(({ thread, label, text }, i) => (
          <RowAction
            type="button"
            key={thread.id}
            ref={thread.id === review.active ? active : null}
            aria-pressed={thread.id === review.active}
            onClick={() => jump(i)}
          >
            <time>{label}</time> <bdi>{text}</bdi>
          </RowAction>
        ))}
      </div>
    </div>
  );
}
