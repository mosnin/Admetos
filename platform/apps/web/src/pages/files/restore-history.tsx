import { useDeadline } from "./expiry-field";
import { RowAction, InlineAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import type { FileOperation, RecoveryPreview, RecoveryIssue, RecoveryProgress } from "@admetos/contracts";
import { Button, CheckField, InputField, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { useShell } from "../../shell";
import { failed } from "./actions/feedback";
import { linkPath } from "./attachments";
import { useOrganizer } from "./organizer";
import { wallClock, possibleInstants, preciseTime, occurrence } from "./local-time";
import { displayBytes } from "./formats";
import "./restore-history.css";

const copy: Record<RecoveryIssue, string> = {
  changed: "Changed after preview",
  readOnly: "View only",
  locked: "Locked or checked out",
  noVersion: "Earlier version unavailable",
  createdLater: "Created after this time",
  same: "Already matches",
  unavailable: "Access or file unavailable",
  approvals: "Review in progress",
};
const actions: Record<FileOperation["op"], string> = {
  copy: "Copy",
  move: "Move",
  trash: "Move to trash",
  restore: "Restore from trash",
  rewind: "Restore versions",
};
function earlier(hours: number) {
  const instant = new Date(Date.now() - hours * 3600000).toISOString();
  return { input: wallClock(instant), choice: instant, invalid: false };
}
type Mode = "time" | "actions";
type Props = { files: string[]; close: () => void; refresh: () => void };
export function RestoreHistory({ files, close, refresh }: Props) {
  const client = useClient(),
    { viewer } = useShell(),
    org = useOrganizer();
  const [mode, change] = useState<Mode>("time");
  const [when, setWhen] = useState(() => earlier(24));
  const alternatives = possibleInstants(when.input);
  const selected = alternatives.length === 1 ? alternatives[0] : alternatives.includes(when.choice) ? when.choice : undefined;
  const now = useDeadline(selected ? Date.parse(selected) : undefined);
  const timeError =
    when.invalid || (when.input && !alternatives.length)
      ? "Choose a valid local time. The clock may have skipped this time."
      : selected && Date.parse(selected) > now
        ? "Choose a time in the past."
        : "";
  const [space, chooseSpace] = useState("workspace");
  const [plan, preview] = useState<RecoveryPreview & { asOf: string }>();
  const [chosen, select] = useState<string[]>([]);
  const [busy, block] = useState(false);
  const [progress, update] = useState<RecoveryProgress>();
  const [action, review] = useState<FileOperation>();
  const [message, notify] = useState(""),
    [error, report] = useState("");
  const [offset, go] = useState(0);
  const log = useResource("files:operations:" + offset, (c) => c.files({ op: "operations", offset }));
  const running = useRef(false);
  const stop = useRef(false);
  useEffect(
    () => () => {
      stop.current = true;
    },
    [],
  );
  const reset = () => {
    preview(undefined);
    select([]);
    review(undefined);
    update(undefined);
    report("");
    notify("");
  };
  const visit = (tab: Mode) => {
    if (busy) return;
    reset();
    change(tab);
    go(0);
    if (tab === "actions") log.reload();
  };
  const inspect = async (more = false) => {
    if (busy) return;
    const at = more ? plan?.asOf : selected;
    if (!at || Date.parse(at) > Date.now()) {
      report("Choose an earlier date and time.");
      return;
    }
    block(true);
    report("");
    notify("");
    try {
      const data = await client.files({
        op: "previewRecovery",
        at,
        ...(files.length ? { files } : { space, ...(more ? { before: plan?.before } : {}) }),
      });
      preview({ ...data, asOf: at });
      select(data.items.filter((row) => !row.issue).map((row) => row.id));
    } catch (err) {
      report(failed(err, "Preparing recovery"));
    } finally {
      block(false);
    }
  };
  const run = async (target?: FileOperation) => {
    if (running.current) return;
    running.current = true;
    stop.current = false;
    block(true);
    report("");
    notify("");
    update(undefined);
    try {
      if (target?.undo) {
        const r = await client.driveApplyPlan(target.undo);
        notify("Undid " + r.applied + (r.applied === 1 ? " change. " : " changes. ") + r.skipped + " skipped.");
      } else {
        let result = target
          ? target.state === "running"
            ? await client.files({ op: "runRecovery", plan: target.id })
            : await client.files({ op: "undoRecovery", plan: target.id })
          : await client.files({ op: "runRecovery", plan: plan!.plan!, files: chosen });
        update(result);
        while (!stop.current && result.done < result.total) {
          const before = result.done;
          result = await client.files({ op: "runRecovery", plan: result.plan });
          if (result.done <= before) throw new Error("Interrupted");
          update(result);
        }
        if (result.done < result.total) notify("Paused. Resume in Recent operations.");
        else
          notify(
            (target ? "Recovery finished. " : "Restore finished. ") +
              result.applied +
              (result.applied === 1 ? " version saved. " : " versions saved. ") +
              (result.done - result.applied) +
              " skipped.",
          );
      }
    } catch (err) {
      report(failed(err, "Restoring files") + " Check Recent operations before retrying.");
    } finally {
      running.current = false;
      block(false);
      preview(undefined);
      review(undefined);
      change("actions");
      go(0);
      refresh();
      log.reload();
    }
  };
  const eligible = plan?.items.filter((x) => !x.issue) ?? [];
  const bytes = eligible.filter((x) => chosen.includes(x.id)).reduce((n, x) => n + (x.bytes ?? 0), 0);
  const pause = busy && !!progress && progress.done < progress.total;
  return (
    <Modal
      wide
      open
      title="File recovery"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          {pause && (
            <Button
              onClick={() => {
                stop.current = true;
                notify("Pausing after this group…");
              }}
            >
              Pause
            </Button>
          )}
          {action ? (
            <>
              <Button disabled={busy} onClick={() => review(undefined)}>
                Cancel
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => run(action)}>
                {action.state === "running" ? "Resume recovery" : "Confirm undo"}
              </Button>
            </>
          ) : (
            <>
              <Button disabled={busy} onClick={close}>
                Close
              </Button>
              {mode === "time" &&
                (!plan ? (
                  <Button variant="primary" disabled={busy || !selected || !!timeError} onClick={() => inspect()}>
                    Preview restore
                  </Button>
                ) : (
                  <>
                    <Button onClick={reset} disabled={busy}>
                      Change time
                    </Button>
                    {!!eligible.length && (
                      <Button variant="primary" disabled={!chosen.length || !plan.plan || busy} onClick={() => run()}>
                        {chosen.length ? (
                          <>
                            Restore {chosen.length} {chosen.length === 1 ? "file" : "files"}
                          </>
                        ) : (
                          "Select files to restore"
                        )}
                      </Button>
                    )}
                  </>
                ))}
            </>
          )}
        </>
      }
    >
      <div className="files-rewind">
        <div className="files-inbox-tabs">
          <RowAction aria-pressed={mode === "time"} disabled={busy} onClick={() => visit("time")}>
            Restore by time
          </RowAction>
          <RowAction aria-pressed={mode === "actions"} disabled={busy} onClick={() => visit("actions")}>
            Recent operations
          </RowAction>
        </div>
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
        {progress && (
          <div className="files-rewind-progress">
            <progress max={progress.total} value={progress.done} aria-label="Recovery progress" />
            <span>
              {progress.done} of {progress.total} processed
            </span>
            {progress.issues.map((r) => (
              <p key={r.issue}>
                {copy[r.issue]} · {r.count}
              </p>
            ))}
          </div>
        )}
        {mode === "time" && !plan && (
          <>
            <p>Restore earlier contents after a batch of unwanted edits. Names, locations and sharing stay as they are.</p>
            {files.length ? (
              <strong>
                {files.length} selected {files.length === 1 ? "file" : "files"}
              </strong>
            ) : (
              <label>
                Look in
                <Select value={space} onValueChange={(nextValue) => chooseSpace(nextValue)} disabled={busy}>
                  {org.spaces
                    .filter((s) => !org.personal || s.value === "workspace")
                    .map((s) => (
                      <option key={s.value} value={s.value}>
                        {org.spaceName(s.value)}
                      </option>
                    ))}
                </Select>
              </label>
            )}
            <label>
              As of ({Intl.DateTimeFormat().resolvedOptions().timeZone})
              <InputField
                type="datetime-local"
                aria-label="Restore as of"
                step="0.001"
                value={when.input}
                required
                aria-invalid={!!timeError}
                aria-describedby={timeError ? "files-recovery-invalid" : alternatives.length > 1 ? "files-recovery-twice" : undefined}
                onChange={({ currentTarget }) => {
                  report("");
                  setWhen({
                    input: currentTarget.value,
                    choice: "",
                    invalid: currentTarget.validity.badInput || currentTarget.validity.stepMismatch,
                  });
                }}
                disabled={busy}
              />
            </label>
            {alternatives.length > 1 && (
              <label>
                <span id="files-recovery-twice">This time occurs twice. Choose which one to use.</span>
                <Select
                  required
                  aria-label="Restore time offset"
                  value={selected ?? ""}
                  disabled={busy}
                  onValueChange={(nextValue) => setWhen({ ...when, choice: nextValue })}
                >
                  <option value="">Choose a time</option>
                  {alternatives.map((iso, index) => (
                    <option key={iso} value={iso}>
                      {occurrence(iso, index)}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {timeError && (
              <p role="alert" id="files-recovery-invalid">
                {timeError}
              </p>
            )}
            <div className="files-approval-actions">
              {[1, 24, 168].map((hours) => (
                <Button
                  size="sm"
                  disabled={busy}
                  key={hours}
                  onClick={() => {
                    report("");
                    setWhen(earlier(hours));
                  }}
                >
                  {hours === 1 ? "An hour ago" : hours === 24 ? "24 hours ago" : "7 days ago"}
                </Button>
              ))}
            </div>
            <p>
              Files will check saved versions at or before this time. Locked files, active reviews and inaccessible versions are skipped.
              Deleted files can be recovered in Trash.
            </p>
          </>
        )}
        {mode === "time" && plan && (
          <>
            <div className="files-rewind-summary">
              <b>
                {eligible.length ? (
                  <>
                    {chosen.length} selected · {displayBytes(bytes)}
                  </>
                ) : (
                  "No versions to restore"
                )}
              </b>
              <p>
                As of <time dateTime={plan.asOf}>{preciseTime(plan.asOf)}</time> · No new storage required. Files reuses the saved bytes.
              </p>
              <p>
                Changes are saved as new versions. The previous versions stay available for undo for 30 days unless the file is permanently
                deleted.
              </p>
              {plan.expires && <small>Confirm by {stamp(plan.expires)}. Changes after this preview are skipped.</small>}
            </div>
            {!!plan.hidden && <p>{plan.hidden} unavailable or inaccessible.</p>}
            {!plan.items.length ? (
              <p>No matching changes found.</p>
            ) : (
              <>
                {!!eligible.length && (
                  <InlineAction
                    className="files-link"
                    disabled={busy}
                    onClick={() => select(chosen.length === eligible.length ? [] : eligible.map((x) => x.id))}
                  >
                    {chosen.length === eligible.length ? "Clear selection" : "Select available versions"}
                  </InlineAction>
                )}
                <ul className="files-rewind-rows">
                  {plan.items.map((row) => (
                    <li key={row.id}>
                      <CheckField disabled={!!row.issue || busy}
                          checked={chosen.includes(row.id)}
                          onChange={(e) => select(e.target.checked ? [...chosen, row.id] : chosen.filter((id) => id !== row.id))} label={<><span>
                          {row.name}
                          <small>
                            Current v{row.current} · {displayBytes(row.currentBytes)}
                          </small>
                        </span></>} />
                      {row.issue ? (
                        <small>{copy[row.issue]}</small>
                      ) : (
                        <span>
                          {viewer && (
                            <a
                              target="_blank"
                              rel="noopener noreferrer"
                              className="files-link"
                              href={linkPath({ workspace: viewer.workspace.id, id: row.id, version: row.versionId })}
                            >
                              Preview v{row.version}
                            </a>
                          )}
                          <small>
                            <time dateTime={row.when!}>{preciseTime(row.when!)}</time> · {displayBytes(row.bytes ?? 0)}
                          </small>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {plan.before && (
              <>
                <p>More files changed. Each group is reviewed separately.</p>
                <Button size="sm" disabled={busy} onClick={() => inspect(true)}>
                  Skip to next group
                </Button>
              </>
            )}
          </>
        )}
        {mode === "actions" &&
          (action ? (
            <div className="files-rewind-summary">
              <strong>
                {action.state === "running" ? "Resume" : "Undo"} · {actions[action.op]}
              </strong>
              <small>{stamp(action.at)}</small>
              <p>
                {action.applied} of {action.total} applied · {action.skipped} skipped
              </p>
              <p>
                Files will check each item again. Anything another person edited, moved, locked or removed since then will be left alone.
              </p>
            </div>
          ) : (
            <>
              <p>Recent batch changes in this workspace. Completed actions stay here for 30 days.</p>
              {log.error ? (
                <p role="alert">
                  Couldn’t load operations.{" "}
                  <InlineAction className="files-link" onClick={log.reload}>
                    Retry
                  </InlineAction>
                </p>
              ) : !log.data ? (
                <p>Loading operations…</p>
              ) : !log.data.items.length ? (
                <p>No recent operations.</p>
              ) : (
                <ul className="files-rewind-rows">
                  {log.data.items.map((row) => (
                    <li key={row.id}>
                      <div>
                        <strong>
                          {row.undoing ? "Undo · " : ""}
                          {actions[row.op]}
                        </strong>
                        <small>
                          {stamp(row.at)} · {row.applied} of {row.total} applied · {row.skipped} skipped
                        </small>
                        <small>
                          {row.state === "running"
                            ? "In progress"
                            : row.canUndo || row.undo
                              ? "Undo until " + stamp(row.expires)
                              : "Complete"}
                        </small>
                      </div>
                      {(row.state === "running" || row.canUndo || row.undo) && (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            report("");
                            notify("");
                            update(undefined);
                            review(row);
                          }}
                        >
                          {row.state === "running" ? "Resume" : "Undo"}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {(offset > 0 || log.data?.next !== undefined) && (
                <div className="files-approval-actions">
                  <Button size="sm" disabled={offset === 0} onClick={() => go(Math.max(0, offset - 20))}>
                    Previous
                  </Button>
                  <Button size="sm" disabled={log.data?.next === undefined} onClick={() => go(log.data?.next ?? 0)}>
                    Next
                  </Button>
                </div>
              )}
            </>
          ))}
      </div>
    </Modal>
  );
}
