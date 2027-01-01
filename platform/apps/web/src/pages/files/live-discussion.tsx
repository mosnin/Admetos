import { RowAction, IconAction, InlineAction } from "../../components/actions";
import { useEffect, useRef, useState, type RefObject } from "react";
import { fileAnchor, parseFileAnchor, type ParsedFileAnchor } from "@admetos/collab/files";
import type { CollabThread, Subject } from "../../client/collab";
import type { DriveItem } from "../../client/types";
import { Discussion } from "../../components/collab";
import { Button } from "../../components/ui";
import { useCollab, useThreads } from "../../lib/collab";
import { FileReview, type ReviewTools } from "../../lib/file-review";
import { useShell } from "../../lib/shell-context";
import { linkPath } from "./attachments";
import { positionLabel } from "./comment-position";
import type { LiveBuffer } from "./live-buffer";
import "./live-discussion.css";

type Target = { anchor: string; point: ParsedFileAnchor; thread?: string };
const selectionHelp = {
  empty: "Select words in the editor first.",
  length: "Select up to 65,536 characters at a time.",
  changed: "This selection includes unpublished changes. Select unchanged text or publish a version before commenting on new text.",
};

// Keep the live document out of Collab. File discussion already has a
// verified audience, thread routing, notifications and revision retention.
export function useLiveDiscussion(item: DriveItem, buffer: RefObject<LiveBuffer | undefined>, online: boolean, onWrite: () => void) {
  const port = useCollab();
  const { viewer } = useShell();
  const [open, set] = useState(false),
    [loaded, mount] = useState(false);
  const [selected, select] = useState<Target>();
  const [warning, report] = useState("");
  const panel = useRef<HTMLElement>(null);
  const [pending, navigate] = useState<NonNullable<ParsedFileAnchor["source"]> | "close">();
  const version = item.versionId;
  const enabled = !!(port && online && version);
  const subject: Subject | null =
    enabled && loaded && version ? { kind: "file", id: item.id, title: item.name, anchor: fileAnchor(version) } : null;
  const source = useThreads(subject);
  if (!enabled && (selected || warning || open || loaded)) {
    select(undefined);
    report("");
    set(false);
    mount(false);
  }
  function show() {
    mount(true);
    set(true);
  }
  function close() {
    set(false);
    navigate("close");
  }
  function clear() {
    select(undefined);
    report("");
  }
  function label(anchor: string) {
    const at = parseFileAnchor(anchor);
    if (!at) return "File discussion";
    return [at.versionId === version ? "Saved version" : "Earlier version", positionLabel(at, false)].filter(Boolean).join(" · ");
  }
  function jump(thread: CollabThread) {
    const point = thread.anchor && parseFileAnchor(thread.anchor);
    if (!point || !thread.anchor) return;
    select({ point, anchor: thread.anchor, thread: thread.id });
    report("");
    if (point.versionId !== version) {
      report("This thread belongs to a different version.");
      return;
    }
    if (!point.source) {
      if (point.paragraph) report("Open the saved version to read this paragraph in context.");
      return;
    }
    onWrite();
    const range = point.source;
    // On a phone the discussion covers and hides the editor. Restore its
    // visibility before CodeMirror moves the DOM selection or takes focus.
    if (window.matchMedia("(max-width: 760px)").matches) set(false);
    navigate(range);
  }
  useEffect(() => {
    if (!pending) return;
    // Wait until the narrow layout has actually committed. Focusing an
    // invisible contenteditable otherwise leaves the keyboard on the body.
    const next = requestAnimationFrame(() => {
      navigate(undefined);
      if (!enabled || !buffer.current) return;
      if (pending === "close") buffer.current.focus();
      else if (!buffer.current.reveal(pending)) {
        show();
        report("This passage changed in the shared draft. You can still read it in the saved version.");
      }
    });
    return () => cancelAnimationFrame(next);
  }, [pending, enabled, buffer]);
  function attach() {
    if (!enabled || !version || !buffer.current) return;
    const range = buffer.current.sourceSelection();
    if (typeof range === "string") {
      report(selectionHelp[range]);
      return;
    }
    const point = { source: range };
    select({ point: { versionId: version, ...point }, anchor: fileAnchor(version, point) });
    show();
    report("");
  }
  // The composer is a lazy chunk. Focus only after it has loaded, and
  // avoid stealing focus on every subsequent room update.
  useEffect(() => {
    const el = panel.current;
    if (!open || !el || !selected || selected.thread) return;
    const focus = () => {
      const input = el.querySelector<HTMLTextAreaElement>(".disc > .disc-compose textarea");
      if (!input) return false;
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: "nearest" });
      return true;
    };
    if (focus()) return;
    const observer = new MutationObserver(() => {
      if (focus()) observer.disconnect();
    });
    observer.observe(el, { subtree: true, childList: true });
    return () => observer.disconnect();
  }, [open, selected]);
  const original =
    viewer &&
    selected?.thread &&
    linkPath({ workspace: viewer.workspace.id, id: item.id, version: selected.point.versionId }) +
      "&details=1&thread=" +
      encodeURIComponent(selected.thread);
  const review: ReviewTools = {
    fileId: item.id,
    source,
    canComment: enabled,
    points: [],
    label,
    jump,
    clear,
    comment: attach,
    target: selected?.point,
    anchor: selected && !selected.thread ? selected.anchor : undefined,
    active: selected?.thread,
  };
  const hint = warning && (
    <div className="files-live-hint" role="status">
      <span>{warning}</span>
      <RowAction type="button" aria-label="Dismiss comment message" onClick={() => report("")}>
        ×
      </RowAction>
    </div>
  );
  return {
    enabled,
    button: enabled && (
      <Button size="sm" variant={open ? "primary" : "secondary"} onClick={() => (open ? close() : show())} aria-expanded={open}>
        Comments
      </Button>
    ),
    action: enabled && (
      <Button
        size="sm"
        variant="ghost"
        title="Comment on saved text (Ctrl/⌘ + Alt + M)"
        aria-label="Comment on selection"
        onMouseDown={(e) => e.preventDefault()}
        onClick={attach}
      >
        Comment
      </Button>
    ),
    shortcut: (e: React.KeyboardEvent) => {
      if (!enabled || !e.altKey || (!e.metaKey && !e.ctrlKey) || e.key.toLowerCase() !== "m" || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      attach();
    },
    hint: !open && hint,
    panel: subject && (
      <aside ref={panel} className="files-live-comments" hidden={!open} aria-label="Comments on saved versions">
        <header>
          <strong>File comments</strong>
          <IconAction type="button" className="files-glyph" onClick={close} aria-label="Close comments">
            ×
          </IconAction>
        </header>
        <p className="files-live-audience">Everyone with file access can read these comments. Selections refer to saved text.</p>
        {hint}
        {original && (
          <a className="files-link" href={original} target="_blank" rel="noopener noreferrer">
            Open saved comment in a new tab
          </a>
        )}
        {source.failed ? (
          <p role="alert">
            Unable to verify the discussion.{" "}
            <InlineAction className="files-link" onClick={source.reload}>
              Retry
            </InlineAction>
          </p>
        ) : (
          <FileReview.Provider value={review}>
            <Discussion subject={subject} />
          </FileReview.Provider>
        )}
      </aside>
    ),
  };
}
