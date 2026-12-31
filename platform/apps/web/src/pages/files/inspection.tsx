import { InlineAction } from "../../components/actions";
import { Fragment, useEffect, useState } from "react";
import type { HeldSubmission } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { Button, CheckField, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { displayBytes } from "./formats";

export function IndexDetails({ item, rows }: { item: DriveItem; rows?: boolean }) {
  const Row = rows ? "div" : Fragment;
  const client = useClient();
  const r = useResource("files:index:" + item.id + ":" + item.versionId, (c) => c.files({ op: "index", id: item.id }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, open] = useState(false);
  const info = r.data;
  useEffect(() => {
    if (info?.status !== "pending") return;
    const timer = setTimeout(r.reload, 4000);
    return () => clearTimeout(timer);
  }, [info, r.reload]);
  const retry = async () => {
    setBusy(true);
    setError("");
    try {
      r.set(await client.files({ op: "index", id: item.id, retry: true }));
    } catch {
      setError("Unable to refresh the index.");
    } finally {
      setBusy(false);
    }
  };
  if (!info || r.error)
    return (
      <Row>
        <dt>Search</dt>
        <dd>{r.error ? "Status unavailable" : "Checking…"}</dd>
      </Row>
    );
  return (
    <>
      <Row>
        <dt>Search</dt>
        <dd aria-live="polite" aria-atomic="true">
          {info.status === "pending"
            ? info.goal
              ? "Indexing… " + displayBytes(info.bytes) + " of " + displayBytes(info.goal)
              : "Indexing…"
            : info.status === "name"
              ? info.interrupted
                ? "Name only · Indexing paused"
                : "Name only"
              : info.status === "partial"
                ? "Partial text · " +
                  displayBytes(info.bytes) +
                  (info.interrupted ? " · Indexing paused" : info.bytes >= info.max ? " · Search limit reached" : "")
                : "Searchable text · " + displayBytes(info.bytes)}
          {info.recognizedPages ? (
            <span className="block">
              {item.mediaType === "application/pdf"
                ? "Recognized text on " + info.recognizedPages + (info.recognizedPages === 1 ? " page" : " pages")
                : "Recognized image text"}
            </span>
          ) : info.recognitionFailed ? (
            <span className="block">No text recognized</span>
          ) : null}
          {info.canRecognize && item.versionId && !item.readOnly && (
            <InlineAction
              disabled={busy}
              className="files-link block"
              type="button"
              onClick={() => {
                setError("");
                open(true);
              }}
            >
              Recognize text
            </InlineAction>
          )}
          {((!info.canRecognize && info.status === "name") || info.interrupted) &&
            item.mediaType !== "application/x-age" &&
            !item.readOnly && (
              <InlineAction type="button" disabled={busy} className="files-link block" onClick={() => void retry()}>
                {info.interrupted ? "Resume indexing" : "Refresh index"}
              </InlineAction>
            )}
          {error && !review && <span role="alert">{error}</span>}
          {review && item.versionId && (
            <Modal open title="Make text searchable?" onClose={() => !busy && open(false)}>
              <div className="files-form-stack" style={{ textAlign: "left" }}>
                <p>
                  Read <strong dir="auto">{item.name}</strong> with the private text recognition service.
                  {item.mediaType === "application/pdf" ? " Files checks the first eight pages and keeps any embedded text." : ""}
                </p>
                <p>
                  People who can open the file or an identical copy in this workspace can search the recognized words. The original stays
                  unchanged. Recognition works best with clear English text.
                </p>
                {error && <p role="alert">{error}</p>}
                <div className="files-form-footer">
                  <Button disabled={busy} onClick={() => open(false)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    loading={busy}
                    onClick={async () => {
                      setBusy(true);
                      setError("");
                      try {
                        r.set(await client.files({ op: "recognize", id: item.id, version: item.versionId!, confirm: true }));
                        open(false);
                      } catch {
                        setError("Couldn’t start recognition. Reopen the file and check your access.");
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Start recognition
                  </Button>
                </div>
              </div>
            </Modal>
          )}
        </dd>
      </Row>
      <Row>
        <dt>Inspection</dt>
        <dd>
          {info.inspection === "managed"
            ? "Managed scanner"
            : info.inspection === "basic-stream"
              ? "Basic checks · streamed"
              : "Basic file checks"}
          {item.mediaType === "application/x-age" && " · Encrypted envelope only"}
        </dd>
      </Row>
    </>
  );
}

export function RecognitionSettings({ close }: { close: () => void }) {
  const client = useClient();
  const settings = useResource("files:recognition", (c) => c.files({ op: "recognition" }), "fresh");
  const [chosen, choose] = useState<boolean>();
  const [busy, wait] = useState(false);
  const [error, report] = useState("");
  const current = settings.data;
  const automatic = chosen ?? current?.automatic ?? false;
  const save = async () => {
    if (!current) return;
    wait(true);
    try {
      settings.set(await client.files({ op: "recognition", set: { automatic, revision: current.revision } }));
      close();
    } catch {
      choose(undefined);
      settings.reload();
      report("Couldn’t save. Check the latest setting and your workspace role.");
    } finally {
      wait(false);
    }
  };
  return (
    <Modal open title="Text recognition" onClose={() => !busy && close()}>
      <div className="files-form-stack">
        {settings.error ? (
          <p role="alert">Couldn’t load the workspace setting.</p>
        ) : !current ? (
          <p role="status">Checking settings…</p>
        ) : (
          <>
            <p>Find words inside images and scanned PDFs. Editors can request recognition from a file’s Details panel.</p>
            <CheckField disabled={!current.available || busy} checked={automatic} onChange={(e) => choose(e.target.checked)} label="Automatically recognize new uploads in this workspace" />
            <p>
              The private service reads supported images and up to eight PDF pages. Each file can be up to 20 MiB. Recognition works best
              with clear English text.
            </p>
            <p>Search follows file access. Changing this setting leaves existing searchable text and original files intact.</p>
            {!current.available && <p role="alert">The recognition service is unavailable.</p>}
          </>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="files-form-footer">
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} disabled={!current?.available || automatic === current.automatic} loading={busy}>
            Save setting
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function Quarantine({ tick, refresh }: { tick: number; refresh: () => void }) {
  const client = useClient();
  const resource = useResource("files:inspection:" + tick, (c) => c.files({ op: "quarantine" }));
  const [held, setHeld] = useState<HeldSubmission>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const act = async (item: HeldSubmission, action: "discard" | "retry") => {
    setBusy(true);
    setError("");
    try {
      await client.files({ op: "inspectUpload", action, id: item.id });
      refresh();
    } catch {
      setError("Couldn’t finish this check. The item has not been released.");
    } finally {
      setHeld(undefined);
      resource.reload();
      setBusy(false);
    }
  };
  const data = resource.data;
  return (
    <details className="files-quarantine" open={!!data?.items.length || data?.engine === "required" || undefined}>
      <summary>Upload checks {data?.items.length ? "· " + data.items.length + " to review" : ""}</summary>
      {resource.error ? (
        <Button size="sm" onClick={resource.reload}>
          Retry
        </Button>
      ) : (
        data && (
          <>
            <p>
              {data.engine === "managed"
                ? "The managed scanner checks the full upload before publication."
                : data.engine === "required"
                  ? "Public uploads are held until the required scanner is available."
                  : "Public requests check file signatures and a test pattern across the stream. No managed malware scanner is connected."}
            </p>
            {!!data.items.length && (
              <p>Held files use reserved storage. Only a completed check can release them. Blocked files can only be discarded.</p>
            )}
            {data.items.map((item) => (
              <div key={item.id}>
                <span>
                  {item.name}
                  <small>
                    {item.state === "waiting" ? "Awaiting scan" : "Blocked"} · {displayBytes(item.bytes)} ·{" "}
                    {new Date(item.at).toLocaleString()}
                  </small>
                </span>
                {item.state === "waiting" && (
                  <Button size="sm" disabled={busy} onClick={() => void act(item, "retry")}>
                    Retry check
                  </Button>
                )}
                <Button size="sm" disabled={busy} onClick={() => setHeld(item)}>
                  Discard
                </Button>
              </div>
            ))}
            {error && <p role="alert">{error}</p>}
            {held && (
              <Modal
                open
                onClose={() => setHeld(undefined)}
                title="Discard upload?"
                footer={
                  <>
                    <Button onClick={() => setHeld(undefined)}>Cancel</Button>
                    <Button variant="danger" loading={busy} onClick={() => void act(held, "discard")}>
                      Discard permanently
                    </Button>
                  </>
                }
              >
                This permanently removes {held.name} and releases its storage.
              </Modal>
            )}
          </>
        )
      )}
    </details>
  );
}
