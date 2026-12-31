import { RowAction } from "../../components/actions";
import { lazy, Suspense, useState } from "react";
import type { FilesReplies } from "@admetos/contracts";
import type { DriveUsageView } from "../../client/types";
import { Button, Modal } from "../../components/ui";
import { accountsUrl } from "../../lib/links";
import { useShell } from "../../lib/shell-context";
import { useResource } from "../../lib/data";
import { displayBytes } from "./formats";
import { dailyMicros, dollars, GiB, projectedMicros } from "./pricing";
import "./costs.css";

const TrendChart = lazy(() => import("../../../.apollo/build/trend")
  .then(({ TrendChart }) => ({ default: TrendChart })));

export function CostComparison({
  usage,
  ceiling,
  value,
  choose,
}: {
  usage: DriveUsageView;
  ceiling: number;
  value: number;
  choose: (amount: string) => void;
}) {
  const filled = usage.bytes + (usage.reservedBytes ?? 0);
  const free = usage.freeBytes ?? 0;
  const points = [...new Set([free, ceiling <= 10 * GiB ? 5 * GiB : 25 * GiB, ceiling])].filter((b) => b <= ceiling && b > 0);
  if (!usage.microsPerGiBMonth) return null;
  return (
    <>
      <p>
        {displayBytes(filled)} used or reserved. {displayBytes(free)} included. Choose a storage cap or enter a custom limit.
      </p>
      <div className="files-capacity">
        {points.map((n) => (
          <RowAction type="button" key={n} aria-pressed={n === value} disabled={n < filled} onClick={() => choose(String(n / GiB))}>
            <b>{displayBytes(n)}</b>
            <span>{n <= free ? "Included only" : dollars(projectedMicros(usage, n)) + " / 30 days"}</span>
            <small>{n < filled ? "Below current usage" : n <= free ? "No paid storage" : "Maximum at full use"}</small>
          </RowAction>
        ))}
      </div>
      {Number.isFinite(value) && value >= filled && value <= ceiling && (
        <p role="status">
          At {displayBytes(value)} every day, up to <b>{dollars(projectedMicros(usage, value))} per 30 days</b>. Raising the cap alone has no
          cost.
        </p>
      )}
    </>
  );
}

