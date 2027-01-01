import { useCallback, useEffect, useRef, useState, useEffectEvent } from "react";
import type { DriveItem } from "../../client/types";
import { ClientError } from "../../client/port";
import { Button, Input, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { dollars } from "./pricing";
import { displayBytes } from "./formats";
import { accessLost } from "./read-access";
import { leaf } from "./archive-directory";
import {
  MemberProblem,
  reviewCopy,
  saveCopy,
  validMemberName,
  type MemberReview,
  type MemberSource,
  type MemberTarget,
} from "./archive-stream";

type Props = { source: MemberSource; target: MemberTarget; close: () => void; expired: () => void };
type Progress = { sent: number; phase: "transfer" | "finishing" | "stopping" };

function explain(e: unknown) {
  if (e instanceof MemberProblem) return e.message;
  if (e instanceof ClientError) {
    if (e.code === "blocked") return "The safety check blocked this file.";
    if (e.code === "full" || e.code === "unpaid") return "There isn’t enough available storage. Check your quota and billing.";
    if (e.code === "too_large") return "This file exceeds the current upload limit.";
    return "Couldn’t save the file. Check your connection and try again.";
  }
  return "Couldn’t verify the ZIP entry. Check the original archive before trying again.";
}

/** One entry only. Keep the original directory open and never silently
 * replace a file or reuse the archive's parent as the destination. */
export default function SaveArchiveMember({ source, target, close, expired }: Props) {
  const client = useClient();
  const [name, rename] = useState(leaf(source.path));
  const [quote, review] = useState<MemberReview>();
  const [warning, warn] = useState("");
  const [attempt, again] = useState(0);
  const [saved, done] = useState<DriveItem>();
  const [loading, update] = useState<Progress>();
  const task = useRef<AbortController | undefined>(undefined);
  const panel = useRef<HTMLDivElement>(null);
  const openCopy = useRef<HTMLButtonElement>(null);
  const stopping = loading?.phase === "stopping";
  const finishing = loading?.phase === "finishing";
  const { person, workspace } = target.actor;
  const label = target.space === "private" ? "Only me" : "My files";
  const valid = validMemberName(name);
  const ready = quote && quote.name === name && !quote.blocked && !loading && !saved;
  const finalizing = useRef(false);
  const stop = useCallback(() => {
    if (!task.current || finalizing.current) return;
    task.current.abort();
    update((previous) => previous && { ...previous, phase: "stopping" });
  }, []);
  useEffect(() => {
    if (saved) openCopy.current?.focus({ preventScroll: true });
  }, [saved]);
  useEffect(() => {
    // Native Escape closes a dialog before firing "close". Keep it
    // visible while draining a write or waiting for final inspection.
    const dialog = panel.current?.closest("dialog");
    const cancel = (event: Event) => {
      if (!task.current) return;
      event.preventDefault();
      stop();
    };
    dialog?.addEventListener("cancel", cancel);
    return () => dialog?.removeEventListener("cancel", cancel);
  }, [stop]);
  useEffect(
    () => () => {
      task.current?.abort();
      task.current = undefined;
    },
    [],
  );
  const checkCopy = useEffectEvent((signal: AbortSignal) => reviewCopy(client, target, source, name, signal));
  const onExpired = useEffectEvent(expired);
  useEffect(() => {
    if (!valid || saved || task.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(() => {
      checkCopy(signal).then(
        (result) => {
          if (!signal.aborted) review(result);
        },
        (error) => {
          if (signal.aborted) return;
          if (accessLost(error)) onExpired();
          else warn(error instanceof MemberProblem ? error.message : "Couldn’t check storage. Check your connection and try again.");
        },
      );
    }, 220);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [
    name,
    valid,
    attempt,
    person,
    workspace,
    target.space,
    client,
    source.item.id,
    source.item.versionId,
    source.archive,
    source.path,
    saved,
  ]);
  const dismiss = (open = false) => {
    if (task.current) return stop();
    if (saved) target.saved(open ? saved : undefined);
    close();
  };
  const save = async () => {
    if (!quote || !ready || task.current) return;
    const controller = new AbortController();
    finalizing.current = false;
    task.current = controller;
    warn("");
    update({ sent: 0, phase: "transfer" });
    try {
      const entry = await saveCopy(client, target, source, quote, controller.signal, (sent, final) => {
        if (final) finalizing.current = true;
        if (!controller.signal.aborted) update({ sent, phase: final ? "finishing" : "transfer" });
      });
      if (task.current === controller) done(entry);
    } catch (e) {
      if (task.current !== controller) return;
      if (controller.signal.aborted) {
        close();
        return;
      }
      if (accessLost(e) && !(e instanceof ClientError && e.code === "blocked")) {
        expired();
        return;
      }
      warn(explain(e));
      review(undefined);
    } finally {
      if (task.current === controller) {
        task.current = undefined;
        update(undefined);
      }
    }
  };
  const checkAgain = () => {
    warn("");
    review(undefined);
    again((n) => n + 1);
  };
  return (
    <Modal
      open
      title={saved ? "Saved to Files" : "Save a file from this ZIP"}
      onClose={() => dismiss()}
      footer={
        saved ? (
          <>
            <Button onClick={() => dismiss()}>Back to ZIP</Button>
            <Button ref={openCopy} variant="primary" onClick={() => dismiss(true)}>
              Open file
            </Button>
          </>
        ) : loading ? (
          <Button disabled={stopping || finishing} onClick={() => dismiss()}>
            {finishing ? "Finishing…" : stopping ? "Stopping…" : "Stop saving"}
          </Button>
        ) : (
          <>
            <Button onClick={() => dismiss()}>Cancel</Button>
            {warning ? (
              <Button onClick={checkAgain}>Check again</Button>
            ) : (
              <Button variant="primary" disabled={!ready} onClick={() => void save()}>
                Save copy
              </Button>
            )}
          </>
        )
      }
    >
      <div className="files-member-copy" ref={panel}>
        <p>
          <strong dir="auto">{target.workspace}</strong> · {label}
        </p>
        {saved ? (
          <p role="status">
            <bdi>{saved.name}</bdi> is ready. The original ZIP is unchanged.
          </p>
        ) : (
          <>
            <p>
              Save a separate file from <bdi dir="auto">{source.path}</bdi>. Keep this preview open while Files reads and verifies it.
            </p>
            <label>
              File name
              <Input
                disabled={!!loading}
                value={name}
                maxLength={255}
                autoComplete="off"
                dir="auto"
                onChange={(event) => {
                  rename(event.currentTarget.value);
                  warn("");
                  review(undefined);
                }}
              />
            </label>
            {!valid ? (
              <p role="alert">Choose a valid file name without spaces at either end.</p>
            ) : warning ? (
              <p role="alert">{warning}</p>
            ) : !quote ? (
              <p role="status">Checking access and storage…</p>
            ) : (
              <>
                <div className="files-member-estimate">
                  <strong>{displayBytes(quote.size)} copy</strong>
                  <p>
                    Up to {displayBytes(quote.cost.amount)} of {displayBytes(quote.quota)} used, including pending uploads.
                  </p>
                  {quote.budget !== undefined && <p>{displayBytes(quote.budget)} available in this library before saving.</p>}
                  {quote.cost.monthly > 0 && (
                    <p>
                      Up to {dollars(quote.cost.increase)} more today. Estimated total storage cost at this usage is{" "}
                      {dollars(quote.cost.monthly)} over 30 days.
                    </p>
                  )}
                </div>
                {quote.blocked && <p role="alert">{quote.blocked}</p>}
                {loading && (
                  <>
                    <progress aria-label="Uploaded to Files" max={quote.size} value={loading.sent} />
                    <p role="status">
                      {finishing
                        ? "Checking and saving the copy…"
                        : stopping
                          ? "Stopping the transfer…"
                          : displayBytes(loading.sent) + " of " + displayBytes(quote.size) + " uploaded"}
                    </p>
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
