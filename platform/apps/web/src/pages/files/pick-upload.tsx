import { Check as JigCheck, Lock as JigLock, Upload as JigUpload } from "@orbit/core/icons";
import { rootName, personalAudience } from "../../lib/files-destination";
import { useEffect, useRef, useState, useSyncExternalStore, useEffectEvent } from "react";
import type { DriveItem } from "../../client/types";
import { type TransferQueue, useTransferQueue } from "../../components/file-transfers";
import { Button, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { displayBytes } from "../../lib/file-format";
import { useShell } from "../../lib/shell-context";
import { currentUploads, type PickerAccount, type FileFilter, privatePlan, readPickerDrop, selectionError } from "./picker-plan";
import { dollars } from "./pricing";
import { audienceCount } from "./save-audience";
import { useDevicePaste, usePastedSelection } from "./paste-files";
import type { SourceFile } from "../../lib/file-drop";

type Props = {
  slots: number;
  accept?: FileFilter;
  onUse: (items: DriveItem[], skipped: number) => void;
};
type Session = Props & { queue: TransferQueue; actor: PickerAccount; workspace: string };
type Step = { pasted: SourceFile[] } | { files: File[] } | { keys: string[] };
type Plan = Awaited<ReturnType<typeof privatePlan>>;

export function PickUpload(props: Props) {
  const queue = useTransferQueue(),
    { viewer } = useShell();
  if (!queue || !viewer) return null;
  const actor = { workspace: viewer.workspace.id, person: viewer.person.id, personal: viewer.workspace.personal };
  return <PickerSession key={JSON.stringify(actor)} {...props} actor={actor} workspace={viewer.workspace.name} queue={queue} />;
}

function PickerSession(props: Session) {
  const { slots, accept } = props;
  const [step, show] = useState<Step>();
  const [error, fail] = useState(""),
    [drag, highlight] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const stage = (files: File[]) => {
    if (!files.length) return;
    if (!slots || files.length > 50) {
      fail(slots ? "Choose 50 or fewer files to review at once." : "Remove a selection to add another file.");
      return;
    }
    fail("");
    show({ files });
  };
  useDevicePaste(
    !step && slots > 0,
    (pasted) => {
      if (pasted.length > 50) {
        fail("Paste 50 or fewer files to review at once.");
        return;
      }
      fail("");
      show({ pasted });
    },
    fail,
    input,
  );
  const stageDrop = useEffectEvent(stage);
  useEffect(() => {
    // A modal can be a child of a droppable folder. Intercept OS drops
    // before they reach the folder, even over the header or a second modal.
    const inside = (e: DragEvent) =>
      !step && !!slots && e.target instanceof Node && input.current?.closest(".embed-browser")?.contains(e.target);
    function acceptDrop(e: DragEvent) {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      const over = !!inside(e);
      if (e.type === "dragover") {
        highlight(over);
        e.dataTransfer.dropEffect = over ? "copy" : "none";
        return;
      }
      highlight(false);
      if (!over) return;
      try {
        const files = readPickerDrop(e.dataTransfer);
        if (files) return stageDrop(files);
      } catch {
        /* An unreadable handle must not be treated as a zero-byte file. */
      }
      fail("Choose individual files from your device. Upload folders from Files.");
    }
    const leave = (e: DragEvent) => {
      if (!(e.relatedTarget instanceof Node) || !input.current?.closest(".embed-browser")?.contains(e.relatedTarget)) highlight(false);
    };
    document.addEventListener("dragover", acceptDrop, true);
    document.addEventListener("drop", acceptDrop, true);
    document.addEventListener("dragleave", leave, true);
    return () => {
      document.removeEventListener("dragover", acceptDrop, true);
      document.removeEventListener("drop", acceptDrop, true);
      document.removeEventListener("dragleave", leave, true);
    };
  }, [step, slots]);
  const close = () => show(undefined);
  return (
    <>
      <div className="embed-device" data-drag={drag}>
        <input
          ref={input}
          hidden
          type="file"
          aria-label="Choose files on device"
          multiple={slots > 1}
          accept={accept ? "." + accept.extension : undefined}
          onChange={(e) => {
            stage([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <Button size="sm" title="Choose files or paste a screenshot here" disabled={!slots} onClick={() => input.current?.click()}>
          <JigUpload aria-hidden />
          Upload from device
        </Button>
        <p>
          {!slots ? (
            "Selection full"
          ) : drag ? (
            "Drop to review"
          ) : (
            <>
              <JigLock aria-hidden size={14} />
              {rootName(props.actor.personal)} · Add up to {slots}
            </>
          )}
        </p>
      </div>
      {error && <p role="alert">{error}</p>}
      {step &&
        ("pasted" in step ? (
          <ConfirmPaste {...props} entries={step.pasted} proceed={stage} close={close} />
        ) : "files" in step ? (
          <ReviewUpload {...props} files={step.files} change={show} close={close} />
        ) : (
          <Progress
            {...props}
            keys={step.keys}
            close={close}
            onUse={(items, skipped) => {
              close();
              props.onUse(items, skipped);
            }}
          />
        ))}
    </>
  );
}

// Keep pasted names on the device until the user chooses to check
// availability and storage. A second confirmation starts the transfer.
function ConfirmPaste({
  entries,
  slots,
  accept,
  actor,
  workspace,
  proceed,
  close,
}: Session & {
  entries: SourceFile[];
  proceed: (files: File[]) => void;
  close: () => void;
}) {
  const { sources, controls, invalid } = usePastedSelection(entries, true);
  const files = sources.map((s) => s.file!);
  const error = invalid || !files.length ? "" : selectionError(files, slots, accept);
  return (
    <Modal
      open
      onClose={close}
      title="Review pasted files"
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={invalid || !files.length || !!error} onClick={() => proceed(files)}>
            Continue
          </Button>
        </>
      }
    >
      <div className="embed-browser embed-upload">
        {controls}
        <p>
          Continue to check names and storage in <bdi>{workspace}</bdi>. You’ll confirm the upload to {rootName(actor.personal)} next.
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

function ReviewUpload({
  actor,
  workspace,
  queue,
  files,
  slots,
  accept,
  change,
  close,
}: Session & {
  files: File[];
  change: (next: Step) => void;
  close: () => void;
}) {
  const client = useClient();
  const [tick, retry] = useState(0);
  const [result, ready] = useState<{ files: File[]; tick: number; plan?: Plan }>();
  const error = selectionError(files, slots, accept);
  const outcome = result?.files === files && result.tick === tick ? result : undefined;
  const plan = outcome?.plan;
  const { person, workspace: workspaceId, personal } = actor;
  useEffect(() => {
    if (error) return;
    let current = true;
    void privatePlan(client, { person, workspace: workspaceId, personal }, files).then(
      (plan) => {
        if (current) ready({ files, tick, plan });
      },
      () => {
        if (current) ready({ files, tick });
      },
    );
    return () => {
      current = false;
    };
  }, [files, client, tick, error, person, workspaceId, personal]);
  const upload = () => {
    if (!plan || error || plan.blocked) return;
    const keys = queue.add(plan.sources, plan.target);
    if (keys.length) change({ keys });
    else ready({ files, tick });
  };
  return (
    <Modal
      open
      onClose={close}
      title="Upload to Files"
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={!plan || !!plan.blocked || !!error} onClick={upload}>
            {actor.personal ? "Upload to My files" : "Upload privately"}
          </Button>
        </>
      }
    >
      <div className="embed-browser embed-upload">
        <div className="embed-private">
          <JigLock aria-hidden size={18} />
          <strong>
            {rootName(actor.personal)} · <bdi>{workspace}</bdi>
          </strong>
        </div>
        <p>{actor.personal ? personalAudience : "Only you can open these files."} You’ll choose what to use after uploading.</p>
        <ul>
          {files.map((f, i) => {
            const proposed = plan?.sources[i]?.file?.name;
            return (
              <li key={i}>
                <div>
                  <strong>
                    <bdi>{f.name}</bdi>
                  </strong>
                  <p>{displayBytes(f.size)}</p>
                  {proposed && proposed !== f.name && (
                    <p>
                      Keeping both as <bdi>{proposed}</bdi>
                    </p>
                  )}
                </div>
                {files.length > 1 && (
                  <Button size="sm" aria-label={"Remove " + f.name} onClick={() => change({ files: files.filter((_, j) => j !== i) })}>
                    Remove
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
        {error ? (
          <p role="alert">{error}</p>
        ) : plan ? (
          <>
            <div className="embed-access" role="status">
              <span>
                {audienceCount(files.length, "file")} · {displayBytes(plan.total)} total
              </span>
              <small>
                Up to {displayBytes(plan.estimateNow.projected)} of {displayBytes(plan.usage.quota)} used after upload, including
                reservations.
              </small>
              {plan.estimateNow.over > 0 && (
                <small>
                  Estimated storage cost {dollars(plan.cost.today)} today (+{dollars(plan.cost.increase)}) and {dollars(plan.cost.monthly)}{" "}
                  over 30 days at this size.
                </small>
              )}
            </div>
            {plan.blocked && <p role="alert">{plan.blocked}</p>}
          </>
        ) : outcome ? (
          <div>
            <p role="alert">Couldn’t verify your account, storage or private folder.</p>
            <Button size="sm" onClick={() => retry((t) => t + 1)}>
              Check again
            </Button>
          </div>
        ) : (
          <p role="status">Checking storage and names…</p>
        )}
      </div>
    </Modal>
  );
}

function Progress({ keys, queue, actor, accept, onUse, close }: Session & { keys: string[]; close: () => void }) {
  const client = useClient();
  const transfers = useSyncExternalStore(queue.subscribe, queue.snapshot, queue.snapshot);
  const rows = transfers.rows.filter((r) => keys.includes(r.key));
  const done = rows.flatMap(({ state, name, size, saved }) => (state === "done" && saved ? [{ name, size, saved }] : []));
  const [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const current = useRef(false);
  useEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  const ongoing = rows.some((r) => r.state !== "done" && r.state !== "failed");
  async function attachUploaded() {
    if (busy || !done.length) return;
    wait(true);
    fail("");
    try {
      const items = await currentUploads(client, actor, done, accept);
      if (!current.current) return;
      if (items.length) {
        const selected = new Set(items.map((i) => i.id));
        queue.clear(new Set(rows.filter((r) => r.saved && selected.has(r.saved.id)).map((r) => r.key)));
        onUse(items, done.length - items.length);
      } else fail("These uploads changed or are unavailable. Return to " + rootName(actor.personal) + " to check them.");
    } catch {
      if (current.current) fail("Couldn’t verify your account. Check your connection and try again.");
    } finally {
      if (current.current) wait(false);
    }
  }
  return (
    <Modal
      open
      title={"Uploads in " + rootName(actor.personal)}
      onClose={close}
      footer={
        <>
          <Button onClick={close}>{ongoing ? "Continue in background" : "Back"}</Button>
          {!!done.length && (
            <Button variant="primary" loading={busy} onClick={() => void attachUploaded()}>
              Select {audienceCount(done.length, "upload")}
            </Button>
          )}
        </>
      }
    >
      <div className="embed-browser embed-upload">
        <p role="status">
          {rows.length ? done.length + " of " + rows.length + " ready." : "No uploads left."}{" "}
          {ongoing ? "Uploads continue while you use Admetos." : "Review your selection before using it."}
        </p>
        <ul>
          {rows.map((r) => {
            const active = r.state === "sending" || r.state === "waiting" || r.state === "queued";
            return (
              <li key={r.key}>
                <div>
                  <strong>
                    <bdi>{r.name}</bdi>
                  </strong>
                  {r.state === "failed" ? (
                    <p role="alert">{r.error}</p>
                  ) : (
                    <p>
                      {r.state === "done"
                        ? r.saved
                          ? "Uploaded"
                          : "Check in Files"
                        : r.state === "waiting"
                          ? "Resumes when online"
                          : r.state === "sending"
                            ? "Uploading"
                            : r.state === "pausing"
                              ? "Pausing…"
                              : r.state === "paused"
                                ? "Paused"
                                : "Queued"}{" "}
                      · {displayBytes(r.sent)} of {displayBytes(r.size)}
                    </p>
                  )}
                  {r.state === "sending" && <progress aria-label={r.name} max={Math.max(1, r.size)} value={r.sent} />}
                </div>
                <div className="embed-job-controls">
                  {active && (
                    <Button size="sm" onClick={() => queue.pause(r.key)}>
                      Pause
                    </Button>
                  )}
                  {(r.state === "paused" || (r.state === "failed" && r.retry !== false)) && (
                    <Button size="sm" onClick={() => queue.retry(r.key)}>
                      {r.state === "paused" ? "Resume" : "Retry"}
                    </Button>
                  )}
                  {r.state !== "done" && (
                    <Button size="sm" onClick={() => queue.remove(r.key)}>
                      {r.state === "failed" ? "Dismiss" : "Cancel"}
                    </Button>
                  )}
                  {r.state === "done" && <JigCheck aria-hidden size={18} />}
                </div>
              </li>
            );
          })}
        </ul>
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