type Statement = FilesReplies["storageHistory"];
const reason = {
  insufficient_funds: "The wallet balance was too low.",
  over_per_action_cap: "This charge exceeded the per-action limit.",
  budget_exceeded: "This charge exceeded the workspace budget.",
};
function statementFile(data: Statement) {
  const rows = data.rows.map((r) => [
    r.day,
    r.peak,
    (r.micros / 1e6).toFixed(6),
    r.estimated ? "yes" : "no",
    r.state,
    r.attempts ?? "",
    r.refusal ?? "",
    r.receipt ?? "",
  ]);
  const safe = (value: number | string) =>
    '"' +
    String(value)
      .replace(/^[\s=+@-]/, "'$&")
      .replaceAll('"', '""') +
    '"';
  const csv = ["UTC day,Peak bytes,Amount USD,Estimated,Status,Attempts,Reason,Ledger entry", ...rows.map((r) => r.map(safe).join(","))].join(
    "\r\n",
  );
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = `Files-storage-${data.rows.at(-1)?.day}-${data.rows[0]?.day}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function PeakStorage({ rows }: Pick<Statement, "rows">) {
  const days = [...rows].reverse();
  const label = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  return <section className="files-storage-trend" aria-label="Daily peak storage">
    <h3>Daily peak storage</h3>
    <TrendChart label="Daily peak storage, UTC" axis="x" height={166} variant="area"
      labels={days.map(day => label.format(new Date(day.day + "T00:00:00Z")))}
      tooltipLabels={days.map(day => day.day + " UTC")}
      format={displayBytes}
      series={[{ label: "Peak", values: days.map(day => day.peak), color: "var(--primary)" }]}
    />
  </section>;
}

function Outcome({ day }: { day: Statement["rows"][number] }) {
  const title = { charged: "Charged", refused: "Refused", free: "Free", pending: "Pending" }[day.state];
  return (
    <details>
      <summary aria-label={title + " on " + day.day}>{title}</summary>
      <div>
        {day.refusal && <p>{reason[day.refusal]}</p>}
        {day.receipt && (
          <p>
            Ledger entry <code>{day.receipt}</code>
          </p>
        )}
        {day.state === "pending" && <p>Waiting for Billing to confirm the amount.</p>}
        {day.state === "free" && <p>No charge for this day.</p>}
        {day.attempts !== undefined && (
          <p>
            {day.attempts} {day.attempts === 1 ? "attempt" : "attempts"}
          </p>
        )}
        <p>{day.peak.toLocaleString()} bytes at peak</p>
      </div>
    </details>
  );
}

export function CostSheet({ usage, close }: { usage: DriveUsageView; close: () => void }) {
  const { viewer } = useShell();
  const [pages, turn] = useState<string[]>([]);
  const before = pages.at(-1);
  const info = useResource("files:storage-history:" + (before ?? "latest"), (client) => client.files({ op: "storageHistory", before }));
  const data = info.data;
  const spent = data?.rows.filter((r) => r.state === "charged" && !r.estimated).reduce((a, r) => a + r.micros, 0) ?? 0;
  const filled = usage.bytes + (usage.reservedBytes ?? 0);
  return (
    <Modal
      open
      title="Storage costs"
      onClose={close}
      wide
      footer={
        <>
          {data && !info.error && <Button onClick={info.reload}>Refresh costs</Button>}
          <Button onClick={close}>Done</Button>
        </>
      }
    >
      {info.error ? (
        <div role="alert">
          Could not load charges.{" "}
          <Button size="sm" onClick={info.reload}>
            Retry
          </Button>
        </div>
      ) : !data ? (
        <p role="status">Loading storage costs…</p>
      ) : (
        <div className="files-statement">
          <h3>
            {data.personal ? "Personal account" : "Workspace pool"} · {data.today} UTC
          </h3>
          <dl>
            <div>
              <dt>Today’s peak</dt>
              <dd>{displayBytes(data.peak)}</dd>
            </div>
            <div>
              <dt>Today so far</dt>
              <dd>{dollars(data.micros)}</dd>
            </div>
            <div>
              <dt>At current usage for 30 days</dt>
              <dd>{dollars(projectedMicros(usage, usage.bytes))}</dd>
            </div>
          </dl>
          <p>
            Each UTC day counts the most stored at once, including earlier versions and trash. Identical stored objects count once. The first{" "}
            {displayBytes(usage.freeBytes ?? 0)} is included.
          </p>
          <p>
            After that, the daily rate is 1/30 of {dollars(usage.microsPerGiBMonth ?? 0)} per GiB. Each day rounds down to a millionth of a
            dollar. Removing files can lower future peaks.
          </p>
          {!!usage.reservedBytes && (
            <p>
              {displayBytes(usage.reservedBytes)} reserved, including {displayBytes(data.reservedDrafts)} in drafts. Reservations reduce
              available space. If all reserved bytes become stored files, today’s estimate is{" "}
              {dollars(dailyMicros(usage, Math.max(filled, data.peak)))}.
            </p>
          )}
          {usage.writesHeld && (
            <p role="status">
              Uploads above the included amount are paused. Check your wallet balance and budget in Billing. You can still read or remove files.
            </p>
          )}
          {data.rows.length > 1 && (
            <Suspense fallback={null}>
              <PeakStorage rows={data.rows} />
            </Suspense>
          )}
          <div className="files-cost-pages">
            <h3>Daily history</h3>
            {data.rows.length > 0 && (
              <Button size="sm" onClick={() => statementFile(data)}>
                Export this page as CSV
              </Button>
            )}
          </div>
          {data.rows.length ? (
            <>
              <div className="files-charge-table">
                <table role="table" aria-label="Daily storage charges">
                  <thead role="rowgroup">
                    <tr role="row">
                      <th scope="col" role="columnheader">
                        Day (UTC)
                      </th>
                      <th scope="col" role="columnheader">
                        Peak
                      </th>
                      <th scope="col" role="columnheader">
                        Amount
                      </th>
                      <th scope="col" role="columnheader">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {data.rows.map((day) => (
                      <tr key={day.day} role="row">
                        <th role="rowheader" scope="row">
                          <span aria-hidden="true">Day (UTC)</span>
                          {day.day}
                        </th>
                        <td role="cell">
                          <span aria-hidden="true">Peak</span>
                          {displayBytes(day.peak)}
                        </td>
                        <td role="cell">
                          <span aria-hidden="true">Amount</span>
                          {day.estimated ? "≈ " : ""}
                          {dollars(day.micros)}
                        </td>
                        <td role="cell" data-state={day.state}>
                          <Outcome day={day} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p>Confirmed charges on this page · {dollars(spent)}. Estimates are marked ≈. A refused attempt is unpaid.</p>
            </>
          ) : (
            <p>No completed storage days to display.</p>
          )}
          {(pages.length > 0 || data.next) && (
            <div className="files-cost-pages">
              <Button size="sm" disabled={!pages.length} onClick={() => turn(pages.slice(0, -1))}>
                Newer
              </Button>
              <Button size="sm" disabled={!data.next} onClick={() => turn([...pages, data.next!])}>
                Older
              </Button>
            </div>
          )}
          {viewer && <a href={accountsUrl(viewer.workspace, "billing")} className="files-link">
            Open billing
          </a>}
        </div>
      )}
    </Modal>
  );
}
