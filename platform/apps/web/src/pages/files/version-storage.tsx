import { InlineAction } from "../../components/actions";
import { useState } from "react";
import type { VersionStorage } from "@admetos/contracts";
import type { DriveFileDetail } from "../../client/types";
import { Button, InputField, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { displayBytes } from "./formats";
import { failed } from "./actions/feedback";
import "./restore-history.css";
type Version = DriveFileDetail["versions"][number];

function useStorage(id: string, version: string) {
  return useResource("files:version-storage:" + id + ":" + version, (c) => c.files({ op: "versionStorage", id, version }), "fresh");
}
function Facts({ data, version }: { data: VersionStorage; version: Version }) {
  const holds = [
    data.apps ? data.apps + " active app connection" + (data.apps === 1 ? "" : "s") : "",
    data.signatures ? "Signed record · kept with this file" : "",
    data.approvals ? data.approvals + " active approval" + (data.approvals === 1 ? "" : "s") : "",
    data.proposals ? data.proposals + " open suggestion" + (data.proposals === 1 ? "" : "s") : "",
    data.drafts ? data.drafts + " of your drafts" : "",
  ].filter(Boolean);
  return (
    <div className="files-version-storage">
      <dl>
        <div>
          <dt>Version size</dt>
          <dd>{displayBytes(data.bytes)}</dd>
        </div>
        <div>
          <dt>{version.current || data.pinned || data.undoUntil ? "Unique storage" : "Estimated space freed"}</dt>
          <dd>{displayBytes(data.exclusive)}</dd>
        </div>
      </dl>
      {data.exclusive < data.bytes && <p>Other stored versions use these bytes too. Removing this one would leave storage usage unchanged.</p>}
      {data.undoUntil && <p>Protected for batch undo until {stamp(data.undoUntil)}.</p>}
      {version.retained?.forApp && <p>Kept for {version.retained.forApp}.</p>}
      <p>{holds.length ? "References · " + holds.join(" · ") : "No active app grants, approvals, suggestions or personal drafts found."}</p>
      <p>Copied links and references outside Files may still point here.</p>
    </div>
  );
}
export function ReleaseEstimate({ id, version }: { id: string; version: Version }) {
  const info = useStorage(id, version.id);
  return info.error ? (
    <p role="alert">
      Couldn’t check storage.{" "}
      <InlineAction className="files-link" onClick={info.reload}>
        Retry
      </InlineAction>
    </p>
  ) : info.data ? (
    <Facts data={info.data} version={version} />
  ) : (
    <p>Checking references…</p>
  );
}
export function StorageAndRetention({ id, version, close, refresh }: { id: string; version: Version; close: () => void; refresh: () => void }) {
  const client = useClient();
  const info = useStorage(id, version.id);
  const [reason, describe] = useState(version.retained?.reason ?? "");
  const [term, period] = useState(version.retained?.until && !version.retained.undo ? "keep" : "");
  const [busy, wait] = useState(false),
    [error, report] = useState("");
  const canEdit = !info.error && info.data?.canChange;
  const save = async () => {
    if (!canEdit || busy || term === "keep") return;
    wait(true);
    try {
      await client.files({ op: "retention", id, version: version.id, reason, days: term ? Number(term) : null });
      info.reload();
      refresh();
      close();
    } catch (err) {
      report(failed(err, "Updating retention"));
    } finally {
      wait(false);
    }
  };
  return (
    <Modal
      open
      title={"Storage and retention · v" + version.version}
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Close
          </Button>
          {canEdit && (
            <Button variant="primary" disabled={busy || term === "keep"} onClick={save}>
              {info.data?.pinned ? "Update retention" : "Keep version"}
            </Button>
          )}
        </>
      }
    >
      <div className="files-rewind">
        {info.error ? (
          <p role="alert">
            Couldn’t check storage.{" "}
            <InlineAction className="files-link" onClick={info.reload}>
              Retry
            </InlineAction>
          </p>
        ) : info.data ? (
          <Facts data={info.data} version={version} />
        ) : (
          <p>Checking references…</p>
        )}
        {info.data?.pinned && (
          <p>
            Kept {info.data.expires ? "until " + stamp(info.data.expires) : "until released"}
            {info.data.reason ? " · " + info.data.reason : ""}
          </p>
        )}
        {canEdit && (
          <>
            <label>
              Keep this version
              <Select aria-label="Keep this version" value={term} onValueChange={(nextValue) => period(nextValue)}>
                {term === "keep" && <option value="keep">Choose a new period</option>}
                <option value="">Until released</option>
                {[7, 30, 90, 365].map((n) => (
                  <option key={n} value={n}>
                    {n} days from today
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Reason visible in history
              <InputField value={reason} placeholder="For example, approved budget" maxLength={200} onChange={(e) => describe(e.target.value)} />
            </label>
            <p>
              Retained versions count toward storage. When time runs out, the normal version limit applies again. Deleting the entire file
              permanently also removes retained versions.
            </p>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
