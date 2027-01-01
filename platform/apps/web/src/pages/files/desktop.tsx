import { Copy as JigCopy, Eye as JigEye } from "@orbit/core/icons";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import type { DesktopAction, DesktopConnection, DesktopStatus, DesktopSummary } from "@admetos/contracts";
import { ClientError } from "../../client/port";
import { Button, CheckField, Input, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { useShell } from "../../shell";
import { SymbolIcon } from "./symbol";
import "./desktop.css";

type Folder = { root: string; name: string };
type Setup = NonNullable<DesktopStatus["setup"]>;
const date = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const state: Record<NonNullable<DesktopConnection["state"]>, string> = {
  active: "Connected",
  missing: "Folder unavailable. Check where it was moved.",
  denied: "Access changed. Check the folder’s sharing restrictions.",
  large: "View a smaller folder or a shorter path.",
  unavailable: "Couldn’t read the folder. Try reconnecting.",
};
function message(e: unknown) {
  if (e instanceof ClientError) {
    if (e.code === "invalid") return "Check the computer name and try again.";
    if (e.code === "conflict") return "The connection list changed or is full. Refresh and disconnect an unused computer.";
    if (e.code === "not_found") return "Files can’t open that folder. Check your access.";
    if (e.code === "forbidden") return "Check the workspace and folder export settings before connecting.";
  }
  return "Couldn’t check desktop access. Refresh the list before trying again.";
}

function Address({ setup }: { setup: Setup }) {
  const [visible, reveal] = useState(false);
  const [notice, tell] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
    const hide = () => {
      if (document.hidden) reveal(false);
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      tell(label + " copied. Clear your clipboard after connecting.");
    } catch {
      tell("Select the value to copy it manually.");
    }
  }
  return (
    <section>
      <h3 ref={title} tabIndex={-1}>
        Connect with WebDAV
      </h3>
      <p>
        Enter these details in your file manager. This password is only shown here. It expires {date(setup.expires)} or when this Admetos session
        ends.
      </p>
      <div className="desktop-value">
        <label>
          Server address
          <Input type="text" readOnly autoComplete="off" spellCheck={false} value={setup.url} onFocus={(e) => e.currentTarget.select()} />
        </label>
        <Button aria-label="Copy server address" onClick={() => void copy("Address", setup.url)}>
          <JigCopy aria-hidden size={16} />
        </Button>
      </div>
      <div>
        Username <strong>{setup.username}</strong>
      </div>
      <div className="desktop-value">
        <label>
          Temporary password
          <Input
            type={visible ? "text" : "password"}
            readOnly
            autoComplete="off"
            spellCheck={false}
            value={setup.password}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
        <Button aria-label={visible ? "Hide password" : "Show password"} aria-pressed={visible} onClick={() => reveal((v) => !v)}>
          <JigEye aria-hidden size={16} />
        </Button>
        <Button aria-label="Copy temporary password" onClick={() => void copy("Password", setup.password)}>
          <JigCopy aria-hidden size={16} />
        </Button>
      </div>
      {notice && <p role="status">{notice}</p>}
      <details>
        <summary>How to connect</summary>
        <ol>
          <li>On a Mac, open Finder and press ⌘K. On Windows, open This PC and choose Map network drive. You can also use a WebDAV client.</li>
          <li>Paste the server address. Select registered user or different credentials and enter the username and temporary password above.</li>
          <li>Open a file to download it. Eject the folder when done and disconnect below. Remove saved credentials on the computer.</li>
        </ol>
        <p>Windows requires a working WebDAV client. Some clients need write access or impose their own file size limits.</p>
      </details>
    </section>
  );
}
export default function Desktop({ folder, close }: { folder: Folder | null; close: () => void }) {
  const client = useClient(),
    { viewer } = useShell();
  const workspace = viewer?.workspace.id ?? "",
    person = viewer?.person.id ?? "";
  const actor = { workspace, person };
  const [status, show] = useState<DesktopSummary>();
  const [setup, setSetup] = useState<Setup>();
  const [label, name] = useState(""),
    [hours, duration] = useState<1 | 8 | 24>(8);
  const [confirmed, agree] = useState(false),
    [busy, wait] = useState(false);
  const [review, check] = useState<Exclude<DesktopAction, { op: "status" | "connect" }>>();
  const [error, fail] = useState(""),
    [notice, tell] = useState("");
  const personal = !!viewer?.workspace.personal;
  const members = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const who = (id: string) => (person === id ? "You" : (members.data?.members.find((m) => m.id === id)?.name ?? "Workspace member"));
  const serial = useRef(0);
  const run = async (action?: DesktopAction) => {
    const seq = ++serial.current;
    wait(true);
    fail("");
    tell("");
    try {
      const { setup: created, ...next } = await client.fileDesktop(action);
      if (serial.current !== seq) return;
      show(next);
      setSetup((current) => created ?? (current && next.connections.some((c) => c.id === current.id) ? current : undefined));
      check(undefined);
      if (action) agree(false);
      if (action?.op === "connect") tell("Connection created. Your password is ready.");
      if (action?.op === "disconnect") tell("Disconnected. Copies already saved on the computer remain there.");
      if (action?.op === "policy") tell(action.enabled ? "Desktop access enabled." : "Desktop access disabled. All connections have ended.");
    } catch (e) {
      if (serial.current === seq) {
        fail(message(e));
        check(undefined);
      }
    } finally {
      if (serial.current === seq) wait(false);
    }
  };
  const [desktopAccount, setDesktopAccount] = useState({ client, workspace, person });
  if (desktopAccount.client !== client || desktopAccount.workspace !== workspace || desktopAccount.person !== person) {
    setDesktopAccount({ client, workspace, person });
    setSetup(undefined);
    show(undefined);
    agree(false);
    check(undefined);
  }
  const fetchStatus = useEffectEvent(() => run());
  useEffect(() => {
    const invalidate = () => { serial.current++; };
    let mounted = true;
    void Promise.resolve().then(() => { if (mounted) void fetchStatus(); });
    return () => {
      mounted = false;
      invalidate();
    };
  }, [client, workspace, person]);
  useEffect(() => {
    if (!status?.connections.length) return;
    const remaining = Math.min(...status.connections.map((c) => Date.parse(c.expires))) - Date.now();
    const timeout = setTimeout(
      () => {
        const time = Date.now();
        setSetup((current) => (current && Date.parse(current.expires) > time ? current : undefined));
        show((current) => current && { ...current, connections: current.connections.filter((row) => Date.parse(row.expires) > time) });
        check(undefined);
      },
      Math.max(50, remaining + 10),
    );
    return () => clearTimeout(timeout);
  }, [status]);
  const mine = status?.connections.filter((c) => c.user === person).length ?? 0;
  const full = mine >= 6 || (status?.connections.length ?? 0) >= 100;
  const prevent = busy || !!review;
  const authorize = () =>
    folder && confirmed && !prevent && void run({ op: "connect", root: folder.root, label: label.trim(), hours, actor, confirmed: true });
  const approval = review && (
    <div className="desktop-confirm">
      <strong>
        {review.op === "disconnect" ? "Disconnect this computer?" : review.enabled ? "Allow desktop access?" : "Disconnect all computers?"}
      </strong>
      <p>
        {review.op === "policy" && review.enabled
          ? "Anyone with export access in this workspace will be able to connect a folder to a computer."
          : "New reads will stop. Local copies remain on the computer."}
      </p>
      <div className="desktop-actions">
        <Button disabled={busy} onClick={() => check(undefined)}>
          Cancel
        </Button>
        <Button disabled={busy} variant={review.op === "policy" && review.enabled ? "primary" : "danger"} onClick={() => void run(review)}>
          {review.op === "disconnect" ? "Confirm disconnect" : review.enabled ? "Allow connections" : "Disable and disconnect"}
        </Button>
      </div>
    </div>
  );
  return (
    <Modal
      open
      title={folder ? "Connect to computer" : "Desktop connections"}
      onClose={close}
      footer={
        <>
          <Button disabled={busy} onClick={() => void run()}>
            Refresh access
          </Button>
          <Button onClick={close} variant="primary">
            Done
          </Button>
        </>
      }
    >
      <div className="files-desktop files-form-stack" aria-busy={busy}>
        <div className="desktop-path">
          <SymbolIcon name={folder ? "folder" : "disk"} size={21} />
          <div>
            {folder && <strong dir="auto">{folder.name}</strong>}
            <p>{viewer?.workspace.name} · Read-only access</p>
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {!status && busy && <p role="status">Checking access…</p>}
        {status && !status.available && (
          <p>Desktop connections are unavailable here. Open Files over HTTPS or ask your administrator about enabling WebDAV.</p>
        )}
        {status?.available && (
          <>
            {!status.allowed && (
              <p>
                {!status.enabled
                  ? "Desktop access is off for this workspace."
                  : "This workspace limits downloads or offline copies to specific sessions. Computers can’t use those approvals."}
              </p>
            )}
            {setup ? (
              <Address setup={setup} />
            ) : folder && status.allowed && !full ? (
              <section>
                <p>
                  Open this folder and its subfolders in a file manager. Files downloads content as you open it. To edit in both places, use Sync
                  folder instead.
                </p>
                <div className="desktop-fields">
                  <label>
                    Computer name
                    <Input
                      type="text"
                      placeholder="e.g. Office laptop"
                      autoComplete="off"
                      maxLength={60}
                      value={label}
                      onChange={(e) => name(e.currentTarget.value)}
                    />
                  </label>
                  <label>
                    Access for
                    <Select value={hours} onValueChange={(nextValue) => duration(Number(nextValue) as 1 | 8 | 24)}>
                      <option value={1}>1 hour</option>
                      <option value={8}>8 hours</option>
                      <option value={24}>24 hours</option>
                    </Select>
                  </label>
                </div>
                <CheckField checked={confirmed} onChange={(e) => agree(e.currentTarget.checked)} label={<>I trust this computer. It can
                  keep copies after I disconnect.</>} />
                <Button disabled={prevent || !confirmed || !label.trim()} variant="primary" onClick={authorize}>
                  Create temporary password
                </Button>
                <details>
                  <summary>Which files appear?</summary>
                  <p>
                    Only current, scanned files that you can download. Limited folders, shortcuts, hidden files, launchers, common key files and
                    names that don’t work on this computer are excluded. Duplicate names get a suffix. Keep each folder under 1,001 entries and
                    paths within 24 levels.
                  </p>
                </details>
              </section>
            ) : null}
            {!folder && status.allowed && (
              <p>
                To connect a folder, open its actions menu and choose Connect to computer. Access ends when your Admetos session or temporary
                password expires.
              </p>
            )}
            {folder && !setup && full && (
              <p>Disconnect an unused computer to add another. The limit is 6 connections per person and 100 per workspace.</p>
            )}
            {(!!status.connections.length || !folder) && (
              <section>
                <h3>{!personal && status.manager ? "Workspace connections" : "Your connections"}</h3>
                {!status.connections.length && <p>No computers connected.</p>}
                {status.connections.map((row) => (
                  <div key={row.id} className="desktop-row">
                    <div>
                      <strong dir="auto">{row.label}</strong>
                      <p>
                        {who(row.user)}
                        {row.current ? " · This session" : ""} · Expires {date(row.expires)}
                      </p>
                      <p>
                        {row.state ? state[row.state] : "Waiting for first connection"}
                        {row.checked && " · " + date(row.checked)}
                      </p>
                    </div>
                    <Button
                      disabled={prevent}
                      aria-label={"Disconnect " + row.label}
                      onClick={() => check({ op: "disconnect", actor, id: row.id })}
                    >
                      Disconnect
                    </Button>
                    {review?.op === "disconnect" && review.id === row.id && approval}
                  </div>
                ))}
              </section>
            )}
            {status.manager && (!folder || !status.enabled) && (
              <section>
                <h3>{personal ? "Desktop access" : "Workspace policy"}</h3>
                <p>
                  {status.enabled
                    ? "Members can connect eligible folders when export and offline access allow it. Turning this off disconnects every computer."
                    : "Allow read-only WebDAV connections for eligible folders. Each computer needs its own temporary password."}
                </p>
                {review?.op === "policy" ? (
                  approval
                ) : (
                  <Button disabled={prevent} onClick={() => check({ op: "policy", actor, enabled: !status.enabled, revision: status.revision })}>
                    {status.enabled ? "Disable desktop access" : "Enable desktop access"}
                  </Button>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
