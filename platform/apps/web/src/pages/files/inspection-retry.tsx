import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { FilesTransfer } from "@admetos/contracts";
import { ClientError } from "../../client/port";
import { Button, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { displayBytes } from "./formats";
import { linkPath } from "./attachments";
import { useShell } from "../../lib/shell-context";
import { NewFileAudience } from "./save-audience";

export function canCheck(t: FilesTransfer, at: number) {
  return (
    !!t.destination &&
    !!t.review &&
    !t.busy &&
    !!t.inspection?.retryAt &&
    Date.parse(t.inspection.retryAt) <= at &&
    Date.parse(t.expiresAt) > at
  );
}

export function checkStatus(t: FilesTransfer, now: number) {
  const check = t.inspection;
  if (!check) return "";
  if (Date.parse(t.expiresAt) <= now) return "Expired. Choose the file again.";
  if (!check.retryAt) return "No checks remaining. Discard and upload again later.";
  if (!t.destination || !t.review) return "The destination or sharing changed. Review before uploading again.";
  if (Date.parse(check.retryAt) > now) return "Safety check interrupted. Retry after " + new Date(check.retryAt).toLocaleTimeString() + ".";
  return "Ready for a safety check. All bytes are stored.";
}

type Outcome = { message: string; saved?: string };
function failed(e: unknown): Outcome {
  if (e instanceof ClientError) {
    switch (e.code) {
      case "blocked":
        return { message: "Blocked by the scanner. The upload was removed." };
      case "inspection_held":
        return { message: "The scanner is unavailable. Check the next retry time in Storage." };
      case "conflict":
      case "not_found":
      case "forbidden":
        return { message: "The transfer, destination or your access changed. Check its current status." };
    }
  }
  return { message: "No confirmation received. Check Storage before trying again." };
}

export function InspectionRetry({ items, workspace, close }: { items: FilesTransfer[]; workspace: string; close: () => void }) {
  const client = useClient();
  const { viewer } = useShell();
  const [phase, set] = useState<"review" | "checking" | "done">("review");
  const [results, update] = useState<Map<string, Outcome>>(new Map());
  const active = useRef(false);
  useEffect(
    () => () => {
      active.current = false;
    },
    [],
  );
  const check = async () => {
    if (active.current || phase !== "review") return;
    active.current = true;
    set("checking");
    for (const t of items) {
      if (!active.current) break;
      let result: Outcome = { message: "Skipped. Refresh Storage to check the destination and expiry." };
      if (canCheck(t, Date.now()) && t.review) {
        try {
          const { id, version } = await client.files({ op: "retryUploadCheck", id: t.id, revision: t.revision, review: t.review.proof });
          result = { message: "Saved", saved: viewer ? linkPath({ id, version, workspace: viewer.workspace.id }) : undefined };
        } catch (e) {
          result = failed(e);
        }
      }
      if (active.current) update((prev) => new Map(prev).set(t.id, result));
    }
    if (active.current) set("done");
    active.current = false;
  };
  const finish = () => {
    active.current = false;
    close();
  };
  return (
    <Modal
      open
      title={phase === "review" ? "Retry safety check?" : phase === "checking" ? "Checking files" : "Safety check results"}
      onClose={finish}
      footer={
        <>
          <Button onClick={finish}>{phase === "checking" ? "Stop after current file" : phase === "done" ? "Done" : "Cancel"}</Button>
          {phase === "review" && (
            <Button variant="primary" onClick={() => void check()}>
              {items.length === 1 ? "Check and save" : "Check and save " + items.length + " files"}
            </Button>
          )}
        </>
      }
    >
      <div className="files-recovery files-check-retry">
        {phase === "review" && (
          <p>Files will scan the stored bytes again and save each file that passes. Check where each file will go and who can open it.</p>
        )}
        {phase === "checking" && (
          <p role="status">
            {results.size} of {items.length} checked. Closing this window stops waiting files. The current check can still finish.
          </p>
        )}
        <ul aria-label="Uploads to check">
          {items.map((t, i) => {
            const result = results.get(t.id);
            return (
              <li key={t.id}>
                <div>
                  <strong dir="auto">{t.name}</strong>
                  <span>
                    {displayBytes(t.bytes)} · To {t.destination}
                  </span>
                  {phase === "review" && t.review && <NewFileAudience result={t.review} workspace={workspace} />}
                  {phase !== "review" && (
                    <span>{result?.message ?? (phase === "checking" && i === results.size ? "Checking…" : "Waiting")}</span>
                  )}
                </div>
                {result?.saved && (
                  <Link className="files-link" onClick={finish} to={result.saved}>
                    Open file
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
