import { useEffect, useRef, useState } from "react";
import { useClient } from "../../lib/data";
import { planUnpack, unpack, type ArchiveDestination, type UnpackPlan } from "./unpack";
import { Button, Modal } from "../../components/ui";
import { displayBytes } from "./formats";
import { memberLimit, safePath, type Archive } from "./archive";

export function ArchiveView({
  archive,
  save,
  name,
  destination,
}: {
  archive: Archive;
  save?: (file: File) => void;
  name: string;
  destination?: ArchiveDestination;
}) {
  const client = useClient();
  const [plan, setPlan] = useState<UnpackPlan>();
  const [count, setCount] = useState(0);
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const [at, setAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [page, setPage] = useState(0);
  const entries = [...archive.entries.values()];
  const children = new Set<string>();
  for (const entry of entries) {
    if (!entry.filename.startsWith(at) || entry.filename === at) continue;
    const name = entry.filename.slice(at.length);
    const slash = name.indexOf("/");
    children.add(slash < 0 ? name : name.slice(0, slash + 1));
  }
  const names = [...children].sort((a, b) => Number(b.endsWith("/")) - Number(a.endsWith("/")) || a.localeCompare(b));
  const go = (path: string) => {
    setPage(0);
    setAt(path);
    setError("");
  };
  const read = async (name: string, keep: boolean) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const data = await archive.read(at + name);
      const file = new File([data], name, { type: "application/octet-stream" });
      if (keep && save) save(file);
      else {
        const anchor = document.createElement("a");
        const url = URL.createObjectURL(file);
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
    } catch {
      setError("Could not extract this file. Download the original archive to continue.");
    } finally {
      setBusy(false);
    }
  };
  const inspect = () => {
    setError("");
    setCount(0);
    try {
      setPlan(planUnpack(archive, name));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Cannot extract this ZIP.");
    }
  };
  const extractAll = async () => {
    if (!destination || !plan || busy) return;
    setBusy(true);
    try {
      const usage = await client.driveUsage();
      if (!active.current) return;
      if (usage.writesHeld && usage.bytes+(usage.reservedBytes??0)+plan.bytes>(usage.freeBytes??0)) {
        setError("Uploads are paused. Check workspace billing before extracting files.");
        return;
      }
      if (usage.quota - usage.bytes - (usage.reservedBytes ?? 0) < plan.bytes) {
        setError("There isn’t enough storage to extract this ZIP. Free up space or save individual files.");
        return;
      }
      const selected = await unpack(archive, plan, setCount);
      if (active.current) destination.save(selected);
    } catch {
      setError("Couldn’t prepare the folder. No files were added. Download the original ZIP or save individual files.");
    } finally {
      setPlan(undefined);
      setBusy(false);
    }
  };
  return (
    <div className="files-reader">
      {plan && (
        <Modal
          title="Extract all files?"
          open
          onClose={() => {
            if (!busy) setPlan(undefined);
          }}
          footer={
            <>
              <Button disabled={busy} onClick={() => setPlan(undefined)}>
                Cancel
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void extractAll()}>
                Extract files
              </Button>
            </>
          }
        >
          <p>
            Create <strong className="break-words">{plan.folder}</strong> in {destination?.label} and upload its contents. The original ZIP stays in
            place.
          </p>
          <p className="mt-3 text-muted-foreground" role="status">
            {busy
              ? "Preparing " + count + " of " + plan.files.length
              : plan.files.length + (plan.files.length === 1 ? " file" : " files") + " · " + displayBytes(plan.bytes)}
          </p>
        </Modal>
      )}
      <div className="files-reader-tools">
        {!at && destination && entries.length > 0 && (
          <Button size="sm" disabled={busy} onClick={inspect}>
            Extract all
          </Button>
        )}
        {at && (
          <Button size="sm" onClick={() => go(at.slice(0, at.lastIndexOf("/", at.length - 2) + 1))}>
            ‹ Back
          </Button>
        )}
        <span className="max-w-full truncate">
          {at || "Archive"} · {names.length.toLocaleString()} {names.length === 1 ? "item" : "items"}
        </span>
        {names.length > 100 && (
          <>
            <Button size="sm" disabled={!page} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <span>
              {page + 1} of {Math.ceil(names.length / 100)}
            </span>
            <Button size="sm" disabled={(page + 1) * 100 >= names.length} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="files-warning">
          {error}
        </p>
      )}
      <div className="files-reader-body">
        <ul className="files-archive">
          {names.slice(page * 100, (page + 1) * 100).map((name) => {
            const entry = archive.entries.get(at + name);
            const folder = name.endsWith("/");
            const issue = !safePath(at + name)
              ? "Unsupported path"
              : entry?.encrypted
                ? "Encrypted"
                : entry && entry.uncompressedSize > memberLimit
                  ? "Download the ZIP to extract"
                  : null;
            return (
              <li key={name}>
                {folder ? (
                  <button disabled={!!issue} onClick={() => go(at + name)}>
                    {name.slice(0, -1) || "/"} ›
                  </button>
                ) : (
                  <span>{name}</span>
                )}
                {issue ? (
                  <small>{issue}</small>
                ) : (
                  !folder &&
                  entry && (
                    <>
                      <small>{displayBytes(entry.uncompressedSize)}</small>
                      <Button size="sm" disabled={busy} onClick={() => void read(name, false)}>
                        Download
                      </Button>
                      {save && (
                        <Button size="sm" disabled={busy} onClick={() => void read(name, true)}>
                          Save to Files
                        </Button>
                      )}
                    </>
                  )
                )}
              </li>
            );
          })}
        </ul>
        {!names.length && <p className="files-message">This archive folder is empty.</p>}
      </div>
    </div>
  );
}
