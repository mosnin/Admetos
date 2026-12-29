import type { DriveUsageView } from "../../client/types";
import { useEffect, useRef, useState } from "react";
import { ClientError } from "../../client/port";
import { Button, Input, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { displayBytes } from "./formats";
import { VersionReview, type OpenVersion } from "./version-review";
import { FormatsButton } from "./guide";
import { Budgets } from "./budgets";
import { CapacityLink } from "./storage-requests";
import { CostSheet, CostComparison } from "./costs";
import { GiB, dailyMicros, dollars } from "./pricing";

function Meter({ usage }: { usage: DriveUsageView }) {
  const progress = (bytes: number) => Math.max(0, Math.min(100, (100 * bytes) / Math.max(1, usage.quota)));
  const used = progress(usage.bytes);
  const reserved = progress(usage.reservedBytes ?? 0);
  return (
    <span
      className="files-meter"
      data-used={used > 0}
      role="meter"
      aria-label="Storage used"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={used}
      aria-valuetext={displayBytes(usage.bytes) + " of " + displayBytes(usage.quota)}
      data-full={used + reserved >= 90}
    >
      <span style={{ width: used + "%" }} />
      <span style={{ width: reserved + "%" }} />
    </span>
  );
}

export function StorageButton({ usage, open }: { usage?: DriveUsageView; open: () => void }) {
  const alerts=(usage?.budgetAlerts??0)+(usage?.storageRequests??0);
  return (
    <div className="files-storage">
      <span>
        <button type="button" onClick={open} className="files-storage-link" aria-description={usage?displayBytes(usage.bytes)+" used of "+displayBytes(usage.quota)+(alerts?" · "+alerts+" alerts":""):undefined}>Storage</button>
        {alerts>0 ? (
          <span className="files-budget-badge" aria-hidden>
            {alerts}
          </span>
        ) : null}
      </span>
      {usage && (
        <>
          <span className="tabular">
            {displayBytes(usage.bytes)}
            <span className="files-limit"> of {displayBytes(usage.quota)}</span>
          </span>
          <Meter usage={usage} />
          {usage.freeBytes != null && (
            <small>
              {displayBytes(usage.freeBytes)} included · {displayBytes(usage.quota)} limit
            </small>
          )}
        </>
      )}
    </div>
  );
}

export function StorageLocation({usage}:{usage:DriveUsageView}) {
  const location=usage.storageLocation;
  return <details className="files-storage-location">
    <summary>Where is my data stored?</summary>
    {location?.jurisdiction==="eu"?<>
     <p>Files is configured for European Union storage of originals, versions, generated previews and Files metadata. Live text rooms and Files rate limits use the EU namespace.</p>
     <p>{location.current?"Storage review valid through ":"Storage review expired on "}{location.validThrough} (UTC).</p>
    </>:<p>No specific storage region has been verified for this workspace.</p>}
    <p>Files uses Cloudflare R2 for file bytes and D1 for metadata and search. Backups, processing, logs, comments, linked apps and copies on other devices have separate location rules.</p>
    <p>Contact your administrator before storing anything that must stay in a specific region.</p>
  </details>;
}

export function StorageSummary({
  usage,
  name,
  trash,
  openVersion,
  reload,
  manager,
  tick,
}: {
  manager: boolean;
  tick: number;
  usage?: DriveUsageView;
  name: string;
  trash: () => void;
  openVersion?: OpenVersion;
  reload: () => void;
}) {
  const [reviewing, show] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!usage)
    return (
      <div className="files-notice">
        Storage totals unavailable.{" "}
        <Button size="sm" onClick={reload}>
          Retry
        </Button>
      </div>
    );
  const reserved = usage.reservedBytes ?? 0;
  const available = Math.max(0, usage.quota - usage.bytes - reserved);
  return (
    <>
      <section className="files-storage-summary" aria-label={"Storage for " + name}>
        <div>
          <h2>{name}</h2>
          <p>
            <strong>{displayBytes(usage.bytes)}</strong> used of {displayBytes(usage.quota)}
          </p>
          <Meter usage={usage} />
          <p className="tabular">
            {displayBytes(available)} available{reserved > 0 ? " · " + displayBytes(reserved) + " reserved for uploads and drafts" : ""}
          </p>
          {manager ? (
            <StorageControls usage={usage} name={name} reload={reload} tick={tick} />
          ) : (
            <CapacityLink usage={usage} reload={reload} />
          )}
        </div>
        <div>
          {usage.maxFileBytes != null && <h3>Up to {displayBytes(usage.maxFileBytes)} per file</h3>}
          {usage.freeBytes != null && usage.microsPerGiBMonth != null && (
            <p>
              {displayBytes(usage.freeBytes)} included. Additional storage is billed at ${(usage.microsPerGiBMonth / 1e6).toFixed(2)} per
              GiB per month, based on daily peaks.
            </p>
          )}
          <p>Totals include retained versions and trash across this workspace. Files below are the current versions you can open.</p>
          <div className="files-storage-review">
            {openVersion && (
              <button
                type="button"
                className="files-link"
                ref={trigger}
                data-review-toggle=""
                aria-expanded={reviewing}
                aria-controls={reviewing ? "files-review-versions" : undefined}
                onClick={() => show(!reviewing)}
              >
                Review older versions
              </button>
            )}
            <button type="button" className="files-link" onClick={trash}>
              Review trash
            </button>
            <FormatsButton usage={usage} />
          </div>
          <StorageLocation usage={usage} />
        </div>
      </section>
      {openVersion && reviewing && (
        <VersionReview
          tick={tick}
          open={openVersion}
          close={() => {
            show(false);
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}

function StorageControls({ usage, name, reload, tick }: { usage: DriveUsageView; name: string; reload: () => void; tick: number }) {
  const resource = useResource("drive:storage-breakdown", (c) => c.driveStorage());
  const [editing, setEditing] = useState(false);
  const [budgets, budget] = useState(false);
  const [costs, open] = useState(false);
  const [message, setMessage] = useState("");
  const last = useRef(tick);
  useEffect(() => {
    if (tick !== last.current) {
      last.current = tick;
      resource.reload();
    }
  }, [tick, resource.reload]);
  const details = resource.data;
  if (resource.error)
    return (
      <Button size="sm" onClick={resource.reload}>
        Retry storage details
      </Button>
    );
  if (!details) return null;
  const categories = [
    ["Current files", details.current],
    ["Older versions", details.history],
    ["Trash", details.trash],
  ] as const;
  return (
    <>
      {categories.some(([, n]) => n > 0) && (
        <div aria-hidden className="files-storage-distribution">
          {categories.map(([label, n]) => <span key={label} style={{ flexGrow: n }} />)}
        </div>
      )}
      <dl className="files-storage-categories">
        {categories.map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="tabular">{displayBytes(n)}</dd>
          </div>
        ))}
      </dl>
      {usage.peakToday !== undefined && (
        <p>
          Today’s peak · {displayBytes(usage.peakToday)} · {dollars(dailyMicros(usage, usage.peakToday))} so far
        </p>
      )}
      <div className="files-billing-links">
        <button type="button" className="files-link" onClick={() => open(true)}>
          Storage costs
        </button>
        <button
          type="button"
          className="files-link"
          onClick={() => {
            setMessage("");
            setEditing(true);
          }}
        >
          Change storage limit
        </button>
        <button className="files-link" type="button" onClick={() => budget(true)}>
          Storage budgets
          {usage.budgetAlerts ? (
            <span className="files-budget-badge" aria-hidden>
              {usage.budgetAlerts}
            </span>
          ) : null}
        </button>
        <CapacityLink usage={usage} reload={reload}/>
      </div>
      {budgets && <Budgets close={() => budget(false)} reload={reload} />}
      {costs && <CostSheet usage={usage} close={() => open(false)} />}
      <span role="status">{message}</span>
      {editing && (
        <StorageLimit
          usage={usage}
          ceiling={details.maxQuota}
          name={name}
          close={() => setEditing(false)}
          done={() => {
            setEditing(false);
            setMessage("Limit saved");
            reload();
            resource.reload();
          }}
        />
      )}
    </>
  );
}

function StorageLimit({
  usage,
  ceiling,
  name,
  close,
  done,
}: {
  usage: DriveUsageView;
  ceiling: number;
  name: string;
  close: () => void;
  done: () => void;
}) {
  const client = useClient();
  const [initial] = useState(usage.quota);
  const [value, setValue] = useState(String(initial / GiB));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const bytes = Math.round(Number(value) * GiB);
  const floor = usage.bytes + (usage.reservedBytes ?? 0);
  const invalid = initial!==usage.quota ? "The storage limit changed. Reopen this window to review the new limit." :
    !value.trim() || !Number.isSafeInteger(bytes) || bytes > ceiling || bytes < 0
      ? "Enter a limit between 0 and " + ceiling / GiB + " GiB."
      : bytes < floor
        ? "The limit must cover the " + displayBytes(floor) + " already used or reserved."
        : "";
  async function save() {
    if (invalid || saving) return;
    setSaving(true);
    setError("");
    try {
      await client.driveSetQuota(bytes,initial);
      done();
    } catch (e) {
      setError(
        e instanceof ClientError && e.code === "conflict"
          ? "Storage usage has changed. Choose a higher limit or refresh Files."
          : "Couldn’t change the limit. Check your permissions and try again.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <Modal
      open
      title="Change storage limit"
      onClose={() => {
        if (!saving) close();
      }}
      footer={
        <>
          <Button disabled={saving} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} disabled={!!invalid || usage.quota === bytes} onClick={() => void save()}>
            Save limit
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13px]">
        <p>
          This limit applies to everyone in <strong>{name}</strong>. New uploads pause at the limit. Existing files stay available.
        </p>
        <CostComparison
          usage={usage}
          ceiling={ceiling}
          value={bytes}
          choose={(n) => {
            setValue(n);
            setError("");
          }}
        />
        {usage.freeBytes != null && floor > usage.freeBytes && (
          <p>Free {displayBytes(floor - usage.freeBytes)} first to cap this workspace at the included allowance.</p>
        )}
        <label className="block">
          Storage limit in GiB
          <Input
            autoFocus
            className="mt-1"
            type="number"
            inputMode="decimal"
            min={0}
            max={ceiling / GiB}
            step="any"
            value={value}
            onChange={(e) => {
              setValue(e.currentTarget.value);
              setError("");
            }}
          />
        </label>
        <p className="text-muted-foreground">Up to {displayBytes(ceiling)}. Lowering the limit won’t change storage charges already incurred.</p>
        {usage.freeBytes != null && usage.freeBytes >= floor && usage.freeBytes <= ceiling && (
          <Button
            size="sm"
            onClick={() => {
              setValue(String(usage.freeBytes! / GiB));
              setError("");
            }}
          >
            Use included storage only
          </Button>
        )}
        {(invalid || error) && (
          <p className="text-destructive" role="alert">
            {invalid || error}
          </p>
        )}
      </div>
    </Modal>
  );
}
