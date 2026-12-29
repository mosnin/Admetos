import { Fragment, useEffect, useState } from "react";
import type { HeldSubmission } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { Button, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { displayBytes } from "./formats";

export function IndexDetails({ item, rows }: { item: DriveItem; rows?: boolean }) {
  const Row = rows ? "div" : Fragment;
  const client = useClient();
  const r = useResource("files:index:" + item.id + ":" + item.versionId, (c) => c.files({ op: "index", id: item.id }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
        <dd>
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
          {(info.status === "name" || info.interrupted) && item.mediaType !== "application/x-age" && !item.readOnly && (
            <button type="button" disabled={busy} className="files-link block" onClick={() => void retry()}>
              {info.interrupted ? "Resume indexing" : "Refresh index"}
            </button>
          )}
          {error && <span role="alert">{error}</span>}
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
