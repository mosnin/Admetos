import { RowAction } from "../../components/actions";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { FileTask, FileWorkView } from "@admetos/contracts";
import { Button, Empty, InputField, Modal, Select, inputCls } from "../../components/ui";
import { useClient, useOnline, useResource } from "../../lib/data";
import { useCollab } from "../../lib/collab";
import { taskLabels } from "../../lib/files-search";
import { useShell } from "../../shell";
import { plainComment } from "./comment-position";
import "./work-items.css";

const today = () => new Date().toISOString().slice(0, 10);
function when(day: string, done: boolean) {
  const now = today();
  return done
    ? "Resolved"
    : day === now
      ? "Due today"
      : (day < now ? "Overdue · " : "Due ") +
        new Date(day + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
const changed = () => window.dispatchEvent(new Event("files:tasks"));
function useSync(reload: () => void, active: boolean) {
  const port = useCollab();
  useEffect(() => {
    if (!port || !active) return;
    const reread = () => {
      if (!document.hidden) reload();
    };
    const off = port.onChange(reread);
    const interval = window.setInterval(reread, 60000);
    document.addEventListener("visibilitychange", reread);
    window.addEventListener("focus", reread);
    window.addEventListener("files:tasks", reread);
    return () => {
      off();
      window.clearInterval(interval);
      window.removeEventListener("focus", reread);
      window.removeEventListener("files:tasks", reread);
      document.removeEventListener("visibilitychange", reread);
    };
  }, [port, reload, active]);
}
function usePeople() {
  const { viewer } = useShell();
  const personal = viewer?.workspace.personal;
  const people = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const others = people.error
    ? []
    : (people.data?.members.filter((m) => !m.invited && m.id !== viewer?.person.id && m.id.startsWith("usr_")) ?? []);
  const label = (id: string) => (id === viewer?.person.id ? "You" : others.find((m) => m.id === id)?.name || "Member");
  return { viewer, others, label };
}
export function useThreadTasks(id: string, active: boolean) {
  const result = useResource(
    active ? "files:thread-tasks:" + id : "files:thread-tasks:none",
    (c) => (active ? c.files({ op: "fileTasks", id }) : Promise.resolve(null)),
    "fresh",
  );
  useSync(result.reload, active);
  const { label } = usePeople();
  return result.error || !result.data ? undefined : { items: result.data.items, label };
}
export function ThreadTask({
  file,
  thread,
  task,
  edit,
  resolved,
  label,
}: {
  label: (id: string) => string;
  file: string;
  thread: string;
  task?: FileTask;
  edit: boolean;
  resolved: boolean;
}) {
  const [open, toggle] = useState(false);
  if (!task && (!edit || resolved)) return null;
  return (
    <div className="files-thread-task">
      {task && (
        <span data-late={!resolved && task.day < today()}>
          {label(task.assignee)} · {when(task.day, resolved)}
        </span>
      )}
      {edit && (!resolved || task) && (
        <Button variant="ghost" size="sm" onClick={() => toggle(true)}>
          {task ? "Edit assignment" : "Assign"}
        </Button>
      )}
      {open && <AssignmentForm file={file} thread={thread} task={task} resolved={resolved} close={() => toggle(false)} />}
    </div>
  );
}

function AssignmentForm({
  file,
  thread,
  task,
  close,
  resolved,
}: {
  file: string;
  thread: string;
  task?: FileTask;
  close: () => void;
  resolved: boolean;
}) {
  const { viewer, label, others } = usePeople();
  const [who, choose] = useState(task?.assignee ?? ""),
    [day, due] = useState(task?.day ?? "");
  const [busy, wait] = useState(false),
    [error, report] = useState("");
  const client = useClient();
  const online = useOnline();
  const access = useResource(
    `files:task-access:${file}:${who}`,
    async (c) => {
      if (!who) return null;
      const a = await c.files({ op: "access", id: file, user: who });
      return { id: who, ok: a.role === "commenter" || a.role === "editor" };
    },
    "fresh",
  );
  const checked = access.data?.id === who && !access.error ? access.data : null;
  const save = async (remove = false) => {
    if (!online || busy) return;
    wait(true);
    report("");
    try {
      if (remove && task) await client.files({ op: "unassignTask", id: file, thread, revision: task.revision });
      else await client.files({ op: "assignTask", id: file, thread, revision: task?.revision ?? null, assignee: who, day });
      close();
    } catch {
      report("Check the current assignment, access and due date. A file can hold up to 100 assignments.");
    } finally {
      changed();
      wait(false);
    }
  };
  return (
    <Modal
      open
      title={task ? "Edit assignment" : "Assign comment"}
      onClose={() => !busy && close()}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          {task && (
            <Button variant="ghost" disabled={!online || busy} onClick={() => void save(true)}>
              Remove assignment
            </Button>
          )}
          {!resolved && (
            <Button variant="primary" disabled={!online || !who || !day || !checked?.ok || busy} onClick={() => void save()}>
              {task ? "Save assignment" : "Assign in Work"}
            </Button>
          )}
        </>
      }
    >
      <div className="files-task-form">
        {resolved ? (
          <p>Assigned to {task ? label(task.assignee) : "a member"}. Reopen the thread to make changes.</p>
        ) : (
          <>
            <p>This comment will appear in the person’s Work and Files inbox. Resolving the thread completes the assignment.</p>
            <label>
              Assign to
              <Select value={who} onValueChange={(nextValue) => choose(nextValue)}>
                <option value="">Choose a member</option>
                {viewer && <option value={viewer.person.id}>Me</option>}
                {others.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                    {m.email ? " · " + m.email : ""}
                  </option>
                ))}
              </Select>
            </label>
            {who && (
              <p role="status">
                {access.error
                  ? "Couldn’t verify access."
                  : !checked
                    ? "Checking access…"
                    : checked.ok
                      ? "They can already comment. Sharing stays the same."
                      : "Share the file with comment or edit access first."}
              </p>
            )}
            <label>
              Due date (UTC)
              <InputField type="date" className={inputCls} value={day} onChange={(e) => due(e.target.value)} />
            </label>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
export function useTaskList(view: FileWorkView = "open", cursor?: string) {
  const port = useCollab();
  const page = useResource(
    port ? `files:queue:${view}:${cursor ?? "first"}` : "files:queue:none",
    (c) => (port ? c.files({ op: "taskList", view, cursor }) : Promise.resolve(null)),
    "fresh",
  );
  useSync(page.reload, !!port);
  return { page, on: !!port, count: page.error ? 0 : (page.data?.items.length ?? 0), more: !!page.data?.cursor };
}

export function FileAssignments({ compact = false, work = false }: { compact?: boolean; work?: boolean }) {
  const [view, set] = useState<FileWorkView>("open"),
    [cursors, move] = useState<string[]>([]);
  const { page, on, count, more } = useTaskList(view, cursors.at(-1));
  const { label, viewer } = usePeople();
  const [busy, wait] = useState(""),
    [error, report] = useState("");
  const port = useCollab(),
    online = useOnline();
  if (!on || !viewer || (compact && !count)) return null;
  const resolve = async (t: FileTask) => {
    if (!port || busy) return;
    wait(t.thread);
    report("");
    try {
      await port.resolve(t.thread, !t.resolved);
      move([]);
    } catch {
      report("Couldn’t update the discussion. Check your file access.");
    } finally {
      wait("");
      changed();
    }
  };
  const filters = Object.entries(taskLabels);
  const items = page.error ? [] : (page.data?.items ?? []);
  return (
    <section className="files-assignment-list" aria-label="File assignments">
      <header>
        <h3>{work ? taskLabels[view] : "File assignments"}{count ? " (" + count + (more ? "+" : "") + ")" : ""}</h3>
        {!compact && (
          <div>
            <Select
              aria-label="Assignment view"
              value={view}
              onValueChange={(nextValue) => {
                set(nextValue as FileWorkView);
                move([]);
                report("");
              }}
            >
              {filters.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
            <Button size="sm" onClick={page.reload}>Refresh</Button>
          </div>
        )}
      </header>
      {page.error ? (
        <p role="alert">
          Couldn’t check file assignments.{" "}
          <RowAction type="button" onClick={page.reload}>
            Try again
          </RowAction>
        </p>
      ) : !page.data ? (
        <p role="status">Checking assignments…</p>
      ) : !count && work && !more && !cursors.length ? (
        <Empty title={view === "open" ? "No open assignments" : "No matching assignments"}>
          When someone assigns a comment to you in Files, it appears here with a link to the discussion.
        </Empty>
      ) : !count ? (
        <p>{more || cursors.length ? "No accessible files on this page." : "No matching assignments."}</p>
      ) : null}
      {!!items.length && (
        <ul>
          {items.slice(0, compact ? 3 : items.length).map((t) => {
            const link =
              "/files?" +
              new URLSearchParams({ workspace: viewer.workspace.id, item: "urn:admetos:drive:file:" + t.id, details: "1", thread: t.thread });
            return (
              <li key={t.thread}>
                <Link to={link} title="Open comment in Files">
                  <b>{t.name}</b>
                  <span>{plainComment(t.excerpt)}</span>
                  <small>
                    <time dateTime={t.day} data-late={!t.resolved && t.day < today()}>
                      {when(t.day, t.resolved)}
                    </time>{" "}
                    · {label(t.assignee)} · Assigned by {label(t.assignedBy)}
                  </small>
                </Link>
                {t.canComment && (
                  <Button variant="ghost" size="sm" disabled={!!busy || !online} onClick={() => void resolve(t)}>
                    {t.resolved ? "Reopen thread" : "Complete"}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!!error && <p role="alert">{error}</p>}
      <footer>
        {compact ? (
          <Link to="/work?fileWork=open">All file assignments</Link>
        ) : (
          <>
            {(count > 0 || more) && <Link to={"/files?q=task%3A" + view}>Find in Files</Link>}
            {!work && <Link to="/work?fileWork=open">All file assignments</Link>}
            {cursors.length > 0 && <RowAction onClick={() => move((c) => c.slice(0, -1))}>Previous</RowAction>}
            {more && <RowAction onClick={() => move((c) => [...c, page.data!.cursor!])}>Next</RowAction>}
          </>
        )}
      </footer>
    </section>
  );
}
