import { InlineAction } from "../../components/actions";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import type { FilesSelection } from "@admetos/contracts";
import { ClientError, type DriveAt } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { Button, CheckField, Modal, Select } from "../../components/ui";
import { useClient } from "../../lib/data";
import { displayBytes, format } from "./formats";
import { useOrganizer } from "./organizer";
import { SymbolIcon } from "./symbol";
import { collectSelection, countOf, materializeLimit, readSelection, runSelection, selectionError, type LongAction } from "./selection";
import "./selection.css";

type Props = {
  at: DriveAt;
  loaded: DriveItem[];
  total?: number;
  label: string;
  narrowOnly?: boolean;
  close: () => void;
  pick: (items: DriveItem[], all: boolean) => void;
  reset: () => void;
};
const count = (n: number) => n.toLocaleString();
const names: Record<LongAction, string> = { star: "Add to starred", unstar: "Remove from starred", trash: "Move to trash", restore: "Restore" };

export function SelectionReview({ at, loaded, total, label, narrowOnly, close, pick, reset }: Props) {
  const client = useClient(),
    { commands } = useOrganizer();
  // Capture the listing the person actually saw. A reload cannot quietly
  // move a row from one of the two choices into the other.
  const [scope] = useState(() => ({ at, loaded, total, label }));
  const plan = useRef<string | undefined>(undefined);
  const live = useRef(true);
  const stop = useRef(false);
  const [set, save] = useState<FilesSelection>();
  const [page, turn] = useState(0);
  const [rows, show] = useState<DriveItem[]>([]);
  const [excluded, omit] = useState(new Set<string>());
  const [busy, working] = useState("");
  const [progress, step] = useState(0);
  const [error, report] = useState("");
  const [action, choose] = useState<LongAction>();
  const top = useRef<HTMLDivElement>(null);
  const discard = (id: string) => void client.drive({ selection: { op: "discard", id } }).catch(() => {});
  const release = () => {
    if (plan.current) discard(plan.current);
    plan.current = undefined;
  };
  const releaseOnClose = useEffectEvent(release);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      stop.current = true;
      releaseOnClose();
    };
  }, []);
  useEffect(() => {
    if (top.current) top.current.scrollTop = 0;
  }, [page]);
  const selected = (set?.total ?? 0) - excluded.size;
  const many = selected > materializeLimit;
  const flip = (id: string) => {
    const next = new Set(excluded);
    if (!next.delete(id)) {
      if (next.size >= 5000) {
        report("You can exclude up to 5,000 items. Narrow the filters to leave more out.");
        return;
      }
      next.add(id);
    }
    report("");
    omit(next);
  };
  const during = async (title: string, work: () => Promise<void>) => {
    if (busy) return;
    stop.current = false;
    working(title);
    report("");
    step(0);
    try {
      await work();
    } catch (e) {
      if (live.current) report(selectionError(e));
    } finally {
      if (live.current) working("");
    }
  };
  const review = () =>
    during("Checking matches", async () => {
      release();
      save(undefined);
      show([]);
      turn(0);
      omit(new Set());
      choose(undefined);
      const result = await client.drive({ ...scope.at, selection: { op: "start" } });
      const next = result.selection;
      if (!next) throw new ClientError("unavailable");
      if (!live.current) {
        discard(next.id);
        return;
      }
      plan.current = next.id;
      if (next.total < 1) throw new ClientError("conflict");
      const first = await readSelection(client, next, 0);
      if (!live.current) return;
      save(next);
      show(first);
    });
  const go = (n: number) =>
    during("Checking access", async () => {
      if (!set || n < 0 || n >= set.pages) return;
      const items = await readSelection(client, set, n);
      if (live.current) {
        turn(n);
        show(items);
      }
    });
  const confirm = () =>
    during("Verifying selection", async () => {
      if (!set || !selected) return;
      const { selection: fixed } = await client.drive({ selection: { op: "confirm", id: set.id, exclude: [...excluded], count: selected } });
      if (!live.current) return;
      if (!fixed?.confirmed || fixed.id !== set.id || countOf(fixed) !== selected) throw new ClientError("conflict");
      save(fixed);
      if (many) return;
      const items = await collectSelection(client, fixed, () => live.current && !stop.current, step);
      if (live.current && items) pick(items, true);
    });
  const apply = (op: LongAction) =>
    during("Applying to selected items", async () => {
      if (!set?.confirmed) return;
      const outcome = await runSelection(client, set, op, () => live.current && !stop.current, step);
      commands.setStatus({
        text:
          (outcome.stopped ? "Stopped. " : "") +
          count(outcome.applied) +
          " updated" +
          (outcome.skipped ? " · " + count(outcome.skipped) + " skipped" : ""),
        undo: outcome.undo,
      });
      if (outcome.error) commands.setError(outcome.error);
      if (live.current) {
        reset();
        close();
      }
      commands.refresh();
    });
  const initial = !set && !busy && !error;
  const actions = set?.confirmed && many;
  const end = () => {
    stop.current = true;
    close();
  };
  const preview = rows.length > 0 && set && !set.confirmed;
  return (
    <Modal
      open
      title={actions ? "Selection actions" : "Select items"}
      onClose={end}
      wide={!!preview}
      footer={
        <>
          <Button onClick={end} variant="ghost">
            {busy && actions ? "Stop after this group" : "Cancel"}
          </Button>
          {initial && <Button onClick={() => pick(scope.loaded, false)}>Select {count(scope.loaded.length)} loaded</Button>}
          {initial && (
            <Button variant="primary" onClick={review}>
              Review all matches
            </Button>
          )}
          {!!error && !busy && <Button onClick={review}>Check again</Button>}
          {preview && (
            <Button variant="primary" loading={!!busy} disabled={!!busy || !selected || (many && narrowOnly)} onClick={confirm}>
              Select {count(selected)}
            </Button>
          )}
          {actions && action && (
            <Button variant={action === "trash" ? "danger" : "primary"} loading={!!busy} disabled={!!busy} onClick={() => apply(action)}>
              {names[action]} · {count(selected)}
            </Button>
          )}
        </>
      }
    >
      <section className="files-select-review">
        <p className="files-select-scope" dir="auto">
          {scope.label}
        </p>
        {initial && (
          <>
            <h3>
              {count(scope.loaded.length)} loaded {scope.total != null ? "of " + count(scope.total) + " matches" : ""}
            </h3>
            <p>
              Choose just the loaded items or review every match across all pages. You can uncheck individual files and folders before
              confirming.
            </p>
          </>
        )}
        {preview && (
          <>
            <div className="files-select-title">
              <h3 aria-live="polite">
                {count(selected)} of {count(set.total)} selected
              </h3>
              {!!excluded.size && (
                <InlineAction
                  type="button"
                  className="files-link"
                  disabled={!!busy}
                  onClick={() => {
                    report("");
                    omit(new Set());
                  }}
                >
                  Include all
                </InlineAction>
              )}
            </div>
            <p>
              All matches include {count(set.files)} {set.files === 1 ? "file" : "files"} ({displayBytes(set.bytes)}) and {count(set.folders)}{" "}
              {set.folders === 1 ? "folder" : "folders"}.{set.folders > 0 ? " Folder actions can include everything inside." : ""} Later
              additions stay out.
            </p>
            {scope.total != null && scope.total !== set.total && (
              <p role="status">The count changed from {count(scope.total)} while you were browsing.</p>
            )}
            {many && (
              <p>
                {narrowOnly
                  ? "Narrow the results to 2,000 or fewer to choose individual files."
                  : "For more than 2,000 items, Files offers " +
                    (set.trash ? "Restore" : "Star, Unstar and Move to trash") +
                    " in groups. Narrow the selection for other actions."}
              </p>
            )}
            <div className="files-select-list" ref={top} aria-label="Matching items" role="group" aria-busy={!!busy}>
              {rows.map((item) => (
                <CheckField key={item.id} checked={!excluded.has(item.id)}
                    disabled={!!busy}
                    onChange={() => flip(item.id)}
                    aria-label={"Include " + item.name} label={<><SymbolIcon name={item.kind === "folder" ? "folder" : "file"} size={17} />
                  <span>
                    <strong dir="auto" title={item.name}>
                      {item.name}
                    </strong>
                    <small dir="auto">
                      {item.restrictedParent ? "Shared item" : (item.parentName ?? format(item).label)}
                      {item.readOnly ? " · View only" : ""}
                    </small>
                  </span>
                  {item.sizeBytes != null && <small>{displayBytes(item.sizeBytes)}</small>}</>} />
              ))}
            </div>
            <div className="files-select-pager">
              <Button size="sm" onClick={() => go(page - 1)} disabled={!!busy || page === 0}>
                Previous
              </Button>
              <Select aria-label="Selection page" value={page} disabled={!!busy} onValueChange={(nextValue) => go(Number(nextValue))}>
                {Array.from({ length: set.pages }, (_, n) => (
                  <option key={n} value={n}>
                    Page {count(n + 1)} of {count(set.pages)}
                  </option>
                ))}
              </Select>
              <Button size="sm" onClick={() => go(page + 1)} disabled={!!busy || page + 1 >= set.pages}>
                Next
              </Button>
            </div>
          </>
        )}
        {actions && (
          <>
            <h3>
              {count(selected)} selected · {count(excluded.size)} excluded
            </h3>
            <p>
              Keep this tab open. Files rechecks access before each group and stops if a selected item changes. Completed groups stay updated if
              you stop.
            </p>
            <div className="files-select-actions">
              {(set.trash ? (["restore"] as const) : (["star", "unstar", "trash"] as const)).map((op) => (
                <Button disabled={!!busy} key={op} aria-pressed={action === op} onClick={() => choose(op)}>
                  {names[op]}
                </Button>
              ))}
            </div>
            {action === "trash" && (
              <p>Trashed folders include their contents. People with shared access can lose it. Trash is emptied after 30 days.</p>
            )}
          </>
        )}
        {!!busy && (
          <div role="status">
            {busy}…{" "}
            {set && progress > 0 && (
              <>
                <progress value={progress} max={set.pages} /> {progress} of {set.pages} groups
              </>
            )}
          </div>
        )}
        {!!error && <p role="alert">{error}</p>}
        {set && (
          <small>
            Available until {new Date(set.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} in this session.
          </small>
        )}
      </section>
    </Modal>
  );
}
