import { InlineAction, RowAction } from "../../components/actions";
import { WorkspaceHardDrive, ChevronRight } from "../../../.apollo/build/controls";
import type { DriveStorage } from "@admetos/contracts";
import type { DriveUsageView } from "../../client/types";
import { displayBytes } from "./formats";
import { allocation } from "./storage-allocation";
import "./storage-meter.css";

type Values = ReturnType<typeof allocation>;

export function StorageMeter({ value }: { value: Values }) {
  return (
    <span
      className="files-meter"
      data-status={value.status}
      role="meter"
      aria-label="Storage used and reserved"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Number(value.used.toFixed(4))}
      aria-valuetext={value.text}
    >
      {value.parts
        .filter((part) => part.bytes > 0)
        .map((part) => (
          <span key={part.key} data-storage-part={part.key} style={{ width: part.percent + "%" }} />
        ))}
    </span>
  );
}

export function StorageBalance({ usage, details, reload }: { usage: DriveUsageView; details?: DriveStorage; reload?: () => void }) {
  const value = allocation(usage, details);
  const { parts, available, writable, status } = value;
  const exact: [string, number][] = [
    ["Storage limit", usage.quota],
    ["Used", usage.bytes],
    ...parts.filter((p) => p.key !== "saved" && p.key !== "reserved").map((p) => [p.label, p.bytes] as [string, number]),
    ["Reserved", usage.reservedBytes ?? 0],
    ["Available", available],
  ];
  return (
    <>
      <StorageMeter value={value} />
      <p className="tabular files-meter-caption">
        {usage.quota === 0 ? "No storage allocated" : status === "full" ? "Storage full" : displayBytes(available) + " available"}
        {status === "low" && <span>Running low</span>}
        {writable < available && <span>{displayBytes(writable)} available for new uploads</span>}
      </p>
      {(!!details || parts.length > 1) && (
        <dl className="files-storage-categories">
          {parts.map((part) => (
            <div key={part.key} data-storage-part={part.key}>
              <dt>{part.label}</dt>
              <dd className="tabular">{displayBytes(part.bytes)}</dd>
            </div>
          ))}
        </dl>
      )}
      {value.stale && (
        <p role="status">
          Usage changed while loading.{" "}
          <InlineAction type="button" className="files-link" onClick={reload}>
            Refresh breakdown
          </InlineAction>
        </p>
      )}
      <details className="files-meter-precise">
        <summary>Exact storage usage</summary>
        <dl>
          {exact.map(([label, bytes]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className="tabular">
                {bytes.toLocaleString()} {bytes === 1 ? "byte" : "bytes"}
              </dd>
            </div>
          ))}
        </dl>
        <p>Identical copies in this workspace can share storage. Deleting a copy only frees bytes when the last reference is gone.</p>
        <p>Reserved space is set aside for uploads and drafts. Only saved bytes count toward the daily storage charge.</p>
      </details>
    </>
  );
}

export function StorageButton({ usage, open }: { usage?: DriveUsageView; open: () => void }) {
  const balance = usage && allocation(usage);
  const alerts = (usage?.budgetAlerts ?? 0) + (usage?.storageRequests ?? 0);
  return (
    <div className="files-storage">
      <span>
        <RowAction
          type="button"
          onClick={open}
          className="files-storage-link"
          aria-description={balance ? balance.text + (alerts ? " · " + alerts + " alerts" : "") : undefined}
        >
          <WorkspaceHardDrive size={17} /> Storage <ChevronRight size={14} />
        </RowAction>
        {alerts > 0 ? (
          <span className="files-budget-badge" aria-hidden>
            {alerts}
          </span>
        ) : null}
      </span>
      {usage && balance && (
        <>
          <span className="tabular">
            {displayBytes(usage.bytes)}
            <span className="files-limit"> of {displayBytes(usage.quota)}</span>
          </span>
          <StorageMeter value={balance} />
          {usage.freeBytes != null && (
            <small>
              {displayBytes(usage.freeBytes)} included ·{" "}
              {usage.reservedBytes ? displayBytes(usage.reservedBytes) + " reserved" : displayBytes(balance.available) + " available"}
            </small>
          )}
        </>
      )}
    </div>
  );
}
