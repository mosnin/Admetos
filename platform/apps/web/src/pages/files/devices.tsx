import { useState, useEffect } from "react";
import type { DeviceCommand, FileDevicePolicy, FileDevices, DeviceScope } from "@admetos/contracts";
import { Button, Input, Modal, Select } from "../../components/ui";
import { useOfflineFiles } from "../../components/offline-provider";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import { SymbolIcon } from "./symbol";
import "./devices.css";
const date = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const scope: Record<DeviceScope, string> = { all: "All authorized sessions", approved: "Approved sessions only", none: "Blocked" };
const choices = Object.entries(scope).map(([v, label]) => (
  <option key={v} value={v}>
    {label}
  </option>
));
type Duration = 1 | 8 | 24;
type Change = Exclude<DeviceCommand, { op: "deviceStatus" | "encryptionCheck" }>;
export default function Devices({ close, refresh, desktop }: { close: () => void; desktop: () => void; refresh: () => void }) {
  const { viewer } = useShell(),
    client = useClient(),
    { manager } = useOfflineFiles();
  const personal = !!viewer?.workspace.personal;
  const people = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const [info, show] = useState<FileDevices>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [notice, tell] = useState("");
  const [label, title] = useState(""),
    [review, choose] = useState(""),
    [code, enter] = useState(""),
    [hours, duration] = useState<Duration>(8);
  const [draft, set] = useState<FileDevicePolicy>(),
    [confirmed, confirm] = useState(false);
  const actor = { person: viewer?.person.id ?? "", workspace: viewer?.workspace.id ?? "" };
  async function run(action: Exclude<DeviceCommand, { op: "encryptionCheck" }>, message = "") {
    if (busy) return;
    wait(true);
    fail("");
    tell("");
    try {
      const updated = await client.files(action);
      show(updated);
      set(updated.policy);
      choose("");
      enter("");
      title("");
      confirm(false);
      tell(message);
      if (action.op !== "deviceStatus") {
        refresh();
      }
      if (navigator.onLine) void manager?.verify();
    } catch {
      fail(
        action.op === "approveDevice"
          ? "Check the confirmation code with the person making the request. Refresh if their request expired."
          : "Couldn’t confirm session access. Check your connection and refresh.",
      );
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void run({ op: "deviceStatus" });
  }, []);
  useEffect(() => {
    if (!info?.current) return;
    const timer = window.setTimeout(() => void run({ op: "deviceStatus" }), Math.max(1000, Date.parse(info.current.expires) - Date.now() + 500));
    return () => clearTimeout(timer);
  }, [info?.current?.expires]);
  const row = info?.rows.find((item) => item.id === review);
  const policy = info?.policy;
  const need = !info?.current && (policy?.exports === "approved" || (policy?.exports === "all" && policy.offline === "approved"));
  const dirty = !!(
    draft &&
    policy &&
    (draft.exports !== policy.exports ||
      draft.offline !== policy.offline ||
      draft.transfers !== policy.transfers ||
      draft.encrypted !== policy.encrypted)
  );
  function apply(options: Omit<Change, "actor" | "revision"> & Partial<Change>, message: string) {
    if (!policy) return;
    void run({ ...options, actor, revision: policy.revision } as Change, message);
  }
  const who = (id: string) => (id === actor.person ? "You" : (people.data?.members.find((m) => m.id === id)?.name ?? id));
  return (
    <Modal
      open
      title="Devices and transfers"
      onClose={close}
      wide
      footer={
        <>
          <Button disabled={busy} onClick={() => void run({ op: "deviceStatus" }, "Access checked.")}>
            Refresh access
          </Button>
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className="files-devices files-form-stack" aria-busy={busy}>
        <strong>
          {viewer?.workspace.name} · {viewer?.person.email}
        </strong>
        <div className="files-devices-row"><p>Read a folder from a computer with WebDAV.</p><Button disabled={busy} onClick={desktop}>Desktop connections</Button></div>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {busy && !info && <p role="status">Checking access…</p>}
        {info && policy && draft && (
          <>
            <section>
              <div className="files-devices-row">
                <h3>This session</h3>
                <span>
                  <SymbolIcon name="lock" size={14} />
                  {info.current?.approved ? "Approved" : info.current ? "Waiting for approval" : "Standard access"}
                </span>
              </div>
              <dl>
                <dt>Originals and downloads</dt>
                <dd>{info.exports ? "Available" : "Restricted"}</dd>
                <dt>Offline copies and folder sync</dt>
                <dd>{info.offline ? "Available" : "Restricted"}</dd>
                <dt>Encrypted uploads (age)</dt>
                <dd>{policy.encrypted ? "Allowed" : "Restricted"}</dd>
                <dt>Account transfers</dt>
                <dd>{policy.transfers && info.exports ? "Allowed by policy" : "Restricted"}</dd>
              </dl>
              <p>
                Item restrictions still apply. Session approval is specific to this sign-in. It does not verify device ownership or management.
              </p>
              {need && (
                <>
                  <label>
                    Device name
                    <Input disabled={busy} placeholder="Work laptop" value={label} maxLength={56} onChange={(e) => title(e.target.value)} />
                  </label>
                  <Button
                    size="sm"
                    loading={busy}
                    disabled={label.trim().length < 2}
                    onClick={() => apply({ op: "requestDevice", label }, "Request added. The confirmation code is ready.")}
                  >
                    Request session approval
                  </Button>
                </>
              )}
              {info.current?.code && (
                <div className="files-device-code">
                  <span>Confirmation code</span>
                  <strong>{info.current.code}</strong>
                  <p>Give this code to your administrator after verifying their identity. It expires {date(info.current.expires)}.</p>
                </div>
              )}
              {info.current?.approved && <p>Approved until {date(info.current.expires)}.</p>}
            </section>
            {!!info.rows.length && (
              <section>
                <h3>{info.manager ? "Session requests and approvals" : "Your sessions"}</h3>
                {info.rows.map((r) => (
                  <div key={r.id} className="files-device-item">
                    <div className="files-devices-row">
                      <div>
                        <b>{r.label}</b>
                        <p>
                          {who(r.user)}
                          {r.current ? " · This session" : ""} · {r.approved ? "Approved" : "Pending"} until {date(r.expires)}
                        </p>
                      </div>
                      <div>
                        {!r.approved && info.manager && (
                          <Button
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              choose(r.id);
                              enter("");
                              fail("");
                              tell("");
                            }}
                          >
                            Review
                          </Button>
                        )}
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            apply(
                              { op: "forgetDevice", id: r.id, approved: r.approved },
                              r.approved ? "Session approval revoked. Downloaded copies remain on the device." : "Request dismissed.",
                            )
                          }
                        >
                          {r.approved ? "Revoke" : "Dismiss"}
                        </Button>
                      </div>
                    </div>
                    {row === r && (
                      <div className="files-device-approval">
                        <p>Verify the person and device outside Files before approving this signed-in session.</p>
                        <label>
                          Confirmation code
                          <Input autoComplete="off" value={code} maxLength={8} onChange={(e) => enter(e.target.value.trim().toUpperCase())} />
                        </label>
                        <label>
                          Approve for
                          <Select value={hours} onChange={(e) => duration(Number(e.target.value) as Duration)}>
                            <option value={1}>1 hour</option>
                            <option value={8}>8 hours</option>
                            <option value={24}>24 hours</option>
                          </Select>
                        </label>
                        <Button
                          size="sm"
                          disabled={busy || !/^[0-9A-F]{8}$/.test(code)}
                          onClick={() => apply({ op: "approveDevice", id: r.id, code, hours }, "Session approved.")}
                          variant="primary"
                        >
                          Approve session
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </section>
            )}
            {info.manager && (
              <details>
                <summary>Workspace export policy</summary>
                <section>
                  <label>
                    Access to originals
                    <Select
                      disabled={busy}
                      value={draft.exports}
                      onChange={(e) => {
                        confirm(false);
                        set({ ...draft, exports: e.target.value as DeviceScope });
                      }}
                    >
                      {choices}
                    </Select>
                  </label>
                  <p>
                    Restrictions include downloads, copies, printing and apps. Links, guests, API clients and agents cannot carry session
                    approval. Files can still show a limited preview.
                  </p>
                  <label>
                    Offline copies and folder sync
                    <Select
                      disabled={busy || draft.exports === "none"}
                      value={draft.offline}
                      onChange={(e) => {
                        confirm(false);
                        set({ ...draft, offline: e.target.value as DeviceScope });
                      }}
                    >
                      {choices}
                    </Select>
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={draft.transfers}
                      disabled={busy}
                      onChange={(e) => {
                        confirm(false);
                        set({ ...draft, transfers: e.target.checked });
                      }}
                    />
                    Allow reviewed transfers between Admetos accounts
                  </label>
                  <p>
                    Access requires permission in both accounts. Offline access also requires access to the original. Previously downloaded files
                    cannot be recalled. Disconnected tabs check when they reconnect or their local grant expires.
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      checked={draft.encrypted}
                      disabled={busy}
                      onChange={(e) => {
                        confirm(false);
                        set({ ...draft, encrypted: e.target.checked });
                      }}
                    />
                    Allow age-encrypted uploads
                  </label>
                  <p>
                    Files can check the encrypted envelope only. The contents remain hidden from inspection, text search and policy matching.
                    Existing files stay available. Other encrypted formats have separate handling.
                  </p>
                  {dirty && (
                    <>
                      <label>
                        <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
                        Apply to everyone in this workspace and clear existing session approvals
                      </label>
                      <Button
                        variant="primary"
                        loading={busy}
                        disabled={!confirmed}
                        onClick={() =>
                          apply(
                            {
                              op: "devicePolicy",
                              exports: draft.exports,
                              offline: draft.offline,
                              transfers: draft.transfers,
                              encrypted: draft.encrypted,
                            },
                            "Workspace policy updated. Existing approvals cleared.",
                          )
                        }
                      >
                        Save export policy
                      </Button>
                    </>
                  )}
                </section>
              </details>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
