import { useState } from "react";
import type { DriveUsageView } from "../../client/types";
import { Button, Modal } from "../../components/ui";
import { useResource } from "../../lib/data";
import { displayBytes } from "./formats";
import { dailyMicros, dollars, GiB, projectedMicros } from "./pricing";
import "./costs.css";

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
          <button type="button" key={n} aria-pressed={n === value} disabled={n < filled} onClick={() => choose(String(n / GiB))}>
            <b>{displayBytes(n)}</b>
            <span>{n <= free ? "Included only" : dollars(projectedMicros(usage, n)) + " / 30 days"}</span>
            <small>{n < filled ? "Below current usage" : n <= free ? "No paid storage" : "Maximum at full use"}</small>
          </button>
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

export function CostSheet({ usage, close }: { usage: DriveUsageView; close: () => void }) {
  const [pages, turn] = useState<string[]>([]);
  const before = pages.at(-1);
  const info = useResource("files:storage-history:" + (before ?? "latest"), (client) => client.files({ op: "storageHistory", before }));
  const data = info.data;
  const spent = data?.rows.filter((r) => r.state === "charged" && !r.estimated).reduce((a, r) => a + r.micros, 0) ?? 0;
  const filled = usage.bytes + (usage.reservedBytes ?? 0);
  return (
    <Modal open title="Storage costs" onClose={close} wide footer={<Button onClick={close}>Done</Button>}>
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
          <h3>Daily history</h3>
          {data.rows.length ? (
            <>
              <div className="files-charge-table">
                <table>
                  <thead>
                    <tr>
                      <th>Day (UTC)</th>
                      <th>Peak</th>
                      <th>Amount</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((day) => (
                      <tr key={day.day}>
                        <td>{day.day}</td>
                        <td>{displayBytes(day.peak)}</td>
                        <td>
                          {day.estimated ? "≈ " : ""}
                          {dollars(day.micros)}
                        </td>
                        <td data-state={day.state}>{{ charged: "Charged", refused: "Refused", free: "Free", pending: "Pending" }[day.state]}</td>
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
          <a href="/billing" className="files-link">
            Open billing
          </a>
        </div>
      )}
    </Modal>
  );
}
