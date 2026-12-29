import { useEffect, useRef, useState } from "react";
import { ClientError } from "../../client/port";
import { Button, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { type matchTransfers, recoverySummary } from "../../lib/transfer-matches";
import { displayBytes } from "./formats";
import { transferProof } from "./transfer-proof";
import { NewFileAudience, audienceCount } from "./save-audience";
import "./recovery-batch.css";

export type OriginalReview = ReturnType<typeof matchTransfers> & { more: boolean };
type Props = {
  plan: OriginalReview;
  workspace: string;
  resume: (file: File, handle: string) => boolean;
  close: () => void;
};
type Result = { accepted: Set<string>; failed: Map<string, string>; stopped?: boolean };
function issue(e: unknown) {
  if (!(e instanceof ClientError)) return "Couldn’t read the original. Choose it again.";
  if (e.code === "invalid") return "The original does not match the saved parts.";
  if (e.code === "offline" || e.code === "unavailable") return "Reconnect and check the reservation again.";
  return "Check the reservation and access to its destination again.";
}

/** Each confirmation claims an existing reservation. The shell transfer
 * queue can continue sending approved items while we check the rest. */
export function RecoveryBatch({ plan: { rows, ignored, more }, workspace, resume, close }: Props) {
  const client = useClient();
  const [selection, select] = useState(
    () => new Set(rows.filter((r) => r.file && r.transfer.receivedBytes > 0 && !more).map((r) => r.transfer.id)),
  );
  const [result, finish] = useState<Result>();
  const [active, show] = useState<{ id: string; checked: number }>();
  const [stopping, stop] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  const chosen = rows.filter((r) => r.file && selection.has(r.transfer.id));
  const stats = recoverySummary(chosen);
  const matches = rows.filter((r) => r.file).length;
  const label = audienceCount(chosen.length, "upload");
  const toggle = (id: string) =>
    select((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const start = async () => {
    if (controller.current || !chosen.length || result) return;
    const control = new AbortController();
    const signal = control.signal;
    controller.current = control;
    const accepted = new Set<string>(),
      failed = new Map<string, string>();
    try {
      for (const { file, transfer: t } of chosen) {
        if (!alive.current || signal.aborted) break;
        if (!file || !t.review || !t.destination || t.busy) continue;
        show({ id: t.id, checked: 0 });
        try {
          const proof = await transferProof(
            t,
            file,
            (n) => {
              if (!signal.aborted) show({ id: t.id, checked: n });
            },
            signal,
          );
          signal.throwIfAborted();
          const ticket = await client.driveResumeTransfer({ id: t.id, revision: t.revision, proof, review: t.review.proof }, signal);
          signal.throwIfAborted();
          if (!alive.current || !resume(file, ticket.handle)) break;
          accepted.add(t.id);
        } catch (e) {
          if (signal.aborted || !alive.current) break;
          failed.set(t.id, issue(e));
          if (e instanceof ClientError && ["offline", "unauthenticated", "unavailable"].includes(e.code)) break;
        }
        if (alive.current) finish({ accepted: new Set(accepted), failed: new Map(failed) });
      }
    } finally {
      controller.current = null;
      if (alive.current) {
        show(undefined);
        finish({ accepted, failed, stopped: accepted.size + failed.size < chosen.length });
      }
    }
  };
  const leave = () => {
    controller.current?.abort();
    close();
  };
  const current = chosen.find((r) => r.transfer.id === active?.id);
  const busy = !!active;
  const done = !!result && !busy;
  return (
    <Modal
      open
      wide
      title={busy ? "Checking originals" : done ? "Recovery results" : "Review unfinished uploads"}
      onClose={leave}
      footer={
        busy ? (
          <Button
            disabled={stopping}
            onClick={() => {
              stop(true);
              controller.current?.abort();
            }}
          >
            {stopping ? "Stopping…" : "Stop checking"}
          </Button>
        ) : done ? (
          <Button variant="primary" onClick={leave}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={leave}>Cancel</Button>
            <Button variant="primary" disabled={!chosen.length} onClick={() => void start()}>
              {chosen.length ? "Resume " + label : "Resume uploads"}
            </Button>
          </>
        )
      }
    >
      <div className="files-recovery-batch">
        {busy || done ? (
          <>
            <strong role="status">
              {result?.stopped && "Stopped · "}
              {result?.accepted.size ?? 0} of {chosen.length} sent to the upload queue
              {!!result?.failed.size && " · " + result.failed.size + " failed"}
            </strong>
            {active && current && (
              <div>
                <span>
                  Checking <bdi>{current.transfer.name}</bdi> · {displayBytes(active.checked)} of{" "}
                  {displayBytes(current.transfer.receivedBytes)}
                </span>
                <progress aria-label="Checking saved parts" value={active.checked} max={Math.max(1, current.transfer.receivedBytes)} />
              </div>
            )}
            <p>Check progress in Uploads. Closing this window stops further checks. Queued uploads continue.</p>
          </>
        ) : (
          <>
            <p>
              <bdi>{workspace}</bdi> · {audienceCount(matches, "match", "matches")} by name and size.
              {!!ignored && " " + audienceCount(ignored, "other local file") + " ignored."} Only selected originals will be checked. Local
              folder paths stay here.
            </p>
            {more && <p>Only the latest 20 reservations are listed. Check each destination before continuing.</p>}
            <div className="files-recovery-summary" role="status">
              <strong>
                {label} selected · {displayBytes(stats.remaining)} to send
              </strong>
              <span>
                {displayBytes(stats.received)} already received · {displayBytes(stats.total)} already reserved
              </span>
            </div>
          </>
        )}
        <ul aria-label="Original file matches" tabIndex={busy || done || !matches ? 0 : undefined}>
          {(busy || done ? chosen : rows).map(({ transfer: t, file, skip }) => {
            const progress = result?.accepted.has(t.id)
              ? "In upload queue"
              : (result?.failed.get(t.id) ?? (active?.id === t.id ? "Checking…" : busy ? "Waiting" : "Not resumed"));
            return (
              <li key={t.id}>
                <label>
                  {!busy && !done && (
                    <input
                      type="checkbox"
                      disabled={!file}
                      checked={selection.has(t.id)}
                      aria-label={"Resume " + t.name}
                      onChange={() => toggle(t.id)}
                    />
                  )}
                  <span>
                    <strong dir="auto">{file?.webkitRelativePath || t.name}</strong>
                    <span>
                      {t.destination ? (
                        <>
                          To <bdi>{t.destination}</bdi> ·{" "}
                        </>
                      ) : null}
                      {displayBytes(t.bytes)} · {displayBytes(t.bytes - t.receivedBytes)} remaining
                    </span>
                    {busy || done ? (
                      <strong>{progress}</strong>
                    ) : skip ? (
                      <span>{skip}</span>
                    ) : (
                      <>
                        {t.review && <NewFileAudience result={t.review} workspace={workspace} />}
                        {!t.receivedBytes && <strong>No saved bytes to check. Confirm the original before selecting.</strong>}
                        <time dateTime={t.expiresAt}>Expires {new Date(t.expiresAt).toLocaleString()}</time>
                      </>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
