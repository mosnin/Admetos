import { Cloud as JigCloud, Folder as JigFolder, RefreshCw as JigRefreshCw } from "@orbit/core/icons";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import type { FolderPair, FolderPeers, SyncGuard } from "@admetos/contracts";
import { useClient } from "../../../lib/data";
import type { DriveSpaceChoice } from "../../../client/types";
import { useShell } from "../../../shell";
import { Button, CheckField, Input, Modal, Select } from "../../../components/ui";
import { supported, pickFolder } from "./disk";
import { parseExclusions, type Mode, type Movement } from "./plan";
import { apply, compare, describeFailure, incident, type Comparison, type Run, type Progress } from "./runner";
import { Review, calculate } from "./review";
import "./sync.css";
type Props = { root: string; name: string; space: DriveSpaceChoice; close: () => void; recover: (ids: string[]) => void; refresh: () => void };
const since = (at: string) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
type Phase = "link" | "scan" | "decide" | "review" | "apply" | "done";
export default function FolderSync({ root, name, space, close, recover, refresh }: Props) {
  const client = useClient(),
    { viewer } = useShell();
  const [actor] = useState(() => ({ workspace: viewer?.workspace.id ?? "", person: viewer?.person.id ?? "" }));
  const [peers, list] = useState<FolderPeers>(),
    [pair, connect] = useState<FolderPair>(),
    [label, title] = useState("This computer");
  const [disk, select] = useState<FileSystemDirectoryHandle>(),
    [mode, send] = useState<Mode>("both"),
    [rules, exclude] = useState("");
  const [monitor, watch] = useState(false),
    [manual, requireReview] = useState(false),
    [remove, ask] = useState(false);
  const [phase, display] = useState<Phase>("link"),
    [report, show] = useState<Comparison>(),
    [progress, update] = useState<Progress>();
  const [choices, choose] = useState(new Map<string, Movement>()),
    [confirmed, consent] = useState(false);
  const [busy, wait] = useState(false),
    [message, tell] = useState(""),
    [error, fail] = useState("");
  const [pausing, pauseRequested] = useState(false);
  const [suffix, stamp] = useState("");
  const active = useRef<AbortController | null>(null),
    live = useRef(true),
    paused = useRef(false);
  const isCurrent = actor.person === viewer?.person.id && actor.workspace === viewer.workspace.id;
  const running = phase === "apply" || phase === "scan";
  const stopped = pair && pair.state !== "active";
  const alert = pair?.state === "alert";
  const available = supported();
  const scope =
    space === "private" ? "Private folder" : space === "workspace" ? (viewer?.workspace.personal ? "My files" : "Workspace") : "Team folder";
  const audience = scope + " · People with folder access can open new uploads.";
  const reset = () => {
    display("link");
    show(undefined);
    update(undefined);
    fail("");
    tell("");
    consent(false);
    choose(new Map());
    ask(false);
    requireReview(false);
  };
  const guard = (p: FolderPair): SyncGuard => ({ actor, root, pair: p.id, revision: p.revision });
  function replace(next: FolderPair) {
    connect(next);
    list((old) => old && { ...old, pairs: [next, ...old.pairs.filter((p) => p.id !== next.id)] });
  }
  async function load() {
    wait(true);
    fail("");
    try {
      const data = await client.files({ op: "syncPairs", actor, root });
      list(data);
      connect(data.pairs[0]);
      if (!data.writable) send("receive");
    } catch (e) {
      fail(describeFailure(e));
    } finally {
      wait(false);
    }
  }
  const loadPairs = useEffectEvent(load);
  const dismiss = useEffectEvent(close);
  const refreshDisk = useEffectEvent(() => scan(true));
  useEffect(() => {
    live.current = true;
    let mounted = true;
    void Promise.resolve().then(() => { if (mounted) void loadPairs(); });
    const release = () => {
      mounted = false;
      live.current = false;
      active.current?.abort();
      active.current = null;
    };
    const end = () => {
      release();
      dismiss();
    };
    window.addEventListener("pagehide", end);
    window.addEventListener("admetos:signout", end);
    const warn = (event: BeforeUnloadEvent) => {
      if (active.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      release();
      window.removeEventListener("pagehide", end);
      window.removeEventListener("admetos:signout", end);
      window.removeEventListener("beforeunload", warn);
    };
  }, []);
  useEffect(() => {
    if (!isCurrent) dismiss();
  }, [isCurrent]);
  useEffect(() => {
    if (!monitor || !disk || stopped || busy || phase !== "done") return;
    const timer = setInterval(() => {
      if (!document.hidden && navigator.onLine && !active.current) void refreshDisk();
    }, 60000);
    return () => clearInterval(timer);
  }, [monitor, disk, phase, stopped, busy, pair?.revision]);
  async function pick() {
    if (!available || busy) return;
    try {
      const dir = await pickFolder(mode === "backup");
      if (live.current) {
        reset();
        select(dir);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") fail(describeFailure(e));
    }
  }
  const createRun = (p: FolderPair, controller: AbortController): Run => ({
    client,
    guard: guard(p),
    space,
    disk: disk!,
    mode,
    rules: parseExclusions(rules),
    signal: controller.signal,
    tell,
  });
  async function scan(passive = false) {
    if (!disk || !isCurrent || active.current || busy || stopped || !peers) return;
    const job = new AbortController();
    active.current = job;
    paused.current = false;
    pauseRequested(false);
    reset();
    wait(true);
    display("scan");
    try {
      parseExclusions(rules);
      const current = pair ?? (await client.files({ op: "pairFolder", root, actor, label: label.trim() }));
      replace(current);
      job.signal.throwIfAborted();
      const result = await compare(createRun(current, job));
      job.signal.throwIfAborted();
      if (result.reason) {
        const res = await client.files({ op: "syncState", ...guard(current), change: "alert", reason: incident(result) });
        if (res.current) replace(res.current);
        watch(false);
        requireReview(true);
      }
      if (passive && !result.reason && result.rows.every((r) => r.kind === "same")) {
        display("done");
        tell("No changes found. Watching while this window is visible.");
        return;
      }
      stamp(new Date().toISOString().slice(0, 10) + "-" + crypto.randomUUID().slice(0, 6));
      show(result);
      display("decide");
      tell("");
    } catch (e) {
      display("link");
      if (!paused.current) fail(describeFailure(e));
    } finally {
      active.current = null;
      wait(false);
    }
  }
  async function change(action: "pause" | "resume" | "forget") {
    if (!pair) return;
    if (action === "pause") {
      paused.current = true;
      pauseRequested(true);
      active.current?.abort();
      watch(false);
    }
    wait(true);
    fail("");
    tell("");
    try {
      const result = await client.files({ op: "syncState", ...guard(pair), change: action });
      if (action === "forget") {
        select(undefined);
        reset();
        await load();
        tell("Pairing removed. Both folders are unchanged.");
        return;
      }
      if (result.current) replace(result.current);
      if (action === "resume" && alert && report) {
        requireReview(true);
        choose(new Map());
        display("decide");
      } else {
        display("link");
        show(undefined);
        consent(false);
      }
      tell(action === "pause" ? "Sync paused. Completed files are still available." : "Sync resumed. New transfers need your review.");
    } catch (e) {
      fail(describeFailure(e));
    } finally {
      wait(false);
    }
  }
  async function save() {
    if (
      !disk ||
      !pair ||
      stopped ||
      !report ||
      !isCurrent ||
      active.current ||
      busy ||
      (choices.size && !confirmed) ||
      calculate(report, choices).blocked
    )
      return;
    const job = new AbortController();
    active.current = job;
    paused.current = false;
    pauseRequested(false);
    wait(true);
    fail("");
    tell("");
    display("apply");
    try {
      const run = createRun(pair, job);
      const work = () => apply(run, report, choices, suffix, update);
      const result = navigator.locks ? await navigator.locks.request("files-sync-" + pair.id, { signal: job.signal }, work) : await work();
      replace(result.completed);
      display("done");
      show(undefined);
      update(result.progress);
      consent(false);
      tell(choices.size ? "Selected changes synced." : "Matching versions recorded.");
    } catch (e) {
      display("link");
      show(undefined);
      consent(false);
      watch(false);
      if (!paused.current) fail(describeFailure(e));
    } finally {
      active.current = null;
      wait(false);
      refresh();
    }
  }
  if (!isCurrent) return null;
  const choicesReady = report && calculate(report, choices);
  const recordOnly = !!report && !choices.size && report.rows.some((r) => r.kind === "same" && r.remote && !r.remote.folder);
  const go = (s: Phase) => {
    display(s);
    consent(false);
    fail("");
    tell("");
  };
  const recoverable = report?.rows.flatMap((r) => (r.remote && !r.remote.folder && r.kind !== "same" ? [r.remote.id] : [])) ?? [];
  return (
    <Modal
      open
      wide
      title="Folder sync"
      onClose={close}
      footer={
        <div className="sync-actions sync-footer">
          {running && pair ? (
            <Button disabled={pausing} onClick={() => void change("pause")}>
              Pause sync
            </Button>
          ) : (
            <Button onClick={close}>{phase === "done" ? "Done" : "Close"}</Button>
          )}
          {available && peers && !running && !stopped && (
            <>
              {phase === "link" && (
                <Button variant="primary" disabled={busy || !disk || (!pair && label.trim().length < 2)} onClick={() => void scan()}>
                  Compare folders
                </Button>
              )}
              {phase === "decide" && (
                <>
                  <Button onClick={reset}>Back</Button>
                  {recordOnly ? (
                    <Button disabled={busy} onClick={() => void save()}>
                      Remember matches
                    </Button>
                  ) : (
                    <Button variant="primary" disabled={busy || !choices.size || choicesReady?.blocked} onClick={() => go("review")}>
                      Review changes
                    </Button>
                  )}
                </>
              )}
              {phase === "review" && (
                <>
                  <Button onClick={() => go("decide")}>Back</Button>
                  <Button variant="primary" disabled={!confirmed || busy || choicesReady?.blocked} onClick={() => void save()}>
                    Sync selected
                  </Button>
                </>
              )}
              {phase === "done" && (
                <>
                  <Button onClick={reset}>Settings</Button>
                  <Button variant="primary" onClick={() => void scan()}>
                    Compare again
                  </Button>
                </>
              )}
            </>
          )}
          {stopped && !running && (
            <Button loading={busy} variant="primary" onClick={() => void change("resume")}>
              {alert ? "Resume for manual review" : "Resume sync"}
            </Button>
          )}
        </div>
      }
    >
      <div className="files-sync files-form-stack">
        <div className="sync-pair">
          <div>
            <JigFolder aria-hidden />
            <div>
              <b>{peers?.name ?? name}</b>
              <p>
                {scope} · {viewer?.workspace.name}
              </p>
            </div>
          </div>
          <JigRefreshCw aria-hidden size={19} />
          <div>
            <JigCloud aria-hidden />
            <div>
              <b>{disk?.name ?? "This device"}</b>
              <p>{pair?.label ?? "New pairing"}</p>
            </div>
          </div>
        </div>
        {message && <p role="status">{message}</p>}
        {error && (
          <div className="sync-alert">
            <p role="alert">{error}</p>
            <Button
              size="sm"
              onClick={() => {
                reset();
                void load();
              }}
            >
              Refresh access
            </Button>
          </div>
        )}
        {busy && !running && !peers && <p role="status">Checking folder access…</p>}
        {!available ? (
          <div>
            <h3>Folder access is unavailable in this browser</h3>
            <p>Use a supported desktop browser to choose a local folder. To copy once, use Upload folder or Download as ZIP.</p>
          </div>
        ) : (
          <>
            {alert && (
              <section className="sync-alert" role="alert">
                <h3>Sync paused for unusual activity</h3>
                <p>
                  {report?.reason ??
                    (pair.reason === "unusual"
                      ? "Suspicious file changes"
                      : pair.reason === "missing"
                        ? "Many files are missing"
                        : "Many files changed together")}
                  . Check the device before resuming. No changes were sent by this comparison.
                </p>
                <p>Use file recovery to restore earlier cloud versions. No local file will be deleted.</p>
                <Button
                  size="sm"
                  onClick={() => {
                    close();
                    recover(recoverable.length <= 100 ? recoverable : []);
                  }}
                >
                  Open file recovery
                </Button>
              </section>
            )}
            {pair?.state === "paused" && <p>Sync is paused for this folder pair. Resume to check for changes.</p>}
            {phase === "link" && peers && (
              <>
                {peers.pairs.length > 0 && (
                  <label>
                    Pairing
                    <Select
                      value={pair?.id ?? ""}
                      disabled={busy}
                      onValueChange={(nextValue) => {
                        reset();
                        select(undefined);
                        connect(peers.pairs.find((p) => p.id === nextValue));
                        title("");
                      }}
                    >
                      {peers.pairs.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label} · {p.state === "active" ? "Ready" : p.state === "alert" ? "Check activity" : "Paused"}
                        </option>
                      ))}
                      <option value="">New pairing</option>
                    </Select>
                  </label>
                )}
                {pair ? (
                  <div className="sync-actions">
                    <p>{pair.lastRun ? "Last sync " + since(pair.lastRun) : "No completed sync yet"}</p>
                    {!stopped && (
                      <Button size="sm" disabled={busy} onClick={() => void change("pause")}>
                        Pause sync
                      </Button>
                    )}
                    <Button size="sm" disabled={busy} onClick={() => (remove ? void change("forget") : ask(true))}>
                      {remove ? "Confirm disconnect" : "Disconnect"}
                    </Button>
                    {remove && (
                      <Button size="sm" onClick={() => ask(false)}>
                        Cancel
                      </Button>
                    )}
                  </div>
                ) : (
                  <label>
                    Pairing name
                    <Input value={label} maxLength={48} onChange={(e) => title(e.target.value)} placeholder="Studio laptop" />
                  </label>
                )}
                {!stopped && (
                  <>
                    <label>
                      Direction
                      <Select
                        value={mode}
                        onValueChange={(nextValue) => {
                          send(nextValue as Mode);
                          select(undefined);
                        }}
                        disabled={busy}
                      >
                        {peers.writable && <option value="both">Two-way sync</option>}
                        {peers.writable && <option value="backup">Back up to Files</option>}
                        <option value="receive">Download to this device</option>
                      </Select>
                    </label>
                    <label>
                      Exclude names or file types
                      <Input value={rules} onChange={(e) => exclude(e.target.value)} maxLength={480} placeholder="Temporary, *.zip" />
                    </label>
                    <p>
                      Up to 2,000 items and 8 GiB per folder. Sync skips hidden files, common secrets, system folders and launchers. Check the
                      list before sending files.
                    </p>
                    <Button onClick={() => void pick()} disabled={busy}>
                      {disk ? "Choose a different folder" : "Choose device folder"}
                    </Button>
                    {pair && <p>Choose the same folder as before, or start a new pairing. Your browser asks for access when needed.</p>}
                    <CheckField checked={monitor} onChange={(e) => watch(e.target.checked)} label="After sync, check for changes every minute while this window is visible" />
                    <p>
                      Every transfer needs your review. Closing releases folder access in Files. Copies saved on your computer remain after
                      sign-out. Files remembers matched cloud versions for 90 days after use.
                    </p>
                  </>
                )}
              </>
            )}
            {running && (
              <>
                <progress aria-label="Sync progress" max={choices.size || 1} value={phase === "scan" ? undefined : (progress?.completed ?? 0)} />
                <p>
                  {phase === "scan"
                    ? "Comparing folders. No files have been written."
                    : (progress?.completed ?? 0) + " of " + choices.size + " changes complete."}
                </p>
              </>
            )}
            {report && !running && (
              <Review
                key={phase}
                data={report}
                choices={choices}
                set={choose}
                manual={manual}
                now={suffix}
                review={phase === "review"}
                confirm={confirmed}
                check={consent}
                audience={audience}
              />
            )}
            {progress && !running && (
              <div className="sync-receipt">
                <strong>
                  {progress.up} uploaded · {progress.down} downloaded
                </strong>
                {progress.backups > 0 && (
                  <p>
                    {progress.backups} earlier copies kept on this device. Check Admetos recovery / {suffix} or the matching device copy.
                  </p>
                )}
                {error && progress.current && <p>Stopped on {progress.current}. Check both folders and compare again before retrying.</p>}
              </div>
            )}
            {phase === "done" && monitor && <p>Checking for new changes while this window stays open. You’ll review them before syncing.</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
