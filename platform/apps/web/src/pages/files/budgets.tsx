import type { StorageBudget } from "@admetos/contracts";
import { useState } from "react";
import { Button, Input, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../lib/shell-context";
import { displayBytes, MiB } from "./formats";
import { GiB } from "./pricing";
import "./budgets.css";

export function LibraryAllowance({ area, tick }: { area: string; tick: number }) {
  const result = useResource("files:allowance:" + area + ":" + tick, (c) => c.files({ op: "allowance", area }), "fresh");
  const value = result.data;
  if (!value) return null;
  return (
    <span className="files-allowance" data-status={value.status}>
      {value.status === "full" ? "Library budget full" : displayBytes(value.available) + " left in this library"}
      {value.status === "warning" ? " · Near limit" : ""}
    </span>
  );
}

type Target = { name: string; row?: StorageBudget };
function BudgetEditor({
  target,
  quota,
  cancel,
  saved,
  busy,
  wait,
}: {
  target: Target;
  quota: number;
  cancel: () => void;
  saved: (name: string) => void;
  busy: boolean;
  wait: (busy: boolean) => void;
}) {
  const { row } = target;
  const client = useClient();
  const floor = (row?.used ?? 0) + (row?.reserved ?? 0);
  const initial = row?.ceiling ?? Math.min(quota, Math.max(GiB, Math.ceil(floor / GiB) * GiB));
  const [scale, choose] = useState(initial >= GiB ? GiB : MiB);
  const [limit, type] = useState(String(initial / scale));
  const [app, id] = useState("");
  const [threshold, warn] = useState(String(row?.warning ?? 80));
  const [error, fail] = useState("");
  const area = row?.area ?? "app:" + app.trim();
  const bytes = Math.round(Number(limit) * scale);
  const warning = Number(threshold);
  const problem =
    !row && !/^[a-z][a-z0-9-]{1,39}$/.test(app.trim())
      ? "Enter the app ID shown in Admetos."
      : !limit.trim() || !Number.isSafeInteger(bytes) || bytes > quota || Number(limit) < 0
        ? "Enter a limit within the account’s " + displayBytes(quota) + " cap."
        : bytes < floor
          ? "The budget needs to cover " + displayBytes(floor) + " already used or reserved."
          : !Number.isInteger(warning) || warning < 50 || warning > 100
            ? "Choose an alert between 50% and 100%."
            : "";
  async function save(remove = false) {
    if (busy || (!remove && problem)) return;
    wait(true);
    fail("");
    try {
      await client.files({
        op: "setBudget",
        area,
        ceiling: remove ? null : bytes,
        revision: row?.revision ?? 0,
        warning: remove ? (row?.warning ?? 80) : warning,
      });
      saved((row ? target.name : app.trim()) + (remove ? " budget removed." : " budget saved."));
    } catch {
      fail("Couldn’t change this budget. Check your access and refresh for new limits or reservations.");
    } finally {
      wait(false);
    }
  }
  return (
    <form
      className="files-form-stack files-budget-edit"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h3>{target.name}</h3>
      {!row && (
        <>
          <label>
            App ID
            <Input autoFocus required maxLength={40} value={app} placeholder="example-app" onChange={(e) => id(e.currentTarget.value)} />
          </label>
          <p>
            Enter an app’s registered ID to set its first limit. This doesn’t install the app or give it access to any files. To change an
            existing budget, choose its entry in the list.
          </p>
        </>
      )}
      {row && (
        <p>
          {displayBytes(row.used)} saved · {displayBytes(row.reserved)} reserved · {displayBytes(quota)} account limit
        </p>
      )}
      <div className="files-budget-values">
        <label>
          Library limit
          <Input
            type="number"
            autoFocus={!!row}
            inputMode="decimal"
            min={0}
            step="any"
            value={limit}
            onChange={(e) => type(e.currentTarget.value)}
          />
        </label>
        <label>
          Unit
          <Select value={scale} onValueChange={(nextValue) => choose(Number(nextValue))}>
            <option value={GiB}>GiB</option>
            <option value={MiB}>MiB</option>
          </Select>
        </label>
        <label>
          Alert at (%)
          <Input type="number" min={50} max={100} step={1} value={threshold} onChange={(e) => warn(e.currentTarget.value)} />
        </label>
      </div>
      <p>
        New uploads and copies pause when the library fills up. Existing files remain available. Managers see alerts in Storage and can opt in to
        updates in their digest.
      </p>
      {problem && (!app || row || app.length > 1) && <p role="status">{problem}</p>}
      {!!error && <p role="alert">{error}</p>}
      <div className="files-budget-actions">
        {row && row.ceiling !== null && (
          <Button type="button" disabled={busy} onClick={() => void save(true)}>
            Remove budget
          </Button>
        )}
        <Button type="button" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" loading={busy} disabled={!!problem}>
          Save budget
        </Button>
      </div>
    </form>
  );
}

export function Budgets({ reload, close }: { reload: () => void; close: () => void }) {
  const { viewer } = useShell();
  const personal = !!viewer?.workspace.personal;
  const [offset, page] = useState(0);
  const [alerts, filter] = useState(false);
  const [editing, edit] = useState<Target>();
  const [busy, wait] = useState(false);
  const [message, show] = useState("");
  const report = useResource("files:budgets:" + alerts + ":" + offset, (c) => c.files({ op: "storageBudgets", alerts, offset }), "fresh");
  const directory = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  function title(area: string) {
    if (area === "private") return "Private files";
    if (area === "workspace") return personal ? "My files" : "Workspace";
    if (area.startsWith("app:")) return "App · " + area.slice(4);
    return directory.data?.teams.find((t) => t.id === area.slice(5))?.name ?? "Team · " + area.slice(5);
  }
  const data = report.data,
    t = data?.totals;
  function saved(m: string) {
    show(m);
    edit(undefined);
    if (alerts) {
      page(0);
      filter(false);
    }
    report.reload();
    reload();
  }
  return (
    <Modal
      open
      wide
      title="Storage budgets"
      onClose={() => {
        if (!busy) close();
      }}
      footer={
        !editing ? (
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        ) : undefined
      }
    >
      {report.error ? (
        <div className="files-budget-list">
          <p role="alert">Couldn’t load budgets.</p>
          <Button onClick={report.reload}>Try again</Button>
        </div>
      ) : !data || !t ? (
        <p role="status">Checking storage…</p>
      ) : editing ? (
        <BudgetEditor target={editing} quota={t.quota} busy={busy} wait={wait} cancel={() => edit(undefined)} saved={saved} />
      ) : (
        <div className="files-budget-list">
          <dl className="files-budget-totals">
            <div>
              <dt>Account usage</dt>
              <dd>{displayBytes(t.accountBytes)}</dd>
            </div>
            <div>
              <dt>Reserved</dt>
              <dd>{displayBytes(t.accountReserved)}</dd>
            </div>
            <div>
              <dt>Account limit</dt>
              <dd>{displayBytes(t.quota)}</dd>
            </div>
          </dl>
          <p>
            Each library counts its own files, including trash and previous versions. Shared copies count once toward the account. The account
            limit always applies. {t.drafts > 0 && displayBytes(t.drafts) + " reserved for drafts."}
          </p>
          <div className="files-budget-actions">
            <Button
              size="sm"
              aria-pressed={alerts}
              onClick={() => {
                page(0);
                filter(!alerts);
                show("");
              }}
            >
              {alerts ? "Show all" : "Alerts (" + t.alerts + ")"}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                show("");
                report.reload();
              }}
            >
              Refresh
            </Button>
            <Button size="sm" onClick={() => edit({ name: "New app budget" })}>
              Add app budget
            </Button>
          </div>
          {message && <div role="status">{message}</div>}
          {data.items.length === 0 && <p>No library has reached its alert threshold.</p>}
          <ul>
            {data.items.map((row) => {
              const name = title(row.area);
              const counted = row.used + row.reserved;
              const percent = row.ceiling === null ? null : row.ceiling === 0 ? 100 : Math.min(100, (100 * counted) / row.ceiling);
              const fixed = row.archived || row.area === "private" || (personal && row.area === "workspace");
              return (
                <li key={row.area} data-status={row.status}>
                  <div>
                    <h3>
                      {name} {row.archived && "· Archived"}
                      {row.status !== "normal" && <b>{row.status === "full" ? "Full" : "Near limit"}</b>}
                    </h3>
                    <p>
                      {displayBytes(row.used)} saved · {displayBytes(row.reserved)} reserved · {displayBytes(row.attributed)} toward account
                    </p>
                    {percent !== null && <progress value={percent} max={100} aria-label={name + " budget"} />}
                  </div>
                  <div className="files-budget-cap">
                    {row.ceiling === null ? "Account limit" : displayBytes(row.ceiling)}
                    <p>{row.ceiling === null ? (row.area === "private" ? "Combined" : "No extra limit") : "Alert at " + row.warning + "%"}</p>
                  </div>
                  {!fixed && (
                    <Button
                      size="sm"
                      aria-label={"Budget for " + name}
                      onClick={() => {
                        show("");
                        edit({ name, row });
                      }}
                    >
                      {row.ceiling === null ? "Set budget" : "Edit"}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {(offset > 0 || data.next !== undefined) && (
            <div className="files-budget-actions">
              <Button size="sm" disabled={!offset} onClick={() => page(Math.max(0, offset - 40))}>
                Previous
              </Button>
              <Button size="sm" disabled={data.next === undefined} onClick={() => page(data.next ?? offset)}>
                Next
              </Button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
