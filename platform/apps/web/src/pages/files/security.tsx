import { ExternalLink as JigExternalLink } from "@orbit/core/icons";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import type { AdminReplies, ExposureChannel, ExposureBadge, ExternalRecord, AuditFilter, AuditEvent } from "@admetos/contracts";
import { Button, Modal, Select, Input } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import type { DriveItem } from "../../client/types";
import { useShell } from "../../shell";
import { failed } from "./actions/feedback";
import { linkPath } from "./attachments";
import { displayBytes } from "./formats";
import { SymbolIcon } from "./symbol";
import { visibleRead } from "./visible-read";
import "./security.css";

const audience: Record<ExposureChannel, string> = {
  link: "Public link",
  invitation: "External invitation",
  workspace: "Other workspace",
  app: "Connected app",
  request: "Upload request",
};
const stamp = (iso: string) => new Date(iso).toLocaleString();
export function useExposures(items: DriveItem[], tick: number, skip: boolean) {
  const client = useClient();
  const [data, set] = useState<{ key: string; map: AdminReplies["exposure"] }>();
  const selection = skip ? "" : items.filter((d) => d.app === "drive" && !d.trashedAt && /^(fil|fld)_[0-9A-Za-z]{16,40}$/.test(d.id)).map((d) => d.id).join(".");
  const key = tick + ":" + selection;
  useEffect(() => {
    if (!selection) return;
    const ids = selection.split(".");
    return visibleRead(async (signal) => {
      const map: AdminReplies["exposure"] = {};
      for (let start = 0; start < ids.length && !signal.aborted; start += 100) {
        Object.assign(map, await client.files({ op: "exposure", ids: ids.slice(start, start + 100) }, signal));
        if (!signal.aborted) set({ key, map: { ...map } });
      }
    });
  }, [client, selection, key]);
  return data?.key === key ? data.map : {};
}
export function Exposure({ rows, id }: { rows?: ExposureBadge[]; id: string }) {
  if (!rows?.length) return null;
  const title = rows
    .map((r) => audience[r.channel] + (r.inherited ? " via folder" : "") + (r.expires ? " · until " + stamp(r.expires) : ""))
    .join("\n");
  return (
    <span id={"access-" + id} className="files-exposure" title={title}>
      <SymbolIcon name={rows.some((r) => r.channel === "link") ? "link" : "external"} size={14} />
      <span>{rows.length === 1 ? audience[rows[0]!.channel] : "Shared externally"}</span>
    </span>
  );
}

type Page<T> = { cursor: string | null; items: T[] };
function useReview<T extends { id: string }>(key: string, load: (cursor?: string) => Promise<Page<T>>) {
  const [busy, wait] = useState(true),
    [error, fail] = useState(""),
    [page, set] = useState<Page<T>>({ cursor: null, items: [] });
  const seq = useRef(0);
  async function read(older?: Page<T>) {
    const n = ++seq.current;
    wait(true);
    fail("");
    if (!older) set({ cursor: null, items: [] });
    try {
      const result = await load(older?.cursor ?? undefined);
      if (n === seq.current)
        set({
          cursor: result.cursor,
          items: [...(older?.items ?? []), ...result.items.filter((i) => !older?.items.some((o) => o.id === i.id))],
        });
    } catch (e) {
      if (n === seq.current) fail(failed(e, "Reviewing access"));
    } finally {
      if (n === seq.current) wait(false);
    }
  }
  const readCurrent = useEffectEvent(() => read());
  useEffect(() => {
    const invalidate = () => { seq.current++; };
    let live = true;
    const refresh = () => {
      if (document.hidden) {
        seq.current++;
        set({ cursor: null, items: [] });
      } else void readCurrent();
    };
    void Promise.resolve().then(() => { if (live) refresh(); });
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      invalidate();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key]);
  const more = (
    <>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Checking access…</p>}
      {!busy && !error && !page.items.length && !page.cursor && <p className="files-review-empty">No matching records</p>}
      {page.cursor && (
        <Button disabled={busy} size="sm" onClick={() => void read(page)}>
          Show more records
        </Button>
      )}
    </>
  );
  return { busy, page, refresh: () => void read(), more };
}

