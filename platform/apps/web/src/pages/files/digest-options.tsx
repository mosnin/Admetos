import { DeviceAlerts } from "./device-alerts";
import { useShell } from "../../lib/shell-context";
import { useState } from "react";
import type { DigestSettings, FileDigest } from "@admetos/contracts";
import { Button, CheckField, Modal, Select } from "../../components/ui";
import { toggleDigest } from "../../components/file-digest";
import { useClient, useResource, useOnline } from "../../lib/data";
const local = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const defaultHours = { from: 22, to: 8 };
const defaults = (): DigestSettings => ({
  frequency: "daily",
  hour: 9,
  zone: local(),
  quiet: defaultHours,
  shares: true,
  requests: true,
  reviews: true,
});
const Hour = ({ label, hour, set }: { label: string; hour: number; set: (h: number) => void }) => (
  <label>
    {label}
    <Select aria-label={label}  value={hour} onValueChange={(nextValue) => set(Number(nextValue))}>
      {Array.from({ length: 24 }, (_, h) => (
        <option value={h} key={h}>
          {String(h).padStart(2, "0")}:00
        </option>
      ))}
    </Select>
  </label>
);
export function DigestOptions() {
  const [open, toggle] = useState(false);
  return (
    <>
      <Button onClick={() => toggle(true)}>Notifications</Button>
      {open && <Preferences close={() => toggle(false)} />}
    </>
  );
}
function Preferences({ close }: { close: () => void }) {
  const data = useResource("files:digest-options", (c) => c.files({ op: "digest" }), "fresh");
  if (!data.data || data.error)
    return (
      <Modal open title="Files notifications" onClose={close}>
        {data.error ? <Button onClick={data.reload}>Reload preferences</Button> : <p role="status">Loading…</p>}
      </Modal>
    );
  return <Edit initial={data.data} close={close} />;
}
function Edit({ initial, close }: { initial: FileDigest; close: () => void }) {
  const client = useClient(),
    online = useOnline();
  const { viewer } = useShell();
  const [enabled, enable] = useState(!!initial.settings);
  const [cfg, change] = useState(initial.settings || defaults);
  const [busy, wait] = useState(false),
    [error, report] = useState("");
  const set = (next: Partial<DigestSettings>) => change((s) => ({ ...s, ...next }));
  const quiet = cfg.quiet;
  const invalid = enabled && ((!cfg.requests && !cfg.reviews && !cfg.shares && !cfg.storage) || (quiet && quiet.from === quiet.to));
  const zones = new Set([local(), "UTC", cfg.zone, ...(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [])]);
  const save = async () => {
    if (!online || busy || invalid) return;
    if (!enabled && !initial.settings) {
      close();
      return;
    }
    wait(true);
    report("");
    try {
      await client.files({ op: "digestSettings", revision: initial.revision, settings: enabled ? cfg : null });
      toggleDigest();
      close();
    } catch {
      report("Couldn’t save these settings. Close and reopen to check the latest preferences.");
    } finally {
      wait(false);
    }
  };
  return (
    <Modal
      open
      title="Files notifications"
      onClose={() => !busy && close()}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!!invalid || !online || busy} onClick={() => void save()}>
            Save notifications
          </Button>
        </>
      }
    >
      <div className="file-digest-options">
        <DeviceAlerts />
        <CheckField checked={enabled} onChange={(e) => enable(e.target.checked)} label="Group updates into a Files digest" />
        <p>The digest appears under the Admetos bell in this workspace when you’re active. Your Files inbox always shows current activity.</p>
        {enabled && (
          <>
            <fieldset aria-label="Include in my digest">
              <CheckField checked={cfg.shares} onChange={(e) => set({ shares: e.target.checked })} label="Shares and invitations" />
              <CheckField checked={cfg.requests} onChange={(e) => set({ requests: e.target.checked })} label="Access requests and decisions" />
              <CheckField checked={cfg.reviews} onChange={(e) => set({ reviews: e.target.checked })} label="Review notes, approvals and document requests" />
              {viewer?.workspace.role !== "member" && (
                <CheckField checked={!!cfg.storage} onChange={(e) => set({ storage: e.target.checked })} label="Storage budget alerts" />
              )}
            </fieldset>
            <div className="file-digest-pair">
              <label>
                Frequency
                <Select
                  aria-label="Frequency"
                  value={cfg.frequency}
                  onValueChange={(nextValue) => set({ frequency: nextValue as DigestSettings["frequency"] })}
                >
                  <option value="hourly">Hourly</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Mondays</option>
                </Select>
              </label>
              {cfg.frequency !== "hourly" && <Hour label="After" hour={cfg.hour} set={(hour) => set({ hour })} />}
            </div>
            <label>
              Time zone
              <Select aria-label="Time zone" value={cfg.zone} onValueChange={(nextValue) => set({ zone: nextValue })}>
                {[...zones].map((z) => (
                  <option key={z}>{z}</option>
                ))}
              </Select>
            </label>
            <CheckField checked={!!quiet} onChange={(e) => set({ quiet: e.target.checked ? defaultHours : null })} label="Pause delivery during quiet hours" />
            {quiet && (
              <div className="file-digest-pair">
                <Hour label="From" hour={quiet.from} set={(from) => set({ quiet: { ...quiet, from } })} />
                <Hour label="Until" hour={quiet.to} set={(to) => set({ quiet: { ...quiet, to } })} />
              </div>
            )}
            {invalid && <p role="alert">Choose at least one topic and different start and end hours.</p>}
            <p>Missed updates are grouped together the next time you open Admetos outside quiet hours.</p>
          </>
        )}
        {!enabled && initial.settings && <p>Turning the digest off removes its read history. Your files and invitations stay unchanged.</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
