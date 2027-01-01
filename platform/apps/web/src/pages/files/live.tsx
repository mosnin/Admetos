import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button, Modal, ERROR_COPY } from "../../components/ui";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { useClient, useResource } from "../../lib/data";
import { FilesWindow } from "./window";
import { TextView } from "./text";
import { FormatBar } from "./format-bar";
import { LiveBuffer, colour, type SessionStatus } from "./live-buffer";
import { useLiveDiscussion } from "./live-discussion";
import "./live.css";

const labels = {
  online: "Synced with editors",
  offline: "Disconnected · Keep this tab open",
  closing: "An editor is publishing…",
  changed: "A newer version is available",
  closed: "Session ended",
  denied: "Editing access ended",
  invalid: "Couldn’t sync these changes",
  publishing: "Publishing…",
};
export default function LiveEditor({
  item,
  markdown,
  onClose,
  dismiss,
  recover,
  onSaved,
}: {
  item: DriveItem;
  markdown: boolean;
  onClose: () => void;
  dismiss: () => void;
  recover: (text: string) => void;
  onSaved: (item: DriveItem) => void;
}) {
  const client = useClient();
  const members = useResource("members", (c) => c.members());
  const names = new Map(members.data?.members.map(member => [member.id, member.name]));
  const parent = useRef<HTMLDivElement>(null);
  const buffer = useRef<LiveBuffer | undefined>(undefined);
  const [status, show] = useState<SessionStatus>();
  const [error, fail] = useState("");
  const [preview, toggle] = useState(false);
  const [previewText, renderPreview] = useState("");
  const [confirm, ask] = useState<"leave" | "publish" | "copy">();
  const [waiting, setWait] = useState(false);
  const [reviewed, mark] = useState<number>();
  const review = () => {
    mark(buffer.current?.revision);
    ask("publish");
  };
  const modified = confirm === "publish" && status?.revision !== reviewed;
  const { id, versionId } = item;
  const author = (id: string) => names.get(id) ?? "Editor";
  const lookup = useEffectEvent(author);
  const requestReview = useEffectEvent(review);
  const receive = useEffectEvent((next: SessionStatus) => {
    show(next);
    if (next.phase === "denied") { ask(undefined); renderPreview(""); }
    else if (preview) renderPreview(buffer.current?.text ?? "");
  });
  const phase = status?.phase;
  const ended = phase === "changed" || phase === "closed" || phase === "invalid" || phase === "denied";
  const discussion = useLiveDiscussion(item, buffer, phase === "online", () => toggle(false));
  const canPublish = phase === "online" && status?.dirty && !status.local && !waiting;
  const canRecover = !!status?.dirty && phase !== "denied" && !waiting;
  const canEdit = !!status && !ended && phase !== "closing" && !waiting;
  const close = () => {
    if (waiting) return;
    if (status?.dirty && phase !== "denied" && !(phase === "changed" && !status.local)) ask("leave");
    else if (phase === "denied" || phase === "changed") dismiss();
    else onClose();
  };
  useEffect(() => {
    if (phase === "denied") {
      buffer.current?.destroy();
      buffer.current = undefined;
    }
  }, [phase]);
  useEffect(() => {
    let gone = false;
    const ref = { id, version: versionId! };
    void client
      .files({ op: "liveJoin", ...ref })
      .then((session) => {
        if (gone || !parent.current) {
          void client.files({ op: "liveLeave", ...ref, ticket: session.ticket }).catch(() => {});
          return;
        }
        buffer.current = new LiveBuffer(client, ref, session, parent.current, markdown, receive, lookup, requestReview);
      })
      .catch((e) => {
        if (!gone)
          fail(
            e instanceof ClientError && e.code === "invalid"
              ? "Use the regular editor for this format or mixed line endings."
              : "Can’t join. Check your editing permission, file locks and current version, then reopen the file.",
          );
      });
    return () => {
      gone = true;
      buffer.current?.destroy();
      buffer.current = undefined;
    };
  }, [client, id, versionId, markdown]);
  const latest = async () => {
    try {
      onSaved((await client.driveFile(id)).item);
    } catch {
      fail("Reopen the document in Files to see the latest version.");
    }
  };
  const publish = async () => {
    if (!buffer.current || !canPublish || modified || reviewed === undefined) return;
    fail("");
    setWait(true);
    try {
      if (await buffer.current.publish(reviewed!)) {
        ask(undefined);
        await latest();
      } else fail("Finishing sync. Check recent changes, then publish again.");
    } catch (e) {
      fail(
        e instanceof ClientError
          ? e.code === "conflict"
            ? "Another edit reached Files first. Review the latest text and publish again."
            : ERROR_COPY[e.code]
          : "Couldn’t publish. Check for changes and retry.",
      );
    } finally {
      setWait(false);
      ask(undefined);
    }
  };
  const copy = async () => {
    if (!canRecover || !buffer.current) return;
    setWait(true);
    try {
      const file = await client.driveFile(id);
      if (file.delivery?.denied.some((v) => v === "copy" || v === "download") || file.item.readOnly || file.external) throw new Error();
      recover(buffer.current.text);
    } catch {
      fail("Check your connection and copying permissions, then try again.");
    } finally {
      setWait(false);
      ask(undefined);
    }
  };
  const info = phase ? (phase === "online" && status?.local ? "Syncing changes…" : labels[phase]) : "Connecting…";
  return (
    <FilesWindow title={"Edit together · " + item.name} onClose={close} editor>
      <div className="files-window-head">
        <Button size="sm" variant="ghost" disabled={waiting} onClick={close}>
          {ended ? "Back" : "Leave"}
        </Button>
        <h2>{item.name}</h2>
        {discussion.button}
        <div className="files-head-actions">
          {markdown && status && phase !== "denied" && (
            <Button
              size="sm"
              onClick={() => {
                renderPreview(preview ? "" : buffer.current?.text ?? "");
                toggle(!preview);
                if (preview) requestAnimationFrame(() => buffer.current?.focus());
              }}
            >
              {preview ? "Write" : "Preview"}
            </Button>
          )}
          {canRecover && (
            <Button size="sm" onClick={() => ask("copy")}>
              Keep a copy
            </Button>
          )}
          {phase === "changed" ? (
            <Button size="sm" variant="primary" onClick={() => void latest()}>
              Open latest
            </Button>
          ) : (
            !ended && (
              <Button size="sm" variant="primary" loading={waiting} disabled={!canPublish} onClick={review}>
                Publish version
              </Button>
            )
          )}
        </div>
      </div>
      {error && (
        <p className="files-warning" role="alert">
          {error}
        </p>
      )}
      <div className="files-live-strip">
        <div className="files-live-state" data-state={phase} role="status">
          {info}
        </div>
        {status && !ended && (
          <div aria-label="Current editors" className="files-live-people">
            <span>You</span>
            {status.peers.map((p) => (
              <span key={p.tab} style={{ borderColor: colour(p.tab) }}>
                <i style={{ background: colour(p.tab) }} />
                {author(p.user)}
              </span>
            ))}
          </div>
        )}
        {status && phase !== "denied" && !preview && (
          <div className="files-live-tools">
            <Button size="sm" variant="ghost" disabled={!canEdit || !status.canUndo} onClick={() => buffer.current?.format("undo")}>
              Undo
            </Button>
            <Button size="sm" variant="ghost" disabled={!canEdit || !status.canRedo} onClick={() => buffer.current?.format("redo")}>
              Redo
            </Button>
            {discussion.action}
            <Button size="sm" variant="ghost" onClick={() => buffer.current?.format("find")}>
              Find
            </Button>
          </div>
        )}
      </div>
      {ended && (
        <p className="files-notice">
          {phase === "denied"
            ? "The session is no longer available. Return to Files to check your access."
            : phase === "changed"
              ? "This session is read-only. Check for any unsent changes before opening the current version."
              : "This session can’t continue. Keep a separate copy to review your work."}
        </p>
      )}
      {discussion.hint}
      <div className="files-live-main">
        <div className="files-edit-body" onKeyDown={preview ? undefined : discussion.shortcut}>
          {markdown && !preview && status && phase !== "denied" && (
            <FormatBar apply={(key) => buffer.current?.format(key)} disabled={!canEdit} />
          )}
          <div ref={parent} className="files-live-document" hidden={preview || phase === "denied"} />
          {preview && phase !== "denied" && <TextView text={previewText} ext="md" markdown />}
        </div>
        {discussion.panel}
      </div>
      <div className="files-live-foot">
        {phase === "offline"
          ? "Unsent changes stay in this tab. Reconnect to sync or review a separate copy."
          : status?.local
            ? "Changes in this tab haven’t reached the other editors."
            : "Shared session · Publish before the last editor leaves. Unpublished text is temporary."}
      </div>
      <Modal
        open={!!confirm}
        title={confirm === "publish" ? "Publish a new version?" : confirm === "copy" ? "Keep a separate copy?" : "Leave shared editing?"}
        onClose={() => !waiting && ask(undefined)}
        footer={
          <>
            <Button disabled={waiting} onClick={() => ask(undefined)}>
              Cancel
            </Button>
            {confirm === "publish" ? (
              <Button variant="primary" disabled={!canPublish || modified} loading={waiting} onClick={() => void publish()}>
                Publish
              </Button>
            ) : confirm === "copy" ? (
              <Button variant="primary" disabled={!canRecover} loading={waiting} onClick={() => void copy()}>
                Continue privately
              </Button>
            ) : (
              <Button variant="danger" onClick={onClose}>
                Leave session
              </Button>
            )}
          </>
        }
      >
        {modified
          ? "The text changed while you were reviewing it. Cancel to check the latest edits before publishing."
          : confirm === "publish"
            ? "This publishes all synced edits for everyone with access and closes the shared session. Other editors’ unsent changes stay in their tabs."
            : confirm === "copy"
              ? "Leave and open the text currently in this tab as a separate draft. Check the name and save it in your own files."
              : status?.local
                ? "Unsent changes in this tab will be lost. Wait for sync or keep a separate copy first."
                : "The last editor to leave discards the unpublished session. Publish or keep a copy first."}
      </Modal>
    </FilesWindow>
  );
}