function csv(rows: (string | null | undefined)[][]) {
  const field = (value: string | null | undefined) => {
    const v = (value ?? "").replace(/\0/g, "");
    return '"' + (/^[=+\-@＝＋－＠]/u.test(v.replace(/[^ -\uffff]/g, " ").trimStart()) ? "'" : "") + v.replaceAll('"', '""') + '"';
  };
  return rows.map((row) => row.map(field).join(",")).join("\r\n") + "\r\n";
}
function exportRows(name: string, rows: (string | null | undefined)[][]) {
  const blob = new Blob(["\ufeff", csv(rows)], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "Files " + name + " " + new Date().toISOString().slice(0, 10) + ".csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
function ListControls({ busy, refresh, count, save }: { busy: boolean; refresh: () => void; count: number; save: () => void }) {
  return (
    <div className="files-review-tools">
      <span>
        {count} {count === 1 ? "record" : "records"} loaded
      </span>
      <Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>
        Refresh
      </Button>
      <Button size="sm" disabled={busy || !count} onClick={save}>
        Export loaded CSV
      </Button>
    </div>
  );
}
type People = { who: (id: string) => string; manager: boolean; workspace: string };
function Register({ manager, who, workspace, changed }: People & { changed: () => void }) {
  const client = useClient();
  const [scope, set] = useState<"mine" | "workspace">(manager ? "workspace" : "mine"),
    [channel, pick] = useState<ExposureChannel | undefined>();
  const [confirm, review] = useState<ExternalRecord>(),
    [pending, wait] = useState(false),
    [error, fail] = useState(""),
    [message, tell] = useState("");
  const { page, busy, more, refresh } = useReview<ExternalRecord>([workspace, scope, channel].join(":"), (cursor) =>
    client.files({ op: "register", scope, channel, cursor }),
  );
  async function revoke(r: ExternalRecord) {
    wait(true);
    fail("");
    tell("");
    try {
      await client.files({ op: "closeExposure", id: r.id, channel: r.channel, target: r.target, expires: r.expires, role: r.role });
      tell(audience[r.channel] + " closed for " + r.name + ".");
      review(undefined);
      refresh();
      changed();
    } catch {
      fail("This grant changed or you no longer have permission. Cancel and refresh to check again.");
    } finally {
      wait(false);
    }
  }
  const details = (r: ExternalRecord) => (
    <>
      <b>
        {audience[r.channel]} · {r.role}
        {r.pending ? " · pending" : ""}
        {r.product ? " · " + r.product : ""}
      </b>
      <p>
        Created by {who(r.actor)} on {stamp(r.created)} · {r.expires ? "Expires " + stamp(r.expires) : "No expiry"}
      </p>
      {r.capacity && (
        <p>
          {r.capacity.used} of {r.capacity.limit} uploads used
          {r.capacity.limitBytes !== null ? " · " + displayBytes(r.capacity.limitBytes - r.capacity.bytes) + " remaining" : ""}
        </p>
      )}
    </>
  );
  const download = () =>
    exportRows("external access", [
      ["Name", "Item ID", "Channel", "Role", "Status", "Created by", "Created UTC", "Expires UTC", "App", "Grant ID"],
      ...page.items.map((r) => [
        r.name,
        r.target,
        audience[r.channel],
        r.role,
        r.pending ? "Pending" : "Issued",
        r.actor,
        r.created,
        r.expires,
        r.product,
        r.id,
      ]),
    ]);
  return (
    <>
      <p>
        Review unexpired grants you can manage or view. Workspace results exclude other members’ private files and app storage. An upload request
        only allows delivery.
      </p>
      <div className="files-review-tools">
        {manager && (
          <Select aria-label="Register scope" value={scope} onValueChange={(nextValue) => set(nextValue as typeof scope)}>
            <option value="workspace">Workspace</option>
            <option value="mine">Created by me</option>
          </Select>
        )}
        <Select aria-label="Access type" value={channel ?? ""} onValueChange={(nextValue) => pick((nextValue as ExposureChannel) || undefined)}>
          <option value="">All access types</option>
          {Object.entries(audience).map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
        </Select>
      </div>
      <ListControls busy={busy} count={page.items.length} refresh={refresh} save={download} />
      {message && <p role="status">{message}</p>}
      {page.items.map((r) => (
        <article key={r.id}>
          <div>
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={r.folder ? "/files?" + new URLSearchParams({ folder: r.target, workspace }) : linkPath({ workspace, id: r.target })}
            >
              {r.name} <JigExternalLink aria-hidden size={13} />
            </a>
            {details(r)}
          </div>
          {r.canRevoke && (
            <Button
              size="sm"
              aria-label={"Review " + audience[r.channel].toLowerCase() + " for " + r.name}
              onClick={() => {
                review(r);
                fail("");
              }}
            >
              Review
            </Button>
          )}
        </article>
      ))}
      {more}
      {confirm && (
        <Modal
          open
          title={"Close " + audience[confirm.channel].toLowerCase() + "?"}
          onClose={() => !pending && review(undefined)}
          footer={
            <>
              <Button disabled={pending} onClick={() => review(undefined)}>
                Cancel
              </Button>
              <Button loading={pending} variant="primary" onClick={() => void revoke(confirm)}>
                Revoke access
              </Button>
            </>
          }
        >
          <div className="files-review">
            <strong>{confirm.name}</strong>
            {details(confirm)}
            <p>This ends this grant for everyone using it. Other permissions and previously saved copies remain.</p>
            {confirm.capacity && <p>Pending uploads through this grant will be cancelled.</p>}
            {error && <p role="alert">{error}</p>}
          </div>
        </Modal>
      )}
    </>
  );
}
function Events({ who, workspace }: People) {
  const client = useClient(),
    [filter, apply] = useState<AuditFilter>({}),
    [error, fail] = useState("");
  const { busy, page, more, refresh } = useReview<AuditEvent>(JSON.stringify([workspace, filter]), (cursor) =>
    client.files({ op: "audit", filter, cursor }),
  );
  const save = () =>
    exportRows("activity", [
      ["UTC", "Action", "Actor type", "Actor ID", "Actor", "Product", "Target", "Name", "Policy and scope", "Event ID"],
      ...page.items.map((r) => [
        r.at,
        r.action,
        r.actor.type,
        r.actor.id,
        who(r.actor.id),
        r.product,
        r.target,
        r.targetName,
        r.context?.join(" · "),
        r.id,
      ]),
    ]);
  return (
    <>
      <p>Search activity you’re authorized to review. Times use your device’s time zone. The export uses UTC.</p>
      <form
        className="files-review-form"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const value = (key: string) => String(data.get(key) ?? "").trim() || undefined;
          const from = value("from"),
            before = value("before");
          if (from && before && from >= before) {
            fail("The end must be after the start.");
            return;
          }
          fail("");
          apply({
            kind: value("kind") as AuditFilter["kind"],
            action: value("action"),
            actor: value("actor"),
            product: value("product"),
            target: value("target"),
            from: from ? new Date(from).toISOString() : undefined,
            before: before ? new Date(before).toISOString() : undefined,
          });
        }}
      >
        <label>
          Actor type
          <Select name="kind">
            <option value="">Everyone</option>
            {["user", "agent", "app", "link", "system"].map((k) => (
              <option key={k}>{k}</option>
            ))}
          </Select>
        </label>
        <label>
          Actor ID
          <Input name="actor" maxLength={120} placeholder="User, agent or app ID" />
        </label>
        <label>
          Action contains
          <Input name="action" maxLength={80} placeholder="e.g. shared" />
        </label>
        <label>
          Product ID
          <Input name="product" maxLength={100} placeholder="Connected app ID" />
        </label>
        <label>
          From
          <Input name="from" type="datetime-local" />
        </label>
        <label>
          Before
          <Input name="before" type="datetime-local" />
        </label>
        <label>
          Target ID
          <Input name="target" placeholder="File or folder ID" pattern="(fil|fld)_[a-zA-Z0-9]{16,40}" />
        </label>
        <div className="files-review-tools">
          <Button
            size="sm"
            type="reset"
            onClick={() => {
              fail("");
              apply({});
            }}
          >
            Clear
          </Button>
          <Button size="sm" variant="primary" type="submit">
            Find events
          </Button>
        </div>
      </form>
      {error && <p role="alert">{error}</p>}
      <ListControls busy={busy} count={page.items.length} refresh={refresh} save={save} />
      {page.items.map((r) => (
        <article key={r.id}>
          <div>
            <b>
              {r.action} · {r.targetName ?? r.target}
            </b>
            <p>
              {r.actor.type} · {who(r.actor.id)}
              {r.product ? " · " + r.product : ""}
            </p>
            {r.context?.length && <p>{r.context.join(" · ")}</p>}
            <details>
              <summary>Record IDs</summary>
              <p>Actor · {r.actor.id}</p>
              <p>Target · {r.target}</p>
              <p>Event · {r.id}</p>
            </details>
          </div>
          <time dateTime={r.at}>{stamp(r.at)}</time>
        </article>
      ))}
      {more}
    </>
  );
}
export function SecurityReview({ close, changed, events = false }: { close: () => void; changed: () => void; events?: boolean }) {
  const { viewer } = useShell(),
    [audit, show] = useState(events);
  const manager = viewer?.workspace.role === "owner" || viewer?.workspace.role === "admin";
  const members = useResource(viewer?.workspace.personal ? "members:none" : "members", (c) =>
    viewer?.workspace.personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const who = (id: string) => (id === viewer?.person.id ? "You" : (members.data?.members.find((m) => m.id === id)?.name ?? id));
  const props = { who, manager, workspace: viewer?.workspace.id ?? "" };
  return (
    <Modal open wide onClose={close} title="Access review" footer={<Button onClick={close}>Done</Button>}>
      <div className="files-review">
        {manager && (
          <div role="group" className="files-review-tools" aria-label="Access review">
            <Button size="sm" variant={!audit ? "primary" : "ghost"} aria-pressed={!audit} onClick={() => show(false)}>
              External access
            </Button>
            <Button size="sm" variant={audit ? "primary" : "ghost"} aria-pressed={audit} onClick={() => show(true)}>
              Event log
            </Button>
          </div>
        )}
        {manager && audit ? <Events {...props} /> : <Register {...props} changed={changed} />}
      </div>
    </Modal>
  );
}
