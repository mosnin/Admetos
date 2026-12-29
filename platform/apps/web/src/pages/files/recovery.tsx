import { useEffect, useRef, useState } from "react";
import type { FilesTransfer } from "@admetos/contracts";
import { ClientError } from "../../client/port";
import { Button, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { displayBytes } from "./formats";
import { transferProof } from "./transfer-proof";

type Props = { tick: number; review?: () => void; reload: () => void; resume: (file: File, handle: string) => boolean };

export function Recovery({ tick, review, reload, resume }: Props) {
  const client = useClient();
  const transfers = useResource("files:unfinished", (c) => c.drivePendingTransfers());
  const [discard, setDiscard] = useState<FilesTransfer>();
  const [message, setMessage] = useState("");
  const [checking, setChecking] = useState("");
  const verify = useRef<AbortController | null>(null);
  const initial = useRef(tick);
  useEffect(() => {
    if (initial.current !== tick) {
      initial.current = tick;
      transfers.reload();
    }
  }, [tick, transfers.reload]);
  useEffect(() => () => verify.current?.abort(), []);
  const items = transfers.data?.items;
  if (transfers.error && !review)
    return (
      <p className="files-notice" role="status">
        Couldn’t check unfinished uploads.{" "}
        <button className="files-link" onClick={transfers.reload}>
          Retry
        </button>
      </p>
    );
  if (!items?.length) return null;
  if (review)
    return (
      <p className="files-notice" role="status">
        {items.length === 1 ? "You have an unfinished upload." : "You have unfinished uploads."}
        <button className="files-link" onClick={review}>
          Review uploads
        </button>
      </p>
    );

  const recover = async (t: FilesTransfer, file: File) => {
    if (verify.current) return;
    const mismatch = "Choose the original " + t.name + " (" + displayBytes(t.bytes) + "). Its name, size and saved parts must match.";
    if (file.name.trim() !== t.name || file.size !== t.bytes) {
      setMessage(mismatch);
      return;
    }
    const controller = new AbortController();
    verify.current = controller;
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
      const ticket = await client.driveResumeTransfer({ id: t.id, revision: t.revision, proof });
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
        <button
          className="files-link"
          disabled={!!checking}
          onClick={() => {
            setMessage("");
            transfers.reload();
          }}
        >
          Refresh
        </button>
      </h3>
      <p>
        Choose the original file to resume. Files verifies the saved parts and sends only what’s missing. Discarding releases reserved space
        and stops this transfer on other devices.
      </p>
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
              {t.busy && <span>Upload in progress. Refresh to check again.</span>}
            </div>
            <label className="files-reselect" aria-disabled={!!checking || t.busy || !t.destination}>
              Choose original
              <input
                type="file"
                aria-label={"Resume " + t.name}
                disabled={!!checking || t.busy || !t.destination}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) void recover(t, file);
                }}
              />
            </label>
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
          {verify.current && (
            <button className="files-link" onClick={() => verify.current?.abort()}>
              Stop checking
            </button>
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
