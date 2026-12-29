import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { fileAnchor, parseFileAnchor, type FilePosition, type FileRegion, type ParsedFileAnchor } from "@admetos/collab/files";
import type { DriveFileDetail } from "../../client/types";
import type { CollabThread } from "../../client/collab";
import { ThreadTask, useThreadTasks } from "./work-items";
import { useCollab, useThreads } from "../../lib/collab";
import { useResource } from "../../lib/data";
import { useFileMatchLocation,useFileReview, type ReviewTools } from "../../lib/file-review";
import { columnLabel } from "./table";
import { format } from "./formats";
import { Button } from "../../components/ui";

export function duration(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const h = Math.floor(seconds / 3600),
    m = Math.floor(seconds / 60) % 60,
    s = Math.floor(seconds) % 60;
  return [h || null, h ? String(m).padStart(2, "0") : String(m), String(s).padStart(2, "0")].filter((v) => v !== null).join(":");
}

export function useReview(
  file: DriveFileDetail,
  version: string | undefined,
  setVersion: (id: string | undefined) => void,
  details: boolean,
  toggle: () => void,
  report: (s: string) => void,
): ReviewTools | null {
  const port = useCollab(),
    [query] = useSearchParams();
  const enabled = !!port && !file.external && !!version;
  const id = file.item.id;
  const source = useThreads(enabled ? { kind: "file", id, title: file.item.name } : null);
  const auth = useResource(enabled ? "files:review:" + id : "files:review:none", async (c) =>
    enabled ? (await c.files({ op: "access", id })).role : "none",
  );
  const canComment = !!auth.data && !auth.error && ["editor", "commenter"].includes(auth.data) && !file.item.trashedAt;
  const work = useThreadTasks(id, enabled && !!source.threads?.length && !source.failed && !file.item.trashedAt);
  const [selected, select] = useState<{ anchor: string; point: ParsedFileAnchor; thread?: string }>();
  const focused = useRef<string | undefined>(undefined);
  const threadId = query.get("thread");
  const target = selected?.point.versionId === version ? selected?.point : undefined;
  const points = (source.failed ? [] : (source.threads ?? [])).flatMap((thread) => {
    const at = thread.anchor && parseFileAnchor(thread.anchor);
    return at && at.versionId === version && !thread.resolved ? [{ at, thread }] : [];
  });
  const label = (anchor: string) => {
    const p = parseFileAnchor(anchor);
    if (!p) return "File";
    const v = file.versions.find((v) => v.id === p.versionId);
    const parts = [v ? "Version " + v.version + (v.current ? "" : " · older") : "Version unavailable"];
    if (p.page) parts.push((format(file.item).kind === "slides" ? "Slide " : "Page ") + p.page);
    if (p.timeMs !== undefined) parts.push(duration(p.timeMs / 1000));
    if (p.paragraph) parts.push("Paragraph " + p.paragraph);
    if (p.cell) parts.push("Sheet " + (p.cell.tab + 1) + " · " + columnLabel(p.cell.column) + (p.cell.row + 1));
    if (p.region) parts.push("Marked area");
    return parts.join(" · ");
  };
  const jump = (thread: CollabThread) => {
    const anchor = thread.anchor || (version ? fileAnchor(version) : null);
    const point = anchor && parseFileAnchor(anchor);
    if (!anchor || !point || !file.versions.some((v) => v.id === point.versionId)) {
      report("The original version of this comment is no longer available.");
      return;
    }
    if (point.versionId !== version) setVersion(point.versionId);
    select({ anchor, point, thread: thread.id });
    if (!details || window.matchMedia("(max-width: 760px)").matches) toggle();
  };
  const comment = (p: FilePosition) => {
    if (!version || !canComment) return;
    const anchor = fileAnchor(version, p);
    select({ anchor, point: { versionId: version, ...p } });
    if (!details) toggle();
  };
  useEffect(() => {
    if (!threadId || !source.threads || focused.current === threadId) return;
    focused.current = threadId;
    const thread = source.threads.find((t) => t.id === threadId);
    if (thread) jump(thread);
    else report("This comment is unavailable.");
  }, [threadId, source.threads]);
  useEffect(() => {
    if (!selected || !details) return;
    const panel = document.querySelector(".files-side");
    const node = selected.thread
      ? Array.from(panel?.querySelectorAll<HTMLElement>("[data-file-thread]") ?? []).find((n) => n.dataset.fileThread === selected.thread)
      : panel?.querySelector<HTMLElement>(".disc > .disc-compose textarea");
    if (!node) return;
    node.scrollIntoView({ block: "nearest" });
    if (!selected.thread) node.focus({ preventScroll: true });
  }, [details, selected, source.threads]);
  if (!enabled) return null;
  return {
    source,
    canComment,
    assignment: work
      ? (thread) => {
          const task = work.items.find((w) => w.thread === thread.id);
          if (!thread.comments.some((c) => !c.deleted) || (!task && (!canComment || auth.data !== "editor"))) return null;
          return (
            <ThreadTask
              label={work.label}
              file={id}
              thread={thread.id}
              task={task}
              resolved={thread.resolved}
              edit={canComment && auth.data === "editor"}
            />
          );
        }
      : undefined,
    points,
    label,
    target,
    anchor: target && !selected?.thread ? selected?.anchor : undefined,
    active: target ? selected?.thread : undefined,
    comment,
    jump,
    clear: () => select(undefined),
  };
}

