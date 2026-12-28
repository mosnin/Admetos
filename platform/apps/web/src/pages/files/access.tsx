import { useState } from "react";
import type { DriveRole, FileAccess, FileAccessSource } from "@admetos/contracts";
import type { DriveItem, DriveShareView } from "../../client/types";
import { Button, inputCls } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { appName, left } from "../../lib/format";
import { useShell } from "../../shell";
import { SymbolIcon } from "./symbol";
import "./access.css";

const labels = { viewer: "Can view", commenter: "Can comment", editor: "Can edit", none: "No access", upload: "Can upload" };
const order = { none: 0, viewer: 1, commenter: 2, editor: 3 };
const paths: Record<FileAccessSource["via"], string> = {
  workspace: "workspace membership",
  private: "private space",
  team: "team space",
  teamGrant: "team grant",
  teamFolder: "team grant on a parent folder",
  app: "app management",
  direct: "direct grant",
  folder: "parent folder",
  archive: "archived team",
  group: "workspace grant",
  invite: "invitation",
};

export function baseAudience(item: DriveItem, workspace: string, personal: boolean) {
  if (item.sharedSpace) return "Shared from another person’s folder";
  if (item.app !== "drive") return appName(item.app) + " and workspace managers";
  if (personal || item.space === "private") return "Private unless shared directly or through a folder";
  if (item.space?.startsWith("team:")) return "Team members have access according to their library roles. Workspace managers also have access.";
  return workspace + " members can edit";
}
function via(report: FileAccess) {
  return [...new Set(report.sources.map((s) => paths[s.via]))].join(", ");
}
function Routes({ report }: { report: FileAccess }) {
  const { viewer } = useShell();
  if (!report.sources.length) return null;
  return (
    <details className="files-permission-tree">
      <summary>Access sources ({report.sources.length})</summary>
      {report.libraryRole&&<p>Team library role · {report.libraryRole}</p>}
      <ul>
        {report.sources.map((s, i) => {
          const place = report.locations?.[i];
          return (
            <li key={i}>
              <div>
                <b>{s.via === "direct" ? "Direct share" : paths[s.via][0]!.toUpperCase() + paths[s.via].slice(1)}</b> · {labels[s.role]}
              </div>
              {place && viewer && (
                <a
                  className="files-link"
                  target="_blank"
                  rel="noopener noreferrer"
                  href={"/files?" + new URLSearchParams({ folder: place.id, workspace: viewer.workspace.id })}
                >
                  Open <bdi>{place.name}</bdi>{" "}
                  <span aria-hidden>
                    <SymbolIcon name="external" size={12} />
                  </span>
                </a>
              )}
              {!!s.expiresAt && <span>Expires {new Date(s.expiresAt).toLocaleString()}</span>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
export function AccessLine({ id, user, proposed }: { id: string; user?: string; proposed?: DriveRole }) {
  const r = useResource("files:access:" + id + ":" + (user ?? "self"), (c) => c.files({ op: "access", id, user, explain: true }));
  if (!r.data || r.error) return <span className="files-access-line">{r.error ? "Couldn’t verify current access." : "Checking access…"}</span>;
  const report = r.data;
  const role = report.role;
  const stronger = proposed && order[role] > order[proposed];
  return (
    <div className="files-access-line">
      <div role="status">
        <strong>
          {user ? "Current access · " : ""}
          {labels[role]}
        </strong>
        {report.sources.length > 0 && " through " + via(report) + ". "}
        {stronger && <b>A lower direct role won’t reduce this access.</b>}
        {proposed && <span> After sharing · {labels[stronger ? role : proposed].toLowerCase()}.</span>}
      </div>
      <Routes report={report} />
    </div>
  );
}

export function Grant({
  id,
  grant: s,
  revision,
  name,
  onRemove,
  reload,
}: {
  id: string;
  grant: DriveShareView;
  revision: string;
  name: string;
  onRemove?: (s: DriveShareView) => void;
  reload?: () => void;
}) {
  const client = useClient();
  const { viewer } = useShell();
  const [editing, setEditing] = useState(false);
  const [role, setRole] = useState<DriveRole>(s.role === "upload" ? "viewer" : s.role);
  const [expiration, setExpiration] = useState(s.expiresAt?.slice(0, 10) ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const user = s.kind === "person" ? s.ref : null;
  const report = useResource("files:grant:" + id + ":" + s.id + ":" + revision, async (c) =>
    user ? c.files({ op: "access", id, user, explain: true }) : null,
  );
  const effective = report.error ? null : report.data;
  const after = effective?.without[s.id];
  const change = async () => {
    setError("");
    setBusy(true);
    try {
      await client.files({
        op: "updateShare",
        id: s.id,
        role,
        expiresAt: expiration ? new Date(expiration + "T23:59:59.999Z").toISOString() : null,
      });
      setEditing(false);
      reload?.();
      report.reload();
    } catch {
      setError("Couldn’t update access. Check the expiration and try again.");
    } finally {
      setBusy(false);
    }
  };
  const named = s.kind !== "link" && (s.kind !== "workspace" || s.ref === viewer?.workspace.id);
  return (
    <li className="files-grant">
      <div>
        <span className="min-w-0 flex-1">
          <strong className="block truncate">{name}</strong>
          <span>
            {s.kind === "link" ? "" : "Direct · "}
            {labels[s.role]}
            {s.expiresAt ? " · " + left(s.expiresAt) : ""}
          </span>
        </span>
        {named && reload && (
          <Button size="sm" variant="ghost" onClick={() => setEditing(!editing)}>
            {editing ? "Cancel" : "Change"}
          </Button>
        )}
        {onRemove && !editing && (
          <Button size="sm" variant="ghost" onClick={() => onRemove(s)}>
            Remove
          </Button>
        )}
      </div>
      {effective && (
        <p className="files-effective">
          <strong>Effective · {labels[effective.role]}</strong> through {via(effective)}.
          {after !== undefined && <span> After removal · {labels[after].toLowerCase()}.</span>}
        </p>
      )}
      {effective && <Routes report={effective} />}
      {editing && after && (
        <p className="files-effective">
          After change · {labels[order[role] > order[after] ? role : after].toLowerCase()}.{" "}
          {order[after] > order[role] ? "Another source still gives higher access." : ""}
        </p>
      )}
      {user && report.error && <p>Member access couldn’t be verified. Folder or workspace access may remain.</p>}
      {editing && (
        <div className="files-change">
          <label>
            Direct role
            <select className={inputCls} value={role} onChange={(e) => setRole(e.target.value as DriveRole)}>
              <option value="viewer">Viewer</option>
              <option value="commenter">Commenter</option>
              <option value="editor">Editor</option>
            </select>
          </label>
          <label>
            Expires at end of day (UTC)
            <input
              className={inputCls}
              type="date"
              min={new Date().toISOString().slice(0, 10)}
              value={expiration}
              onChange={(e) => setExpiration(e.target.value)}
            />
          </label>
          {after && order[after] > order[role] && <span>Other access still applies.</span>}
          <Button size="sm" loading={busy} onClick={() => void change()}>
            Save
          </Button>
          {error && <span role="alert">{error}</span>}
        </div>
      )}
    </li>
  );
}
