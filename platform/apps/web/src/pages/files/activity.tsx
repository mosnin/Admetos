import { ExternalLink as JigExternalLink, FileText as JigFileText, Inbox as JigInbox, X as JigX } from "@orbit/core/icons";
import { RowAction } from "../../components/actions";
import { lazy, Suspense, useEffect, useState } from "react";
import { Link } from "react-router";
import type { Subject, Notice } from "../../client/collab";
import { useClient, useOnline, useResource } from "../../lib/data";
import { useCollab, useThreads } from "../../lib/collab";
import { useShell } from "../../lib/shell-context";
import { stamp } from "../../lib/format";
import { Button, TextControl, inputCls } from "../../components/ui";
import { Sheet } from "../../components/sheet";
import { Decision, type Job } from "./access-decision";
import { SymbolIcon } from "./symbol";
import { plainComment, positionLabel } from "./comment-position";
import { commentParts } from "./comment-links";
import { parseFileAnchor } from "@admetos/collab/files";
import { toggleDigest } from "../../components/file-digest";
import "./activity.css";

const LinkedCards = lazy(() => import("./comment-attachments").then((m) => ({ default: m.CommentCards })));
function Message({ body }: { body: string }) {
  const { text, links } = commentParts(body);
  return (
    <>
      {text && <p dir="auto">{plainComment(text)}</p>}
      {!!links.length && (
        <Suspense fallback={<p role="status">Checking files…</p>}>
          <LinkedCards links={links} />
        </Suspense>
      )}
    </>
  );
}

