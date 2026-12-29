import { useEffect, useMemo, useRef, useState } from "react";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { Button, Input, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { type OfflineFiles, type OfflineState, offlineLimits } from "../../lib/offline-files";
import {
  fittingChoices,
  offlineChoices,
  offlineSpace,
  reviewOffline,
  type OfflinePlan,
  type OfflineProgress,
} from "../../lib/offline-plan";
import { designType, displayBytes, format, limits } from "./formats";
import { prepareOffline } from "./offline-edit";
import { SymbolIcon } from "./symbol";

type Props = {
  manager: OfflineFiles;
  status: OfflineState;
  selection: DriveItem[];
  workspace: string;
  close: () => void;
  view: () => void;
};
type Run = { ids: string[]; stopped?: boolean; active?: string; errors: Map<string, string> };
function label(count: number, noun: string) {
  return count + " " + noun + (count === 1 ? "" : "s");
}
function failure(error: unknown) {
  if (error instanceof ClientError)
    return error.code === "unavailable" || error.code === "offline" ? "Check your connection" : "Check access to this file";
  return error instanceof Error &&
    error.name === "Error" &&
    /^(?:This file changed|The offline selection changed|The transfer was incomplete|Save or discard|Remove an offline copy)/.test(
      error.message,
    )
    ? error.message
    : "Couldn’t prepare this file";
}
function hint(item: DriveItem) {
  const reader = format(item).reader;
  return item.mediaType === designType || reader === "download" || (item.sizeBytes ?? 0) > (limits[reader] ?? Infinity) ? "Download only" : null;
}

export function OfflineBatch({ manager, status, selection, workspace, close, view }: Props) {
  const client = useClient();
  const [plan, show] = useState<OfflinePlan>();
  const [finding, update] = useState<OfflineProgress>();
  const [error, fail] = useState(false);
  const [tick, retry] = useState(0);
  const [selected, select] = useState<Set<string>>(new Set());
  const [query, type] = useState("");
  const [run, setRun] = useState<Run>();
  const [shown, more] = useState(40);
  const [stopping, stop] = useState(false);
  const transfer = useRef<AbortController | undefined>(undefined);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      transfer.current?.abort();
    };
  }, []);
  useEffect(() => {
    const check = new AbortController();
    show(undefined);
    fail(false);
    setRun(undefined);
    update(undefined);
    type("");
    more(40);
    void reviewOffline(client, manager.actor, selection, check.signal, update).then(
      (result) => {
        if (check.signal.aborted) return;
        const state = manager.snapshot(),
          choices = offlineChoices(result, state),
          fits = fittingChoices(state, choices);
        // A partial set needs explicit selection. Never choose the first
        // files in a large library on the user's behalf.
        select(!result.partial && !result.skipped && fits.size === choices.filter((c) => !c.reason).length ? fits : new Set());
        show(result);
      },
      () => {
        if (!check.signal.aborted) fail(true);
      },
    );
    return () => check.abort();
  }, [client, manager, selection, tick]);
  const rows = useMemo(() => (plan ? offlineChoices(plan, status) : []), [plan, status]);
  const available = rows.filter((r) => !r.reason);
  const chosen = available.filter((r) => selected.has(r.item.id)).map((r) => r.item);
  const measure = offlineSpace(status, chosen);
  const matches = query.trim().toLowerCase();
  const visible = rows.filter((r) => !matches || (r.path + " / " + r.item.name).toLowerCase().includes(matches));
  const matching = new Set(visible.map((r) => r.item.id));
  const hidden = chosen.filter((item) => !matching.has(item.id));
  const fit = fittingChoices(status, visible, hidden);
  const ongoing = !!run?.active;
  const busy = ongoing || !!status.pending;
  const locked = status.locked || !status.online;
  const ready = run ? status.entries.filter((f) => run.ids.includes(f.item.id)).length : 0;
  const tried = ready + (run?.errors.size ?? 0);
  function toggle(id: string) {
    select((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  async function save() {
    if (transfer.current || busy || !chosen.length || !measure.fits || locked) return;
    const controller = new AbortController();
    transfer.current = controller;
    const ids = chosen.map((i) => i.id),
      errors = new Map<string, string>();
    const signal = controller.signal;
    type("");
    stop(false);
    try {
      for (const item of chosen) {
        if (signal.aborted || !live.current || !manager.snapshot().online || manager.snapshot().locked) break;
        setRun({ ids, active: item.id, errors: new Map(errors) });
        try {
          await manager.keep(item, (writable) => prepareOffline(manager, item, writable), signal);
        } catch (e) {
          if (signal.aborted || !live.current) break;
          errors.set(item.id, failure(e));
          if (e instanceof ClientError && ["unauthenticated", "unavailable", "offline"].includes(e.code)) break;
        }
      }
    } finally {
      transfer.current = undefined;
      if (live.current) {
        stop(false);
        const stored = new Set(manager.snapshot().entries.map((f) => f.item.id));
        setRun({ ids, errors, stopped: signal.aborted || ids.some((id) => !errors.has(id) && !stored.has(id)) });
      }
    }
  }
  const cancel = () => {
    stop(true);
    transfer.current?.abort();
  };
  const leave = () => {
    transfer.current?.abort();
    close();
  };
  const active = rows.find((r) => r.item.id === run?.active);
  return (
    <Modal
      open
      wide
      title={run ? (ongoing ? "Preparing offline files" : "Offline results") : "Prepare offline files"}
      onClose={leave}
      footer={
        ongoing ? (
          <Button disabled={stopping} onClick={cancel}>
            {stopping ? "Stopping…" : "Stop"}
          </Button>
        ) : run ? (
          <>
            <Button onClick={close}>Done</Button>
            {(run.errors.size > 0 || run.stopped) && (
              <Button disabled={locked || busy} onClick={() => retry((t) => t + 1)}>
                Review again
              </Button>
            )}
            <Button variant="primary" onClick={view}>
              Open offline files
            </Button>
          </>
        ) : (
          <>
            <Button onClick={close}>Cancel</Button>
            {error ? (
              <Button onClick={() => retry((t) => t + 1)}>Check again</Button>
            ) : (
              <Button variant="primary" disabled={busy || !chosen.length || !measure.fits || locked} onClick={() => void save()}>
                Save in this tab
              </Button>
            )}
          </>
        )
      }
    >
      <div className="files-offline-info files-offline-batch">
        <p>
          <bdi>{workspace}</bdi> · Encrypted for up to 8 hours. Cleared on reload, tab close, sign-out or account change.
        </p>
        {locked && (
          <div>
            <p role="alert">{status.locked ? "Confirm access to continue." : "Reconnect to prepare more files."}</p>
            {status.locked && status.online && !busy && (
              <Button size="sm" onClick={() => void manager.verify()}>
                Check access again
              </Button>
            )}
          </div>
        )}
        {error ? (
          <p role="alert">Couldn’t review these folders. Check your account, access and connection.</p>
        ) : !plan ? (
          <p role="status">Checking folders and access… {finding && label(finding.files, "file") + " found"}</p>
        ) : run ? (
          <>
            <div className="files-offline-meter" role="status">
              <strong>
                {run.stopped ? "Stopped · " : ""}
                {ready} of {run.ids.length} ready{run.errors.size ? " · " + run.errors.size + " failed" : ""}
              </strong>
              {ongoing && <progress value={tried} max={run.ids.length} aria-label="Offline preparation" />}
              {active && (
                <span>
                  Preparing <bdi>{active.item.name}</bdi>
                </span>
              )}
            </div>
            {!status.locked && (
              <ul aria-label="Offline results" tabIndex={0} className="files-offline-choices">
                {rows
                  .filter((r) => run.ids.includes(r.item.id))
                  .map(({ item }) => {
                    const kept = status.entries.find((e) => e.item.id === item.id);
                    return (
                      <li key={item.id}>
                        <div>
                          <SymbolIcon name={kept ? "check" : "file"} size={17} />
                          <span>
                            <strong>
                              <bdi>{item.name}</bdi>
                            </strong>
                            <small>
                              {kept
                                ? "Ready · v" + kept.version + " · " + displayBytes(kept.size)
                                : (run.errors.get(item.id) ?? (run.active === item.id ? "Preparing…" : ongoing ? "Waiting" : "Not saved"))}
                            </small>
                          </span>
                        </div>
                      </li>
                    );
                  })}
              </ul>
            )}
            <p>
              {displayBytes(status.bytes)} of {displayBytes(offlineLimits.total)} used in this tab. The originals are unchanged.
            </p>
          </>
        ) : (
          <>
            <div className="files-offline-meter">
              <strong role="status">
                {chosen.length} selected · {displayBytes(measure.bytes)} to add
                {!!hidden.length && " · " + hidden.length + " outside search"}
              </strong>
              <progress
                aria-label="Projected offline space"
                value={Math.min(measure.total, offlineLimits.total)}
                max={offlineLimits.total}
              />
              <span>
                {label(measure.count, "file")} of {offlineLimits.items} · {displayBytes(measure.total)} of{" "}
                {displayBytes(offlineLimits.total)} including existing copies and edits
              </span>
            </div>
            {!measure.fits && <p role="alert">This selection won’t fit. Choose fewer files or remove offline copies.</p>}
            {plan.partial && <p role="alert">Only part of this selection was checked. Open smaller folders to see the rest.</p>}
            <p>
              {label(rows.length, "file")} found{plan.folders ? " · " + label(plan.folders, "folder") : ""}
              {!!plan.skipped && " · " + label(plan.skipped, "folder") + " skipped"}
              {!!plan.folders && " · One-time copy"}
            </p>
            {!status.locked && !!rows.length && (
              <>
                <div className="files-batch-tools">
                  {rows.length > 10 && (
                    <Input
                      type="search"
                      placeholder="Find a file"
                      aria-label="Find files for offline use"
                      value={query}
                      onChange={(e) => {
                        type(e.target.value);
                        more(40);
                      }}
                    />
                  )}
                  <Button
                    disabled={fit.size <= hidden.length || busy}
                    size="sm"
                    aria-label={matches ? "Select what fits in search results" : undefined}
                    onClick={() => select(fit)}
                  >
                    Select what fits
                  </Button>
                  <Button
                    disabled={chosen.length <= hidden.length || busy}
                    size="sm"
                    onClick={() => select(new Set(hidden.map((item) => item.id)))}
                  >
                    {matches ? "Clear matches" : "Clear"}
                  </Button>
                </div>
                <ul
                  className="files-offline-choices"
                  tabIndex={visible.slice(0, shown).some((r) => !r.reason) ? undefined : 0}
                  aria-label="Files for offline use"
                >
                  {visible.slice(0, shown).map(({ item, path, reason }) => (
                    <li key={item.id}>
                      <label>
                        <input
                          type="checkbox"
                          aria-label={"Prepare " + item.name}
                          checked={!reason && selected.has(item.id)}
                          disabled={busy || !!reason}
                          onChange={() => toggle(item.id)}
                        />
                        <span>
                          <strong>
                            <bdi>{item.name}</bdi>
                          </strong>
                          <small>
                            {path && (
                              <>
                                <bdi>{path}</bdi> ·{" "}
                              </>
                            )}
                            {item.sizeBytes != null && displayBytes(item.sizeBytes)}
                            {reason ? " · " + reason : hint(item) ? " · Download only" : ""}
                          </small>
                        </span>
                      </label>
                    </li>
                  ))}
                  {!visible.length && (
                    <li>
                      <p>No matching files.</p>
                    </li>
                  )}
                  {visible.length > shown && (
                    <li>
                      <Button size="sm" onClick={() => more((n) => n + 40)}>
                        Show more ({visible.length - shown})
                      </Button>
                    </li>
                  )}
                </ul>
              </>
            )}
            {!available.length && <p>No new files to prepare. Open Offline to manage your saved copies.</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
