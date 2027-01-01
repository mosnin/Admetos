import { Lock as JigLock } from "@orbit/core/icons";
import { InlineAction } from "../../components/actions";
import { useEffect, useState } from "react";
import type { ApprovalCommand, FileApproval, FileApprovals } from "@admetos/contracts";
import { useResource, useClient } from "../../lib/data";
import { ClientError } from "../../client/port";
import { stamp } from "../../lib/format";
import { useShell } from "../../shell";
import { Button, CheckField, InputField, Select, TextControl } from "../../components/ui";
import { outcomes } from "./approval-queue";
import { failed } from "./actions/feedback";

const dateString = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
type Mode = "freeze" | "checkout" | "request" | "release" | "";
const hour = 3600000;
const formatTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

export function useRevisionControls(id: string, version: string | undefined, tick: number) {
  const resource = useResource("files:approvals:" + id + ":" + (version ?? ""), (c) =>
    version ? c.files({ op: "approvals", id }) : Promise.resolve(null),
  );
  const { reload } = resource;
  const data = resource.error ? undefined : resource.data;
  const stale = !!version && !!data && data.version !== version;
  const lock = data?.lock;
  const blocked = stale || !!(lock && (lock.mode === "freeze" || !lock.mine));
  useEffect(() => {
    if (!version) return;
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload, version]);
  useEffect(() => {
    if (tick && version) reload();
  }, [tick, version, reload]);
  useEffect(() => {
    if (!lock?.expires) return;
    const timer = window.setTimeout(reload, Math.max(1000, Date.parse(lock.expires) - Date.now() + 1000));
    return () => clearTimeout(timer);
  }, [lock?.expires, reload]);
  return { data, stale, lock, blocked, reload, error: resource.error };
}

type Act = (action: ApprovalCommand, message: string) => Promise<void>;
function Ballot({
  id,
  active,
  row,
  name,
  run,
  open,
}: {
  id: string;
  active?: string;
  row: FileApproval;
  name: (id: string) => string;
  run: Act;
  open: (id: string) => void;
}) {
  const [text, write] = useState("");
  const [confirm, check] = useState(false);
  const ref = { id, request: row.id, version: row.version };
  const vote = (decision: "approve" | "changes") =>
    run({ op: "decideApproval", ...ref, comment: text.trim(), decision }, decision === "approve" ? "Approval recorded." : "Changes requested.");
  return (
    <article className="files-ballot">
      <div className="files-side-heading">
        <strong data-state={row.state}>
          {outcomes[row.state]} · v{row.number}
        </strong>
        {active !== row.version && (
          <InlineAction className="files-link" onClick={() => open(row.version)}>
            View v{row.number}
          </InlineAction>
        )}
      </div>
      <small>
        {name(row.requester)} · {row.state === "pending" ? "Due " + formatTime(row.due) : stamp(row.created)}
      </small>
      {row.note && <p>{row.note}</p>}
      <ul>
        {row.reviewers.map((r) => (
          <li key={r.user}>
            <span>{name(r.user)}</span>
            <small title={r.at ? formatTime(r.at) : undefined}>
              {r.decision === "approve"
                ? "Approved"
                : r.decision === "changes"
                  ? "Needs changes"
                  : row.state === "pending"
                    ? "Waiting"
                    : "No decision"}
            </small>
            {r.comment && <p>{r.comment}</p>}
          </li>
        ))}
      </ul>
      {row.mayVote && active === row.version && (
        <>
          <TextControl
            maxLength={1000}
            value={text}
            rows={2}
            onChange={(e) => write(e.target.value)}
            aria-label="Review comment"
            placeholder="Explain any changes needed"
          />
          <div className="files-approval-actions">
            <Button variant="primary" size="sm" onClick={() => vote("approve")}>
              Approve v{row.number}
            </Button>
            <Button size="sm" disabled={!text.trim()} onClick={() => vote("changes")}>
              Request changes
            </Button>
          </div>
        </>
      )}
      {(row.mayCancel || row.mayRetire) &&
        (confirm ? (
          <div>
            <p>
              {row.mayRetire
                ? "Retire this approval so the retained version can be released? Decisions stay in history."
                : "End this request for everyone? Existing decisions stay in history."}
            </p>
            <div className="files-approval-actions">
              <Button size="sm" onClick={() => check(false)}>
                Go back
              </Button>
              <Button
                size="sm"
                onClick={() =>
                  run({ op: "cancelApproval", ...ref, retire: row.mayRetire }, row.mayRetire ? "Approval retired." : "Request canceled.")
                }
              >
                Confirm
              </Button>
            </div>
          </div>
        ) : (
          <InlineAction className="files-link" onClick={() => check(true)}>
            {row.mayRetire ? "Retire approval" : "Cancel request"}
          </InlineAction>
        ))}
    </article>
  );
}

