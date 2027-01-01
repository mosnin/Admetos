import { InlineAction } from "../../components/actions";
import { type DownloadRequest, partUrl } from "./actions/requests";
import { useClient } from "../../lib/data";
import { useState, useEffect, useMemo } from "react";
import { ClientError } from "../../client/port";
import { Button, Modal, Select } from "../../components/ui";
import { displayBytes } from "./formats";
import { stamp } from "../../lib/format";

import "./download-parts.css";

export { type DownloadRequest, partUrl } from "./actions/requests";

type Size = 128 | 512 | 1024 | 2048;

export function ArchiveDownload({ request, close }: { request: DownloadRequest; close: () => void }) {
  const client = useClient();
  const [plan, show] = useState(request.plan);
  const [size, limit] = useState<Size>(2048);
  const [retry, refresh] = useState(0);
  const [error, report] = useState("");
  const [expired, setExpired] = useState(false);
  const [started, mark] = useState<Set<number>>(new Set());
  const single = plan?.entries.filter((e) => e.individual) ?? [];
  const [options, track] = useState({size, retry, request});
  if (size !== options.size || retry !== options.retry || request !== options.request) {
    track({size, retry, request});
    setExpired(false);
    report("");
    show(size === 2048 && !retry ? request.plan : undefined);
    mark(new Set());
  }
  useEffect(() => {
    if (size === 2048 && !retry && request.plan) return;
    let live = true;
    client.files({ op: "archivePlan", ids: request.ids, mib: size }).then(
      (next) => {
        if (live) show(next);
      },
      (error) => {
        if (live)
          report(
            error instanceof ClientError && error.code === "too_large"
              ? "This export is too large. Select fewer folders or increase part size."
              : "Couldn’t prepare these files. Check your access and try again.",
          );
      },
    );
    return () => {
      live = false;
    };
  }, [size, retry, request, client]);
  useEffect(() => {
    if (!plan) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(Date.parse(plan.expires) - Date.now(), 0));
    return () => clearTimeout(timer);
  }, [plan]);
  const manifest = useMemo(
    () =>
      plan
        ? JSON.stringify(
            {
              expires: plan.expires,
              parts: plan.parts,
              omitted: plan.skipped,
              entries: plan.entries.map(({ individual, ...entry }) => ({ ...entry, ...(individual ? { separateDownload: true } : {}) })),
            },
            null,
            2,
          )
        : null,
    [plan],
  );
  const download = () => {
    if (!manifest) return;
    const url = URL.createObjectURL(new Blob([manifest], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "Files manifest.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  return (
    <Modal
      open
      wide
      title="Prepare download"
      onClose={close}
      footer={
        <>
          {!!manifest && !expired && <Button onClick={download}>Save manifest</Button>}
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className="files-export">
        <div className="files-export-row">
          <label>
            ZIP part size
            <Select
              value={size}
              onValueChange={(nextValue) => {
                limit(Number(nextValue) as Size);
                refresh(retry + 1);
              }}
            >
              <option value={128}>128 MiB</option>
              <option value={512}>512 MiB</option>
              <option value={1024}>1 GiB</option>
              <option value={2048}>2 GiB</option>
            </Select>
          </label>
          <InlineAction className="files-link" onClick={() => refresh(retry + 1)}>
            Refresh plan
          </InlineAction>
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : expired ? (
          <p role="alert">This plan expired. Refresh to check the files again.</p>
        ) : !plan ? (
          <p role="status">Checking sizes, folders and access…</p>
        ) : (
          <>
            <div className="files-export-summary">
              <strong>
                {plan.files} {plan.files === 1 ? "file" : "files"} · {plan.folders} {plan.folders === 1 ? "folder" : "folders"} ·{" "}
                {displayBytes(plan.bytes)}
              </strong>
              <p>
                {plan.parts.length} ZIP {plan.parts.length === 1 ? "part" : "parts"} · {single.length} separate · {plan.skipped} omitted
              </p>
            </div>
            {!!plan.skipped && <p role="alert">Some items are unavailable or haven’t cleared inspection. They won’t be included.</p>}
            <p>
              Download each part and extract it into the same folder. Each ZIP lists what it contains and how many items changed or became
              unavailable. Links expire {stamp(plan.expires)}.
            </p>
            {plan.parts.length > 1 && <p>Parts hold up to 80 entries so Files can check access again as each item is read.</p>}
            <ul aria-label="Download parts">
              {plan.parts.map((part) => (
                <li key={part.number}>
                  <div>
                    <strong>Part {part.number}</strong>
                    <small>
                      {part.files} {part.files === 1 ? "file" : "files"} · {part.folders} {part.folders === 1 ? "folder" : "folders"} ·{" "}
                      {displayBytes(part.bytes)}
                    </small>
                  </div>
                  <a
                    href={partUrl(plan, part.number)}
                    download
                    onClick={() => mark(new Set(started).add(part.number))}
                    aria-label={"Download part " + part.number}
                  >
                    {started.has(part.number) ? "Download again" : "Download ZIP"}
                  </a>
                </li>
              ))}
            </ul>
            {started.size > 0 && (
              <p role="status">
                {started.size} of {plan.parts.length} ZIP downloads started. Check your browser for completion.
              </p>
            )}
            {single.length > 0 && (
              <>
                <h3>Larger than this part size</h3>
                <p>Download these originals separately. Their folder paths are in the manifest.</p>
                <ul>
                  {single.map((item) => (
                    <li key={item.path}>
                      <div>
                        <strong>{item.path}</strong>
                        <small>{displayBytes(item.bytes)}</small>
                      </div>
                      <a download href={client.driveContentUrl(item.individual!.id, { version: item.individual!.version, download: true })}>
                        Download original
                      </a>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
