import { Check as JigCheck } from "@orbit/core/icons";
import { useState } from "react";
import { Button, CheckField, Input, Select } from "../../../components/ui";
import { displayBytes } from "../formats";
import { SymbolIcon } from "../symbol";
import { dollars, incrementalCost } from "../pricing";
import { copyName, over, type Comparison } from "./runner";
import { canonical, sizes, type Movement, type Row } from "./plan";
import { recovery } from "./disk";
const count = (n: number) => n + " item" + (n === 1 ? "" : "s");
const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
const alert = (row: Row) => ["blocked", "orphan", "restore", "conflict"].includes(row.kind);
const options = (r: Row, action: Movement) =>
  action === "both"
    ? "Keep both"
    : action === "push"
      ? r.remote
        ? "Save version"
        : "Upload"
      : r.local
        ? "Replace local"
        : r.kind === "restore"
          ? "Restore local"
          : "Download";
type Props = {
  data: Comparison;
  choices: Map<string, Movement>;
  set: (v: Map<string, Movement>) => void;
  manual: boolean;
  now: string;
  review: boolean;
  confirm: boolean;
  check: (v: boolean) => void;
  audience: string;
};
export function calculate(data: Comparison, choices: Map<string, Movement>) {
  const total = sizes(data.rows, choices);
  const cost = incrementalCost(data.usage, total.push);
  const oversize = data.rows.some(
    (r) => choices.has(r.key) && choices.get(r.key) !== "pull" && (r.local?.bytes ?? 0) > (data.usage.maxFileBytes ?? Infinity),
  );
  return { total, cost, blocked: oversize || over(data.usage, total.push, data.allowance) };
}
export function Review({ data, choices, set, manual, now, review, check, confirm, audience }: Props) {
  const [query, search] = useState(""),
    [filter, show] = useState("changes"),
    [page, go] = useState(0);
  const { rows, skipped, usage } = data;
  const visible = rows.filter((r) =>
    review
      ? choices.has(r.key)
      : (filter === "all" ||
          (filter === "changes" && r.kind !== "same") ||
          (filter === "issues" && alert(r)) ||
          (filter === "chosen" && choices.has(r.key))) &&
        canonical(r.path).includes(canonical(query.trim())),
  );
  const pageSize = 35,
    start = page * pageSize;
  const matches = rows.filter((r) => r.kind === "same" && !r.remote?.folder).length;
  const { total, cost, blocked } = calculate(data, choices);
  const issues = rows.filter(alert);
  const available = (r: Row) => r.allowed.filter((a) => a === "pull" || (r.local?.bytes ?? 0) <= (usage.maxFileBytes ?? Infinity));
  return (
    <>
      <div className="sync-stats">
        <div>
          <strong>{total.count}</strong>Selected
        </div>
        <div>
          <strong>{displayBytes(total.push)}</strong>Upload
        </div>
        <div>
          <strong>{displayBytes(total.pull)}</strong>Download
        </div>
        <div>
          <strong>{issues.length}</strong>Check
        </div>
      </div>
      {review ? (
        <div className="sync-impact">
          <h3>{count(total.count)} selected</h3>
          <p>{audience} Existing Files items keep their audience. Hidden or restricted files stay out of sync.</p>
          <p>
            Files will use up to {displayBytes(cost.amount)} of {displayBytes(usage.quota)}.{" "}
            {cost.monthly > 0 && "Estimated " + dollars(cost.monthly) + " over 30 days, up to " + dollars(cost.increase) + " more today."}
          </p>
          {total.backup > 0 && (
            <p>
              Before replacing a file on this device, Files keeps the earlier copy in {recovery} / {now} or alongside the original when you
              choose Keep both. Allow {displayBytes(total.backup)} for backups.
            </p>
          )}
          {!!total.updates && <p>New cloud versions use additional storage. You can restore earlier versions in Files.</p>}
          <CheckField checked={confirm} onChange={(e) => check(e.target.checked)} label={<>I reviewed the changes and who can open these
            files.</>} />
        </div>
      ) : (
        <>
          <p>
            {matches} matching files · {skipped} excluded entries · Missing files stay untouched unless you choose Restore local.
          </p>
          {manual && <p role="alert">Choose each change individually after a safety pause. Suspicious files stay excluded.</p>}
          <div className="sync-tools">
            <Input
              type="search"
              aria-label="Find a sync item"
              placeholder="Find a file or folder"
              value={query}
              onChange={(e) => {
                search(e.target.value);
                go(0);
              }}
            />
            <Select
              aria-label="Show sync items"
              value={filter}
              onValueChange={(nextValue) => {
                show(nextValue);
                go(0);
              }}
            >
              <option value="changes">All changes</option>
              <option value="issues">Check first</option>
              <option value="chosen">Selected</option>
              <option value="all">All items</option>
            </Select>
          </div>
          <div className="sync-actions">
            {!manual && (
              <Button
                size="sm"
                disabled={!visible.some((r) => r.suggest && available(r).includes(r.suggest))}
                onClick={() => {
                  const next = new Map(choices);
                  for (const row of visible)
                    if (row.suggest && available(row).includes(row.suggest) && !next.has(row.key)) next.set(row.key, row.suggest);
                  set(next);
                }}
              >
                Select suggested changes
              </Button>
            )}
            <Button size="sm" disabled={!choices.size} onClick={() => set(new Map())}>
              Clear selection
            </Button>
          </div>
        </>
      )}
      {blocked && <p role="alert">The selection exceeds an upload, storage or space budget limit. Choose fewer files or free up space.</p>}
      <div className="sync-rows" key={start + "-" + filter} aria-label="Sync comparison">
        {visible.slice(start, start + pageSize).map((row) => {
          const move = choices.get(row.key);
          const allowed = available(row);
          const side = (v: Row["local"], where: string) =>
            v && !v.folder ? (
              <small>
                {where} · {displayBytes(v.bytes)} · {when(v.updated)}
              </small>
            ) : null;
          let alternate = "";
          if (move === "both")
            try {
              alternate = copyName(row.path, now);
            } catch {
              alternate = "Shorten this file name before syncing.";
            }
          return (
            <div className="sync-change" key={row.key} data-issue={alert(row)}>
              <SymbolIcon name={row.local?.folder || row.remote?.folder ? "folder" : "file"} />
              <div>
                <strong>{row.path}</strong>
                <p>{row.why}</p>
                {side(row.local, "Device")}
                {side(row.remote, "Files")}
                {alternate && <p>Device copy · {alternate}</p>}
              </div>
              {review && move ? (
                <b>{options(row, move)}</b>
              ) : allowed.length ? (
                <Select
                  aria-label={"Action for " + row.path}
                  value={move ?? ""}
                  onValueChange={(nextValue) => {
                    const next = new Map(choices);
                    if (nextValue) next.set(row.key, nextValue as Movement);
                    else next.delete(row.key);
                    set(next);
                  }}
                >
                  <option value="">Skip</option>
                  {allowed.map((a) => (
                    <option key={a} value={a}>
                      {options(row, a)}
                    </option>
                  ))}
                </Select>
              ) : row.kind === "same" ? (
                <JigCheck aria-hidden />
              ) : (
                <small>{row.allowed.length ? "Upload limit" : row.kind === "blocked" ? "Excluded" : "No change"}</small>
              )}
            </div>
          );
        })}
        {!visible.length && <p>{filter === "changes" && !query ? "No differences to transfer." : "No matches."}</p>}
      </div>
      {visible.length > pageSize && (
        <div className="sync-actions">
          <Button size="sm" disabled={!page} onClick={() => go(page - 1)}>
            Previous
          </Button>
          <span>
            {start + 1}–{Math.min(start + pageSize, visible.length)} of {visible.length}
          </span>
          <Button size="sm" disabled={start + pageSize >= visible.length} onClick={() => go(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </>
  );
}
