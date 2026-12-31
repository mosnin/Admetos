import { RowAction } from "../../components/actions";
import { useState } from "react";
import { Link } from "react-router";
import type { FileApproval } from "@admetos/contracts";
import { Button } from "../../components/ui";
import { useResource } from "../../lib/data";
import { stamp } from "../../lib/format";
import { useShell } from "../../shell";
import { linkPath } from "./attachments";
import "./approvals.css";

export const outcomes: Record<FileApproval["state"], string> = {
  pending: "Waiting",
  approved: "Approved",
  changes: "Changes requested",
  canceled: "Canceled",
  superseded: "Version changed",
  expired: "Expired",
  retired: "Approval retired",
};
const tabs = { mine: "For me", sent: "Requested by me", closed: "Decisions" };
type Tab = keyof typeof tabs;

export function ApprovalQueue({ compact = false }: { compact?: boolean }) {
  const { viewer } = useShell();
  const [tab, setTab] = useState<Tab>("mine");
  const [offset, go] = useState(0);
  const active = !!viewer && !viewer.workspace.personal;
  // The Approvals page can mount before the shell has a viewer. Never
  // reuse a placeholder or another account's queue when identity resolves.
  const data = useResource(
    active ? ["files:approval-queue", viewer.person.id, viewer.workspace.id, tab, offset].join(":") : "files:approval-queue:inactive",
    (c) => active ? c.files({ op: "approvalQueue", view: tab, offset }) : Promise.resolve({ items: [], next: undefined }),
    "fresh",
  );
  if (!active || !viewer) return null;
  const rows = data.error ? undefined : data.data?.items;
  if (compact && !offset && !data.error && !rows?.length) return null;
  return (
    <section className="files-approval-queue" aria-label="File approvals">
      <div className="files-approval-bar">
        <h3>File approvals</h3>
        {!compact && (
          <div>
            {(Object.keys(tabs) as Tab[]).map((t) => (
              <RowAction
                key={t}
                aria-pressed={tab === t}
                onClick={() => {
                  go(0);
                  setTab(t);
                }}
              >
                {tabs[t]}
              </RowAction>
            ))}
          </div>
        )}
        <RowAction type="button" onClick={data.reload}>
          Refresh
        </RowAction>
      </div>
      {data.error ? (
        <p role="alert">Couldn’t check approvals. Refresh to retry.</p>
      ) : !rows ? (
        <p role="status">Checking files…</p>
      ) : rows.length ? (
        <ul>
          {rows.map(({ review: r, file, name }) => (
            <li key={r.id}>
              <Link to={linkPath({ id: file, workspace: viewer.workspace.id, version: r.version }) + "&details=1"}>
                <span>
                  <strong>{name}</strong> · v{r.number}
                  <small>{r.note || "Requested review"}</small>
                </span>
                <span>
                  {r.state === "pending" ? (r.mayVote ? "Review file" : "Waiting for reviewers") : outcomes[r.state]}
                  <small>{r.state === "pending" ? "Due " + stamp(r.due) : stamp(r.created)}</small>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p>
          {offset
            ? "No accessible files on this page."
            : tab === "mine"
              ? "No files need your approval."
              : tab === "sent"
                ? "You have no open requests."
                : "No decisions yet."}
        </p>
      )}
      {(offset > 0 || data.data?.next !== undefined) && (
        <div className="files-approval-actions">
          <Button size="sm" disabled={!offset} onClick={() => go(Math.max(0, offset - 20))}>
            Previous
          </Button>
          <Button size="sm" disabled={data.data?.next === undefined} onClick={() => go(data.data?.next ?? 0)}>
            Next
          </Button>
        </div>
      )}
    </section>
  );
}
