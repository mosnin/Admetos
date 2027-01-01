import { InlineAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import type { FilesTransfer } from "@admetos/contracts";
import { ClientError } from "../../client/port";
import { Button, Modal } from "../../components/ui";
import { useTransferQueue } from "../../components/file-transfers";
import { useClient, useResource } from "../../lib/data";
import { displayBytes } from "./formats";
import { transferProof } from "./transfer-proof";
import { matchTransfers } from "../../lib/transfer-matches";
import { RecoveryBatch, type OriginalReview } from "./recovery-batch";
import { useOrganizer } from "./organizer";
import { NewFileAudience } from "./save-audience";
import { InspectionRetry, canCheck, checkStatus } from "./inspection-retry";

type Props = {
  tick: number;
  available: boolean;
  workspace: string;
  review?: () => void;
  reload: () => void;
  resume: (file: File, handle: string) => boolean;
};

export function Recovery({ tick, available, workspace, review, reload, resume }: Props) {
  const client = useClient();
  const queue = useTransferQueue();
  const { spaceName } = useOrganizer();
  const [plan, choose] = useState<OriginalReview>();
  const transfers = useResource("files:unfinished", (c) => c.drivePendingTransfers());
  const [discard, setDiscard] = useState<FilesTransfer>();
  const [checks, reviewChecks] = useState<FilesTransfer[]>();
  const [now, refreshTime] = useState(Date.now);
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState("");
  const [checkingFile, checkFile] = useState(false);
  const verify = useRef<AbortController | null>(null);
  const initial = useRef(tick);
  const reloadTransfers = transfers.reload;
  useEffect(() => {
    if (initial.current !== tick) {
      initial.current = tick;
      reloadTransfers();
    }
  }, [tick, reloadTransfers]);
  useEffect(() => () => verify.current?.abort(), []);
  const items = transfers.data?.items
    .filter((t) => available || t.inspection)
    .map((t) => (t.teamRoot && t.destination ? { ...t, destination: spaceName(("team:" + t.teamRoot) as `team:${string}`) } : t));
  useEffect(() => {
    if (review || !transfers.data?.items.some((t) => t.inspection)) return;
    queue?.clearChecks();
    const at = Date.now();
    const next = transfers.data.items
      .flatMap((t) => (t.inspection ? [Date.parse(t.inspection.retryAt ?? ""), Date.parse(t.expiresAt)] : []))
      .filter((time) => time > at);
    const timers = [...new Set([at, ...next])].map((time) => setTimeout(() => refreshTime(Date.now()), time - at + 50));
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [review, transfers.data, queue]);
  if (checks && !review)
    return (
      <InspectionRetry
        items={checks}
        workspace={workspace}
        close={() => {
          reviewChecks(undefined);
          transfers.reload();
          reload();
        }}
      />
    );
  if (plan && !review)
    return (
      <RecoveryBatch
        plan={plan}
        workspace={workspace}
        resume={resume}
        close={() => {
          choose(undefined);
          transfers.reload();
          reload();
        }}
      />
    );
  if (!available && !items?.length) return null;
  if (transfers.error && !review)
    return (
      <p className="files-notice" role="status">
        Couldn’t check unfinished uploads.{" "}
        <InlineAction className="files-link" onClick={transfers.reload}>
          Retry
        </InlineAction>
      </p>
    );
  if (!items?.length) return null;
  const held = items.filter((t) => t.inspection);
  const ready = held.filter((t) => canCheck(t, now));
  const originals = items.length > held.length;
  if (review)
    return (
      <p className="files-notice" role="status">
        {held.length
          ? held.length === 1
            ? "One upload needs a safety check."
            : held.length + " uploads need safety checks."
          : items.length === 1
            ? "You have an unfinished upload."
            : "You have unfinished uploads."}
        <InlineAction className="files-link" onClick={review}>
          Review uploads
        </InlineAction>
      </p>
    );

  const recover = async (t: FilesTransfer, file: File) => {
    if (verify.current || !t.review || !t.destination || t.busy || t.inspection) return;
    const mismatch = "Choose the original " + t.name + " (" + displayBytes(t.bytes) + "). Its name, size and saved parts must match.";
    if (file.name.trim() !== t.name || file.size !== t.bytes) {
      setMessage(mismatch);
      return;
    }
    const controller = new AbortController();
    verify.current = controller;
    checkFile(true);
    setChecking("Checking " + file.name + "…");
    setMessage("");
    try {
      const proof = await transferProof(
        t,
        file,
        (n) => setChecking("Checked " + displayBytes(n) + " of " + displayBytes(t.receivedBytes)),
        controller.signal,
      );
      controller.signal.throwIfAborted();
      const ticket = await client.driveResumeTransfer({ id: t.id, revision: t.revision, proof, review: t.review.proof }, controller.signal);
      if (!controller.signal.aborted && !resume(file, ticket.handle)) setMessage("Reopen Files to finish your transfer.");
    } catch (e) {
      if (!controller.signal.aborted) {
        if (e instanceof ClientError && e.code === "invalid") setMessage(mismatch);
        else {
          setMessage("Couldn’t resume this upload. Check its status and your access to the destination.");
          transfers.reload();
        }
      }
    } finally {
      verify.current = null;
      checkFile(false);
      setChecking("");
    }
  };
  const cancel = async () => {
    const t = discard;
    if (!t) return;
    setDiscard(undefined);
    setChecking("Discarding " + t.name + "…");
    setMessage("");
    try {
      await client.driveDiscardTransfer(t.id, t.revision);
      reload();
    } catch {
      setMessage("The upload changed or finished elsewhere. Check its current status.");
    } finally {
      setChecking("");
      transfers.reload();
    }
  };
  return (
    <section className="files-recovery" aria-label="Unfinished uploads">
      <h3>
        Unfinished uploads{" "}
        <InlineAction
          className="files-link"
          disabled={!!checking}
          onClick={() => {
            setMessage("");
            transfers.reload();
          }}
        >
          Refresh
        </InlineAction>
      </h3>
      <p>
        {held.length > 0 &&
          "Uploads awaiting a safety check stay private and use reserved space. Retry without sending the originals again. "}
        {originals && "Choose the original file to resume. Files verifies the saved parts and sends only what’s missing. "}
        Discarding releases reserved space and stops this transfer on other devices.
      </p>
      <div className="files-recovery-tools">
        {ready.length > 1 && (
          <Button size="sm" disabled={!!checking} onClick={() => reviewChecks(ready)}>
            Review {ready.length} safety checks
          </Button>
        )}
        {originals &&
          ["Review originals", "Find in folder"].map((title, i) => (
            <label key={title} className="files-reselect" aria-disabled={!!checking}>
              {title}
              <input
                type="file"
                multiple
                aria-label={title}
                disabled={!!checking}
                ref={(el) => {
                  if (i) el?.setAttribute("webkitdirectory", "");
                }}
                onChange={(e) => {
                  const list = e.currentTarget.files;
                  if (list?.length && !verify.current) {
                    choose({ ...matchTransfers(items, list), more: !!transfers.data?.more });
                    setMessage("");
                  }
                  e.currentTarget.value = "";
                }}
              />
            </label>
          ))}
      </div>
      <ul>
        {items.map((t) => (
          <li key={t.id}>
            <div>
              <strong dir="auto">{t.name}</strong>
              <span>
                {displayBytes(t.receivedBytes)} of {displayBytes(t.bytes)} ·{" "}
                {t.destination ? "To " + t.destination : "Destination unavailable"}
              </span>
              <span>
                {displayBytes(Math.max(0, t.bytes - t.receivedBytes))} remaining ·{" "}
                <time dateTime={t.expiresAt}>Expires {new Date(t.expiresAt).toLocaleString()}</time>
              </span>
              {t.review && (
                <span className="files-recovery-audience">
                  <NewFileAudience result={t.review} workspace={workspace} />
                </span>
              )}
              {t.inspection && <span>{checkStatus(t, now)}</span>}
              {!t.inspection && !t.receivedBytes && <span>No saved bytes to check. Choosing the original sends the full file.</span>}
              {t.busy && <span>Upload in progress. Refresh to check again.</span>}
            </div>
            {t.inspection ? (
              t.inspection.retryAt &&
              t.review &&
              t.destination && (
                <Button size="sm" disabled={!!checking || !canCheck(t, now)} onClick={() => reviewChecks([t])}>
                  Retry safety check
                </Button>
              )
            ) : (
              <label className="files-reselect" aria-disabled={!!checking || t.busy || !t.destination || !t.review}>
                Choose original
                <input
                  type="file"
                  aria-label={"Resume " + t.name}
                  disabled={!!checking || t.busy || !t.destination || !t.review}
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = "";
                    if (file) void recover(t, file);
                  }}
                />
              </label>
            )}
            <Button size="sm" variant="ghost" disabled={!!checking} onClick={() => setDiscard(t)}>
              Discard
            </Button>
          </li>
        ))}
      </ul>
      {transfers.data?.more && <p>Showing your last 20 unfinished uploads. Older ones appear as you finish or discard these.</p>}
      {checking && (
        <p role="status">
          {checking}{" "}
          {checkingFile && (
            <InlineAction className="files-link" onClick={() => verify.current?.abort()}>
              Stop checking
            </InlineAction>
          )}
        </p>
      )}
      {message && (
        <p className="files-warning" role="alert">
          {message}
        </p>
      )}
      <Modal
        open={!!discard}
        onClose={() => setDiscard(undefined)}
        title="Discard upload?"
        footer={
          <>
            <Button onClick={() => setDiscard(undefined)}>Keep upload</Button>
            <Button variant="danger" onClick={() => void cancel()}>
              Discard upload
            </Button>
          </>
        }
      >
        <p>Remove the stored parts of {discard?.name}? To upload this file later you’ll need to start again.</p>
      </Modal>
    </section>
  );
}