type Alert = { notice: Notice; file: { id: string; name: string; role: string }; subject: Subject; thread: string };
export function useCommentAlerts(enabled = true) {
  const port = useCollab(),
    online = useOnline();
  const on = enabled && !!port;
  const alerts = useResource(
    on ? "files:activity" : "files:activity:none",
    async (c) => {
      if (!port || !enabled) return [] as Alert[];
      const { items } = await port.inbox();
      const ids = [...new Set(items.flatMap((i) => (i.subject?.kind === "file" && i.subject.threadId ? [i.subject.id] : [])))].slice(0, 50);
      // Never hydrate the activity panel from a chat message, supplied label
      // or even an old notification. Files verifies current access to each id.
      const shown = ids.length ? await c.files({ op: "taskFiles", ids }) : [];
      return items.flatMap((n) => {
        const subject = n.subject,
          file = shown.find((f) => f.id === subject?.id);
        return subject?.kind === "file" && subject.threadId && file ? [{ notice: n, subject, file, thread: subject.threadId }] : [];
      });
    },
    "fresh",
  );
  const reload = alerts.reload;
  useEffect(() => {
    if (!port || !on) return;
    const changed = port.onChange(reload),
      follow = port.followInbox(reload);
    const refresh = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      changed();
      follow();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [on, port, reload]);
  const data = online && !alerts.error ? alerts.data : undefined;
  return { on, items: data, unread: data?.filter((t) => t.notice.unread).length ?? 0, error: !online || !!alerts.error, reload };
}
type Activity = ReturnType<typeof useCommentAlerts>;

function InlineThread({ alert, refresh, failed }: { failed: (s: string) => void; alert: Alert; refresh: () => void }) {
  const { subject, file, thread: id, notice } = alert;
  const port = useCollab(),
    client = useClient(),
    online = useOnline();
  const source = useThreads(subject);
  const { viewer } = useShell();
  const [body, write] = useState(""),
    [error, report] = useState("");
  const [busy, wait] = useState(false),
    [result, feedback] = useState("");
  const thread = source.threads?.find((t) => t.id === id);
  const allowed = file.role === "commenter" || file.role === "editor";
  if (!port || !viewer || source.failed || (!thread && source.threads))
    return (
      <p role="alert">
        Comment unavailable. <RowAction onClick={refresh}>Check access</RowAction>
      </p>
    );
  if (!thread) return <p role="status">Opening discussion…</p>;
  const comments = thread.comments.filter((c) => !c.deleted);
  const original = thread.anchor && parseFileAnchor(thread.anchor);
  const location = original && positionLabel(original, /\.(pptx?|odp)$/i.test(file.name));
  const link =
    "/files?" +
    new URLSearchParams({
      workspace: viewer.workspace.id,
      item: "urn:admetos:drive:file:" + file.id,
      details: "1",
      thread: id,
      ...(original ? { version: original.versionId } : {}),
    });
  const act = async (reply: boolean) => {
    if (busy || !online || !port || (reply && (!body.trim() || !allowed || thread.resolved))) return;
    wait(true);
    report("");
    feedback("");
    failed("");
    try {
      if (reply) {
        const [access] = await client.files({ op: "taskFiles", ids: [file.id] });
        if (!access || access.role === "viewer") throw new Error("permission");
        // A successful post stands even if the acknowledgement needs retrying.
        await port.reply(id, body.trim());
        write("");
        feedback("Reply posted to the file.");
      }
      if (notice.unread) {
        try {
          await port.markRead(notice.id);
        } catch {
          report("Couldn’t mark this notice read. Refresh the list.");
        }
      }
    } catch {
      failed("Couldn’t post this reply. The file, permission or discussion may have changed.");
    } finally {
      source.reload();
      refresh();
      wait(false);
    }
  };
  return (
    <div className="files-activity-discussion">
      {location && <span className="files-thread-location">{location}</span>}
      <Link to={link}>
        Open in Files <JigExternalLink aria-hidden size={14} />
      </Link>
      {comments.length ? (
        <ol>
          {comments.slice(-6).map((m) => (
            <li key={m.id}>
              <small>
                {m.author.id === viewer.person.id ? "You" : m.author.name} · {stamp(m.at)}
                {m.edited ? " · edited" : ""}
              </small>
              <Message body={m.body} />
            </li>
          ))}
        </ol>
      ) : (
        <p>This comment was removed.</p>
      )}
      {thread.resolved ? (
        <p>Resolved in Files</p>
      ) : !allowed ? (
        <p>You can view this discussion.</p>
      ) : comments.length ? (
        <label>
          Reply on this file
          <TextControl className={inputCls} rows={3} maxLength={4000} value={body} disabled={busy} onChange={(e) => write(e.target.value)} />
          <small>Everyone who can open the file can read your reply.</small>
        </label>
      ) : null}
      <footer>
        {notice.unread && (
          <Button size="sm" disabled={busy || !online} onClick={() => void act(false)}>
            Mark as read
          </Button>
        )}
        {!thread.resolved && allowed && !!comments.length && (
          <Button size="sm" variant="primary" disabled={!body.trim() || busy || !online} onClick={() => void act(true)}>
            Post reply
          </Button>
        )}
      </footer>
      {error && <p role="alert">{error}</p>}
      {result && <p role="status">{result}</p>}
    </div>
  );
}

export function CommentAlerts({ alerts, compact, showAll }: { alerts: Activity; compact?: boolean; showAll?: () => void }) {
  const [active, select] = useState(""),
    [warning, report] = useState("");
  if (!alerts.on || (compact && !alerts.unread && !active)) return null;
  const items = alerts.items?.filter((n) => !compact || n.notice.unread || n.notice.id === active);
  if (compact && !items?.length && !warning) return null;
  return (
    <section className="files-comment-alerts" aria-label="File mentions and replies">
      <header>
        <h3>Mentions and replies</h3>
        {compact ? <RowAction onClick={showAll}>All comments</RowAction> : <RowAction onClick={alerts.reload}>Refresh comments</RowAction>}
      </header>
      {warning && <p role="alert">{warning}</p>}
      {alerts.error ? (
        <p role="alert">Couldn’t check current access to file comments.</p>
      ) : !items ? (
        <p role="status">Checking discussions…</p>
      ) : !items.length ? (
        <p>No recent mentions or replies.</p>
      ) : (
        <ul>
          {items.slice(0, compact ? 3 : 50).map((t) => (
            <li key={t.notice.id}>
              <RowAction
                type="button"
                className="files-activity-head"
                aria-expanded={active === t.notice.id}
                onClick={() => {
                  select(active === t.notice.id ? "" : t.notice.id);
                  report("");
                }}
              >
                <JigFileText aria-hidden />
                <span>
                  <b>{t.file.name}</b>
                  <small>
                    {t.notice.unread ? "Unread · " : ""}
                    {t.notice.kind === "mention" ? "Mention" : "Reply"} · {stamp(t.notice.at)}
                  </small>
                </span>
                <SymbolIcon name={active === t.notice.id ? "down" : "right"} size={16} />
              </RowAction>
              {active === t.notice.id && <InlineThread alert={t} refresh={alerts.reload} failed={report} />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** This signed-in surface is deliberately outside the conversation transcript.
 * Request notes and replies are never sent to the conversation agent. */
export function FileActivity() {
  const [open, set] = useState(false);
  return (
    <>
      <Button size="sm" onClick={() => set(true)}>
        <JigInbox aria-hidden size={16} />
        File activity
      </Button>
      <Sheet open={open} closeIcon={<JigX aria-hidden />} title="File activity" onClose={() => set(false)}>
        {open && <ActivityPanel />}
      </Sheet>
    </>
  );
}
function ActivityPanel() {
  const online = useOnline();
  const alerts = useCommentAlerts();
  const inbox = useResource(
    "files:activity:inbox",
    async (c) => {
      const [box, policy] = await Promise.all([c.files({ op: "inbox" }), c.files({ op: "policy" })]);
      return { requests: box.requests, edit: policy.external && policy.externalEdits };
    },
    "fresh",
  );
  const [busy, wait] = useState(false),
    [error, report] = useState(""),
    [status, feedback] = useState("");
  const reload = inbox.reload;
  useEffect(() => {
    const focus = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener("focus", focus);
    const timer = window.setInterval(focus, 60000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", focus);
    };
  }, [reload]);
  const run: Job = async (work, after) => {
    if (!online || busy) return;
    wait(true);
    report("");
    feedback("");
    try {
      await work();
      after?.();
      feedback("Decision saved in Files.");
      toggleDigest();
      window.dispatchEvent(new Event("files:refresh-activity"));
    } catch {
      report("Couldn’t record a decision. Check the latest request and sharing policy.");
    } finally {
      wait(false);
      reload();
    }
  };
  const box = online && !inbox.error ? inbox.data : undefined;
  return (
    <div className="files-chat-panel">
      <p>Only you see this panel. Decisions and replies go directly to Files.</p>
      <section className="files-chat-requests" aria-label="Access requests">
        <header>
          <h3>Access requests</h3>
          <RowAction type="button" onClick={reload}>
            Check again
          </RowAction>
        </header>
        {error && <p role="alert">{error}</p>}
        {status && <p role="status">{status}</p>}
        {!online || inbox.error ? (
          <p role="alert">Couldn’t check access requests.</p>
        ) : !box ? (
          <p role="status">Checking…</p>
        ) : !box.requests.length ? (
          <p>No pending requests.</p>
        ) : (
          <ul inert={busy}>
            {box.requests.map((request) => (
              <Decision key={request.id} request={request} edit={box.edit} run={run} />
            ))}
          </ul>
        )}
      </section>
      <CommentAlerts alerts={alerts} />
      <Link to="/files?view=inbox">Open Files inbox</Link>
    </div>
  );
}