type Props = {
  id: string;
  active?: string;
  version: number;
  personal: boolean;
  modified: string;
  canDownload: boolean;
  desktop?: import("react").ReactNode;
  controls: ReturnType<typeof useRevisionControls>;
  refresh: () => void;
  open: (id: string) => void;
};
export function RevisionPanel({ id, active, version, personal, modified, controls, refresh, open, canDownload, desktop }: Props) {
  const client = useClient(),
    { viewer } = useShell();
  const { data, error, stale, lock, reload } = controls;
  const [mode, start] = useState<Mode>("");
  const [busy, wait] = useState(false),
    [message, tell] = useState(""),
    [failure, report] = useState("");
  const [selected, choose] = useState<string[]>([]);
  const [needle, filter] = useState(""),
    [note, write] = useState(""),
    [hours, duration] = useState(24);
  const [due, setDue] = useState(() => dateString(new Date(Date.now() + 7 * 24 * hour)));
  const [history, show] = useState(false);
  const [older, setOlder] = useState<FileApprovals[]>([]);
  const directory = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const people = (directory.data?.members ?? []).filter((m) => m.id.startsWith("usr_") && !m.invited);
  const others = people.filter((m) => m.id !== viewer?.person.id);
  const name = (id: string) => (viewer?.person.id === id ? "You" : (people.find((m) => m.id === id)?.name ?? "Workspace member"));
  const begin = (next: Mode) => {
    start(next);
    write("");
    report("");
    tell("");
    choose([]);
    filter("");
  };
  if (error || stale)
    return (
      <section>
        <p role="alert">
          {stale ? "A newer version is available." : "Couldn’t check locks and approvals."}{" "}
          <InlineAction
            className="files-link"
            onClick={() => {
              reload();
              refresh();
            }}
          >
            Refresh
          </InlineAction>
        </p>
      </section>
    );
  if (!data) return null;
  const ref = { id, version: data.version };
  const run: Act = async (action, message) => {
    if (busy) return;
    wait(true);
    report("");
    tell("");
    try {
      await client.files(action);
      begin("");
      tell(message);
      setOlder([]);
      reload();
      refresh();
    } catch (err) {
      report(
        err instanceof ClientError && err.code === "forbidden" && action.op === "requestApproval"
          ? "Each reviewer needs access to this file. Share it with them first."
          : err instanceof ClientError && err.code === "conflict"
            ? "The file or review changed. Refresh and check the latest version."
            : failed(err, "Updating the review"),
      );
      reload();
    } finally {
      wait(false);
    }
  };
  const pending = data.requests.find((r) => r.state === "pending");
  const latest = pending ?? data.requests[0];
  const next = older.length ? older.at(-1)?.next : data.next;
  const more = async () => {
    if (!next || busy) return;
    wait(true);
    try {
      setOlder([...older, await client.files({ op: "approvals", id, before: next })]);
    } catch (err) {
      report(failed(err, "Loading earlier reviews"));
    } finally {
      wait(false);
    }
  };
  const current = active === data.version;
  const matched = others.filter((m) => m.name.toLowerCase().includes(needle.toLowerCase()));
  if (!data.writable && !latest && !lock) return null;
  return (
    <section className="files-approval" aria-label="Approvals and locks" aria-busy={busy}>
      <div className="files-side-heading">
        <h3>{personal ? "Editing lock" : "Approvals and locks"}</h3>
        <InlineAction
          className="files-link"
          onClick={() => {
            reload();
            refresh();
            setOlder([]);
          }}
        >
          Refresh
        </InlineAction>
      </div>
      {failure && <p role="alert">{failure}</p>}
      {message && <p role="status">{message}</p>}
      <div inert={busy}>
        {lock && (
          <div className="files-ballot">
            <strong>
              <JigLock aria-hidden size={15} />
              {lock.mode === "freeze" ? "Locked" : "Checked out"} · {name(lock.holder)}
            </strong>
            <p>{lock.reason}</p>
            {lock.expires && <small>Until {formatTime(lock.expires)}</small>}
            {lock.mode === "checkout" && lock.mine && current && canDownload && (
              <>
                <p>
                  Download v{version}. Checking in a new version ends your check-out. Last modified {formatTime(modified)}.
                </p>
                <a className="files-link" download href={client.driveContentUrl(id, { download: true, version: data.version })}>
                  Download checked-out version
                </a>
                {desktop}
              </>
            )}
            {lock.canRelease && mode !== "release" && (
              <InlineAction className="files-link" onClick={() => begin("release")}>
                {lock.mode === "freeze" ? "Unlock file" : "End check-out"}
              </InlineAction>
            )}
            {mode === "release" && (
              <>
                <p>Allow other editors to save new versions again?</p>
                <div className="files-approval-actions">
                  <Button size="sm" onClick={() => begin("")}>
                    Cancel
                  </Button>
                  <Button size="sm" onClick={() => run({ op: "unlockContent", ...ref, token: lock.token }, "Editors can save changes again.")}>
                    Confirm release
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
        {current && data.writable && !mode && (
          <div className="files-approval-actions">
            {!personal && !pending && (
              <Button size="sm" onClick={() => begin("request")}>
                Request approval
              </Button>
            )}
            {!lock && canDownload && (
              <Button size="sm" onClick={() => begin("checkout")}>
                Check out
              </Button>
            )}
            {!lock && data.manager && (
              <Button size="sm" onClick={() => begin("freeze")}>
                Lock file
              </Button>
            )}
          </div>
        )}
        {mode === "request" && current && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const value = new Date(due).getTime();
              if (!Number.isFinite(value) || value <= Date.now() || value > Date.now() + 90 * 24 * hour) {
                report("Choose a date within the next 90 days.");
                return;
              }
              void run(
                { op: "requestApproval", ...ref, reviewers: selected, note, due: new Date(value).toISOString() },
                "Review requested for v" + version + ".",
              );
            }}
          >
            <p>Everyone selected must approve v{version}. Changing the file ends this request. This version stays in history until released.</p>
            <label>
              Reviewers ({selected.length}/10)
              <InputField type="search" value={needle} onChange={(e) => filter(e.target.value)} placeholder="Find a member" />
            </label>
            <div className="files-approval-roster">
              {matched.map((m) => (
                <CheckField key={m.id} checked={selected.includes(m.id)}
                    disabled={selected.length === 10 && !selected.includes(m.id)}
                    onChange={(e) => choose(e.target.checked ? [...selected, m.id] : selected.filter((id) => id !== m.id))} label={<>{m.name}</>} />
              ))}
              {!matched.length && (
                <small>
                  {directory.error ? "Couldn’t load members." : directory.data ? "No matching workspace members." : "Checking members…"}
                </small>
              )}
            </div>
            <label>
              Due ({Intl.DateTimeFormat().resolvedOptions().timeZone})
              <InputField type="datetime-local" required value={due} onChange={(e) => setDue(e.target.value)} />
            </label>
            <label>
              Message
              <TextControl
                rows={2}
                maxLength={1000}
                value={note}
                onChange={(e) => write(e.target.value)}
                placeholder="What should reviewers check?"
              />
            </label>
            <small>Only members who already have access can review.</small>
            <div className="files-approval-actions">
              <Button size="sm" type="button" onClick={() => begin("")}>
                Cancel
              </Button>
              <Button size="sm" variant="primary" type="submit" disabled={!selected.length}>
                Send request
              </Button>
            </div>
          </form>
        )}
        {(mode === "freeze" || mode === "checkout") && current && !lock && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run(
                { op: "lockContent", ...ref, mode, reason: note.trim(), ...(mode === "checkout" ? { hours } : {}) },
                mode === "freeze" ? "File locked." : "Checked out for local editing.",
              );
            }}
          >
            <p>
              {mode === "freeze"
                ? "Block new versions, restores and deletion until a manager unlocks the file. Others can still read and comment."
                : "Only you can save the next version until you check in or the check-out ends."}
            </p>
            {mode === "checkout" && (
              <label>
                Release automatically
                <Select value={hours} onValueChange={(nextValue) => duration(Number(nextValue))}>
                  {[1, 4, 8, 24, 48, 72].map((h) => (
                    <option key={h} value={h}>
                      {h} {h === 1 ? "hour" : "hours"}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <label>
              Reason visible to readers
              <TextControl rows={2} required maxLength={250} value={note} onChange={(e) => write(e.target.value)} />
            </label>
            <div className="files-approval-actions">
              <Button size="sm" type="button" onClick={() => begin("")}>
                Cancel
              </Button>
              <Button size="sm" type="submit" variant="primary" disabled={!note.trim()}>
                {mode === "freeze" ? "Confirm lock" : "Confirm check-out"}
              </Button>
            </div>
          </form>
        )}
        {(history ? [...data.requests, ...older.flatMap((r) => r.requests)] : latest ? [latest] : []).map((row) => (
          <Ballot key={row.id} row={row} id={id} name={name} active={active} run={run} open={open} />
        ))}
        {(data.requests.length > 1 || data.next) && (
          <InlineAction className="files-link" onClick={() => show(!history)}>
            {history ? "Hide earlier reviews" : "Earlier reviews"}
          </InlineAction>
        )}
        {history && next && (
          <InlineAction className="files-link" onClick={more}>
            Load more reviews
          </InlineAction>
        )}
      </div>
    </section>
  );
}