export function RegionAction({ active, set }: { active: boolean; set: (v: boolean) => void }) {
  const review = useFileReview();
  if (!review?.canComment) return null;
  return (
    <Button size="sm" variant={active ? "primary" : "ghost"} aria-pressed={active} onClick={() => set(!active)}>
      {active ? "Cancel marking" : "Mark area"}
    </Button>
  );
}
type Point = { x: number; y: number };
const coordinate = (ev: React.PointerEvent) => {
  const rect = ev.currentTarget.getBoundingClientRect();
  const clamp = (x: number) => Math.min(10000, Math.max(0, Math.round(x * 10000)));
  return { x: clamp((ev.clientX - rect.left) / rect.width), y: clamp((ev.clientY - rect.top) / rect.height) };
};
const region = (from: Point, to: Point, rotation: number): FileRegion => ({
  x: Math.min(9999, from.x, to.x),
  y: Math.min(9999, from.y, to.y),
  width: Math.max(1, Math.abs(from.x - to.x)),
  height: Math.max(1, Math.abs(from.y - to.y)),
  rotation: rotation as FileRegion["rotation"],
});
const box = ({ x, y, width, height }: FileRegion) => ({
  left: x / 100 + "%",
  top: y / 100 + "%",
  width: width / 100 + "%",
  height: height / 100 + "%",
});
export function RegionOverlay({
  active,
  finish,
  page,
  surface,
  rotation = 0,
}: {
  active: boolean;
  finish: () => void;
  page?: number;
  surface?: FilePosition["surface"];
  rotation?: number;
}) {
  const review = useFileReview(),
    [from, start] = useState<Point>(),
    [drawing, draw] = useState<FileRegion>();
  const selected = review?.target?.region,
    focus = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (selected) focus.current?.scrollIntoView({ block: "center", inline: "center" });
  }, [selected, page, rotation]);
  if (!review) return null;
  const highlighted = selected && review.target?.surface === surface && selected.rotation === rotation && review.target?.page === page;
  return (
    <div
      className="files-marks"
      data-active={active}
      onPointerDown={(e) => {
        if (!active || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start(coordinate(e));
        draw(undefined);
      }}
      onPointerMove={(e) => {
        if (active && from) draw(region(from, coordinate(e), rotation));
      }}
      onPointerCancel={() => {
        start(undefined);
        draw(undefined);
      }}
      onPointerUp={(e) => {
        if (!active || !from) return;
        const area = region(from, coordinate(e), rotation);
        start(undefined);
        draw(undefined);
        if (area.width >= 35 && area.height >= 35) {
          finish();
          review.comment({ page, region: area, surface });
        }
      }}
    >
      {review.points.map(({ thread, at }) =>
        at.region && at.surface === surface && at.region.rotation === rotation && at.page === page && thread.id !== review.active ? (
          <button
            type="button"
            aria-label={"Open comment · " + review.label(thread.anchor!)}
            key={thread.id}
            style={box(at.region)}
            onClick={() => review.jump(thread)}
          />
        ) : null,
      )}
      {highlighted && <span ref={focus} style={box(selected)} />}
      {active && drawing && <span style={box(drawing)} />}
    </div>
  );
}

/** Only the paragraph's one-based position travels with a comment. Neither
 * the text nor the reader's selection goes into the room identifier. */
export function ReviewPaper({ children, mount }: { children?: React.ReactNode; mount?: (element: HTMLElement) => () => void }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (mount && ref.current) return mount(ref.current);
  }, [mount]);
  const review = useFileReview();
  const [selected, choose] = useState(0);
  const match=useFileMatchLocation();
  const id = review?.target?.paragraph??(match?.kind==="paragraph"?match.number:undefined);
  const slide = review?.target?.page??(match?.kind==="slide"?match.number:undefined);
  useEffect(() => {
    if(!ref.current)return;
    let target=id;
    if(slide){
      let page=1;
      const index=Array.from(ref.current.children).findIndex(el=>{
        if(el.tagName==="HR"){page++;return false}
        return page===slide;
      });
      if(index>=0)target=index+1;
    }
    if (target && target<=ref.current.children.length) {
      choose(target);
      ref.current.children.item(target - 1)?.scrollIntoView({ block: "center" });
    }
  }, [id,slide, review?.target]);
  useEffect(() => {
    const block = ref.current?.children.item(selected - 1);
    if (!block) return;
    block.setAttribute("data-review-block", "true");
    return () => block.removeAttribute("data-review-block");
  }, [selected, children]);
  return (
    <>
      {review?.canComment && (
        <div className="files-paragraph">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const n = selected > 1 ? selected - 1 : 1;
              choose(n);
              ref.current?.children.item(n - 1)?.scrollIntoView({ block: "center" });
            }}
            aria-label="Previous paragraph"
            disabled={selected <= 1}
          >
            ‹
          </Button>
          {selected ? (
            <Button size="sm" onClick={() => review.comment({ paragraph: selected })}>
              Comment on paragraph {selected}
            </Button>
          ) : (
            <span>Choose a paragraph to comment</span>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const n = selected + 1;
              const block = ref.current?.children.item(n - 1);
              if (block) {
                choose(n);
                block.scrollIntoView({ block: "center" });
              }
            }}
            aria-label="Next paragraph"
          >
            ›
          </Button>
        </div>
      )}
      <article
        ref={ref}
        className={mount ? "writer-page" : "files-paper"}
        onClick={(e) => {
          if (!review?.canComment || !(e.target instanceof Element)) return;
          const n = Array.from(e.currentTarget.children).findIndex((c) => c.contains(e.target as Node));
          if (n !== -1) choose(n + 1);
        }}
      >
        {children}
      </article>
    </>
  );
}
