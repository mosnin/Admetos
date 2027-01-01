import { ExternalLink as JigExternalLink } from "@orbit/core/icons";
import { personalReaders, workspaceAudience } from "../../lib/files-destination";
import { useState } from "react";
import type { DriveRole, FileAccess, FileAccessSource } from "@admetos/contracts";
import type { DriveItem, DriveShareView } from "../../client/types";
import { Button, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { cap, formatGrantTime, remainingAccess, roleNames as labels, roleRank as order } from "./access-time";
import { useExpiry, ExpiryField } from "./expiry-field";
import { appName, left } from "../../lib/format";
import { useShell } from "../../shell";
import "./access.css";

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
  if (personal) return personalReaders;
  if (item.space === "private") return "Private unless shared directly or through a folder";
  if (item.space?.startsWith("team:"))
    return "Team members have access according to their library roles. Workspace managers also have access.";
  return workspaceAudience(workspace);
}
function via(report: Pick<FileAccess, "sources">) {
  return [...new Set(report.sources.map((s) => paths[s.via]))].join(", ");
}
function Routes({ report }: { report: FileAccess }) {
  const { viewer } = useShell();
  if (!report.sources.length) return null;
  return (
    <details className="files-permission-tree">
      <summary>Access sources ({report.sources.length})</summary>
      {report.libraryRole && <p>Team library role · {report.libraryRole}</p>}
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
                    <JigExternalLink aria-hidden size={12} />
                  </span>
                </a>
              )}
              {!!s.expiresAt && <span>Expires {formatGrantTime(s.expiresAt)}</span>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
function ExpirationOutcome({ report, expires, omit }: { report: FileAccess; expires: string; omit?: string }) {
  const later = remainingAccess(report, omit, expires);
  return (
    <span className="files-expiry-outcome">
      At {formatGrantTime(expires)} · <strong>{labels[later.role]}</strong>
      {later.sources.length ? " through " + via(later) : ""}. Based on current memberships and grant dates.
    </span>
  );
}
function Ceiling({ report }: { report: FileAccess }) {
  if (!report.ceiling) return null;
  return (
    <span className="files-expiry-outcome">
      Their {report.libraryRole} role sets the access limit in this library. A higher direct grant could apply after membership changes.
    </span>
  );
}
export function AccessLine({
  id,
  user,
  agent,
  proposed,
  expires,
}: {
  id: string;
  user?: string;
  agent?: string;
  proposed?: DriveRole;
  expires?: string | null;
}) {
  const r = useResource(
    "files:access:" + id + ":" + (user ?? agent ?? "self"),
    (c) => c.files({ op: "access", id, user, agent, explain: true }),
    "fresh",
  );
  if (!r.data || r.error)
    return <span className="files-access-line">{r.error ? "Couldn’t verify current access." : "Checking access…"}</span>;
  const report = r.data;
  const role = report.role;
  const stronger = proposed && order[role] > order[proposed];
  return (
    <div className="files-access-line">
      <div role="status">
        <strong>
          {user || agent ? "Current access · " : ""}
          {labels[role]}
        </strong>
        {report.sources.length > 0 && " through " + via(report) + ". "}
        {stronger && <b>A lower direct role won’t reduce this access.</b>}
        {proposed && <span className="files-proposed-access">After sharing · {labels[cap(report, stronger ? role : proposed)]}</span>}
        <Ceiling report={report} />
        {expires && <ExpirationOutcome report={report} expires={expires} />}
        {agent && <span className="files-expiry-outcome">An agent also needs an active connection with the right permissions.</span>}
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
  const expiration = useExpiry(s.expiresAt);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const user = s.kind === "person" ? s.ref : null;
  const agent = s.kind === "agent" ? s.ref : null;
  const report = useResource(
    "files:grant:" + id + ":" + s.id + ":" + revision,
    async (c) => (user || agent ? c.files({ op: "access", id, ...(agent ? { agent } : { user: user! }), explain: true }) : null),
    "fresh",
  );
  const effective = report.error ? null : report.data;
  const after = effective?.without[s.id];
  const change = async () => {
    if (expiration.error || s.role === "upload" || busy) return;
    setError("");
    setBusy(true);
    try {
      await client.files({
        op: "updateShare",
        id: s.id,
        role,
        expiresAt: expiration.value,
        expected: { role: s.role, expiresAt: s.expiresAt },
      });
      setEditing(false);
      reload?.();
      report.reload();
    } catch {
      setError("Couldn’t update access. Review the latest role and expiration.");
      report.reload();
      reload?.();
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
          {s.expiresAt && !effective && <span className="files-expiry-outcome">{formatGrantTime(s.expiresAt)}</span>}
        </span>
        {named && reload && (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              setError("");
              setRole(s.role === "upload" ? "viewer" : s.role);
              expiration.reset(s.expiresAt);
              setEditing(!editing);
            }}
          >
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
          <strong>Effective · {labels[effective.role]}</strong>
          {effective.sources.length ? " through " + via(effective) : ""}.
          {after !== undefined && <span> After removal · {labels[after].toLowerCase()}.</span>}
          <Ceiling report={effective} />
          {(editing ? expiration.value : s.expiresAt) && (
            <ExpirationOutcome report={effective} expires={(editing ? expiration.value : s.expiresAt)!} omit={s.id} />
          )}
          {agent && <span className="files-expiry-outcome">Agent access also depends on its connection and permissions.</span>}
        </p>
      )}
      {effective && <Routes report={effective} />}
      {editing && after && effective && (
        <p className="files-effective">
          After change · {labels[cap(effective, order[role] > order[after] ? role : after)].toLowerCase()}.{" "}
          {order[after] > order[role] ? "Another source still gives higher access." : ""}
        </p>
      )}
      {(user || agent) && report.error && <p>Access couldn’t be verified. Folder or workspace access may remain.</p>}
      {editing && (
        <div className="files-change">
          <label>
            Direct role
            <Select value={role} onValueChange={(nextValue) => setRole(nextValue as DriveRole)}>
              <option value="viewer">Viewer</option>
              <option value="commenter">Commenter</option>
              <option value="editor">Editor</option>
            </Select>
          </label>
          <ExpiryField label="Change expiration" state={expiration} original={s.expiresAt} />
          {after && order[after] > order[role] && <span>Other access still applies.</span>}
          <Button size="sm" loading={busy} disabled={!!expiration.error} onClick={() => void change()}>
            Save
          </Button>
          {error && <span role="alert">{error}</span>}
        </div>
      )}
    </li>
  );
}
