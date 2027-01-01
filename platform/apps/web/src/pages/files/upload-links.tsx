import { Folder as JigFolder } from "@orbit/core/icons";
import { InlineAction } from "../../components/actions";
import { useEffect, useState } from "react";
import type { ReceiptCursor, UploadLinkReview } from "@admetos/contracts";
import { Button, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../lib/shell-context";
import { stamp } from "../../lib/format";
import { failed } from "./actions/feedback";
import { formatGrantTime } from "./access-time";
import { linkPath } from "./attachments";
import { displayBytes } from "./formats";
import { SymbolIcon } from "./symbol";
import "./upload-links.css";

const labels = { open: "Open", closed: "Closed", full: "Limit reached", expired: "Expired", paused: "Paused by policy" };
type Props = { folder: string; name: string; close: () => void; revoked: (id: string) => void };
function Pager({ pages, go, next }: { pages: ReceiptCursor[]; go: (a: ReceiptCursor[]) => void; next?: ReceiptCursor }) {
  if (!pages.length && !next) return null;
  return (
    <div className="files-inbox-buttons">
      <Button size="sm" disabled={!pages.length} onClick={() => go(pages.slice(0, -1))}>
        Previous
      </Button>
      <Button size="sm" disabled={!next} onClick={() => next && go([...pages, next])}>
        Next
      </Button>
    </div>
  );
}

function Totals({ request: q }: { request: UploadLinkReview }) {
  const live = q.state !== "closed" && q.state !== "expired";
  return (
    <div className="files-upload-totals">
      <div className="files-intake-line">
        <span data-state={q.state}>{labels[q.state]}</span>
        <small>
          {q.mine ? "Created by you" : "Created by a teammate"} · {stamp(q.created)}
        </small>
      </div>
      {q.note && <p dir="auto">{q.note}</p>}
      {live && (
        <div className="files-request-meters">
          <div>
            <strong>
              {q.remainingFiles.toLocaleString()} of {q.maxFiles.toLocaleString()} files left
            </strong>
            <meter value={q.maxFiles - q.remainingFiles} min="0" max={q.maxFiles} aria-label="File slots used" />
          </div>
          <div>
            <strong title={q.remainingBytes.toLocaleString() + " of " + q.maxBytes.toLocaleString() + " bytes left"}>
              {displayBytes(q.remainingBytes)} of {displayBytes(q.maxBytes)} left
            </strong>
            <meter value={q.maxBytes - q.remainingBytes} min="0" max={q.maxBytes} aria-label="Upload allowance used" />
          </div>
        </div>
      )}
      {live && q.reservedFiles > 0 && (
        <small>
          {displayBytes(q.reservedBytes)} reserved for {q.reservedFiles} {q.reservedFiles === 1 ? "transfer" : "transfers"} in progress
        </small>
      )}
      <div className="files-intake-line">
        <span>
          {q.received} received · {displayBytes(q.receivedBytes)}
          {q.blocked ? " · " + q.blocked + " blocked" : ""}
        </span>
        {q.state !== "closed" && (
          <small>
            {q.state === "expired" ? "Expired " : "Expires "}
            {formatGrantTime(q.expires)}
          </small>
        )}
      </div>
    </div>
  );
}

function Receipts({ folder, request, back, revoked }: { folder: string; request: string; back: () => void; revoked: Props["revoked"] }) {
  const client = useClient(),
    { viewer } = useShell();
  const [pages, go] = useState<ReceiptCursor[]>([]);
  const before = pages.at(-1);
  const [confirm, ask] = useState(false),
    [busy, wait] = useState(false),
    [error, report] = useState("");
  const result = useResource(
    "files:upload-receipts:" + folder + ":" + request + ":" + (before?.id ?? ""),
    (c) => c.files({ op: "uploadReceipts", folder, request, before }),
    "fresh",
  );
  const q = result.error ? undefined : result.data?.request;
  const active = q && q.state !== "closed" && q.state !== "expired";
  const [closed, setClosed] = useState(false);
  const refresh = result.reload;
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  async function revoke() {
    if (busy || closed) return;
    report("");
    wait(true);
    try {
      await client.driveUnshare(request);
      setClosed(true);
      ask(false);
      revoked(request);
      refresh();
    } catch (e) {
      report(failed(e, "Closing this upload link"));
      refresh();
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <div className="files-intake-line">
        <InlineAction type="button" className="files-link" onClick={back}>
          ‹ All upload links
        </InlineAction>
        <InlineAction type="button" className="files-link" onClick={refresh}>
          Refresh
        </InlineAction>
      </div>
      {result.error ? (
        <p role="alert">The link history is unavailable. Check your access and refresh.</p>
      ) : !result.data ? (
        <p role="status">Loading receipts…</p>
      ) : (
        <>
          <Totals request={result.data.request} />
          {active &&
            !closed &&
            (confirm ? (
              <div className="files-request-confirm" role="group" aria-label="Close this upload link">
                <strong>Close this upload link?</strong>
                <p>
                  This stops new uploads and cancels unfinished transfers. Files already received stay in the folder. A transfer in its
                  final checks may still arrive.
                </p>
                <div className="files-inbox-buttons">
                  <Button disabled={busy} onClick={() => ask(false)}>
                    Keep open
                  </Button>
                  <Button disabled={busy} variant="danger" onClick={() => void revoke()}>
                    Close link
                  </Button>
                </div>
              </div>
            ) : (
              <div className="files-inbox-buttons">
                <Button size="sm" onClick={() => ask(true)}>
                  Close upload link
                </Button>
              </div>
            ))}
          {closed && <p role="status">Upload link closed.</p>}
          {error && <p role="alert">{error}</p>}
          <h3>Receipts</h3>
          {!result.data.items.length ? (
            <p>No submissions received yet.</p>
          ) : (
            <ul className="files-receipt-list">
              {result.data.items.map((e, i) => (
                <li key={i}>
                  <SymbolIcon name={e.file ? "file" : "lock"} size={18} />
                  <div>
                    {e.file && viewer ? (
                      <a
                        className="files-link"
                        dir="auto"
                        target="_blank"
                        rel="noopener noreferrer"
                        href={linkPath({ workspace: viewer.workspace.id, id: e.file.id })}
                      >
                        {e.file.name}
                      </a>
                    ) : (
                      <span>{e.result === "blocked" ? "Blocked by file checks" : "No longer in this folder"}</span>
                    )}
                    <small>{stamp(e.at)}</small>
                  </div>
                  <span>{displayBytes(e.bytes)}</span>
                </li>
              ))}
            </ul>
          )}
          <Pager pages={pages} go={go} next={result.data.next} />
          <p>
            Receipts show the delivered size and time. A file link opens its current version. Blocked files and files moved out of this
            folder can’t be opened here.
          </p>
        </>
      )}
    </>
  );
}

function Requests({
  folder,
  pages,
  go,
  select,
}: {
  folder: string;
  pages: ReceiptCursor[];
  go: (v: ReceiptCursor[]) => void;
  select: (id: string) => void;
}) {
  const before = pages.at(-1);
  const result = useResource(
    "files:upload-links:" + folder + ":" + (before?.id ?? ""),
    (c) => c.files({ op: "uploadLinks", folder, before }),
    "fresh",
  );
  return (
    <>
      <div className="files-intake-line">
        <h3>Upload links</h3>
        <InlineAction className="files-link" type="button" onClick={result.reload}>
          Refresh
        </InlineAction>
      </div>
      {result.error ? (
        <p role="alert">Upload links are unavailable. Check your access and refresh.</p>
      ) : !result.data ? (
        <p role="status">Checking upload links…</p>
      ) : (
        <>
          {!result.data.items.length ? (
            <p className="files-notice">No upload links to review for this folder.</p>
          ) : (
            <>
              <p>Limits include transfers in progress. Available workspace storage and the per-file limit still apply.</p>
              <ul className="files-request-list">
                {result.data.items.map((q) => (
                  <li key={q.id}>
                    <Totals request={q} />
                    <div className="files-inbox-buttons">
                      <Button size="sm" onClick={() => select(q.id)}>
                        View receipts
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          <Pager pages={pages} go={go} next={result.data.next} />
          <p>History is available until 30 days after the scheduled expiry. You can copy the address only when you create the link.</p>
        </>
      )}
    </>
  );
}

export function UploadLinks({ folder, name, close, revoked }: Props) {
  const [pages, go] = useState<ReceiptCursor[]>([]);
  const [id, select] = useState("");
  return (
    <Modal open wide title="Upload history" onClose={close} footer={<Button onClick={close}>Done</Button>}>
      <section className="files-upload-history" aria-label="Folder upload history">
        <div className="files-request-heading">
          <JigFolder aria-hidden size={18} />
          <strong dir="auto">{name}</strong>
        </div>
        {id ? (
          <Receipts folder={folder} request={id} back={() => select("")} revoked={revoked} />
        ) : (
          <Requests folder={folder} pages={pages} go={go} select={select} />
        )}
      </section>
    </Modal>
  );
}
