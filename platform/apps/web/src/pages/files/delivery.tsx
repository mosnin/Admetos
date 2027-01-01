import { Lock as JigLock, WorkspacePrinter as JigWorkspacePrinter } from "@orbit/core/icons";
import { IconAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import type { DeliveryAction, DeliveryFlags, DeliveryRule } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { Button, CheckField, Input, Modal, Select } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import { failed } from "./actions/feedback";
import { useOrganizer } from "./organizer";
import { visibleRead } from "./visible-read";
import "./delivery.css";

const names: Record<DeliveryAction, string> = {
  download: "Download originals",
  copy: "Make copies",
  offline: "Save offline",
  print: "Print",
  external: "Share outside this workspace",
  apps: "Connect apps and agents",
  share: "Grant new access",
};
const features: DeliveryAction[] = ["download", "copy", "offline", "print"];
const every: DeliveryAction[] = [...features, "external", "apps", "share"];
function summary(actions: DeliveryAction[]) {
  return actions.map((a) => names[a]).join(" · ");
}
function Controls({ value, set, all = false }: { value: DeliveryAction[]; set: (a: DeliveryAction[]) => void; all?: boolean }) {
  const includes = (a: DeliveryAction) =>
    a !== "download" && ((["copy", "apps", "offline"].includes(a) && value.includes("download")) || (a === "offline" && value.includes("copy")));
  return (
    <fieldset className="files-rule-actions">
      <legend>Restrict these actions</legend>
      {(all ? every : features).map((a) => (
        <CheckField key={a} disabled={includes(a)}
            checked={includes(a) || value.includes(a)}
            onChange={(e) => set(e.target.checked ? [...value, a] : value.filter((i) => i !== a))} label={<>{names[a]}</>} />
      ))}
    </fieldset>
  );
}

export function DeliveryControls({ item, refresh }: { item: DriveItem; refresh: () => void }) {
  const client = useClient(),
    r = useResource("files:delivery:" + item.id, (c) => c.files({ op: "delivery", id: item.id }));
  const [scope, choose] = useState<"readers" | "nonManagers">(),
    [actions, change] = useState<DeliveryAction[]>();
  const [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [message, tell] = useState("");
  const current = r.data?.own;
  const dirty = !!current && (!!scope || !!actions);
  if (!current || !r.data?.manager || r.error) return null;
  const save = async () => {
    wait(true);
    fail("");
    tell("");
    try {
      const next = await client.files({
        op: "delivery",
        id: item.id,
        set: { actions: actions ?? current.actions, scope: scope ?? current.scope, revision: current.revision },
      });
      r.set(next);
      change(undefined);
      choose(undefined);
      tell("Restrictions saved");
      refresh();
    } catch {
      fail("Couldn’t update these controls. Reopen sharing to check current permissions.");
    } finally {
      wait(false);
    }
  };
  return (
    <details className="files-delivery">
      <summary>Download, copy and print {current.actions.length > 0 ? "· Restricted" : ""}</summary>
      <div className="files-rules">
        <label>
          Apply to
          <Select
            value={scope ?? current.scope}
            onValueChange={(nextValue) => {
              choose(nextValue as typeof current.scope);
              tell("");
            }}
          >
            <option value="readers">Viewers and commenters</option>
            <option value="nonManagers">Everyone except managers</option>
          </Select>
        </label>
        <Controls
          value={actions ?? current.actions}
          set={(a) => {
            change(a);
            tell("");
          }}
        />
        <p>
          Applies to {item.kind === "folder" ? "this folder and its contents" : "all versions"}. Restricting downloads also closes copies,
          offline access, direct app reads and public downloads. Previews may be limited to text or a thumbnail.
        </p>
        <p>Browser controls can’t prevent screenshots, manual copying or reuse of a file already saved.</p>
        {!!r.data.workspace.length && <p>Workspace rules also apply · {summary(r.data.workspace)}</p>}
        <Button size="sm" loading={busy} disabled={!dirty} onClick={() => void save()}>
          Save restrictions
        </Button>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
      </div>
    </details>
  );
}

export function DeliveryNotice({ flags }: { flags?: DeliveryFlags }) {
  if (!flags?.denied.length) return null;
  return (
    <div className="files-notice files-restricted" role="note">
      <JigLock aria-hidden size={15} />
      <span>
        <b>Restricted · </b>
        {summary(flags.denied)}.{" "}
        {flags.session ? "Open Files preferences and check Devices and transfers." : flags.workspace.length
          ? "Contact a workspace administrator."
          : flags.inherited.length
            ? "Ask the parent folder’s manager."
            : "Ask the file manager for access."}
      </span>
    </div>
  );
}
export function ProtectedPreview({ id, version, current }: { id: string; version: string; current: boolean }) {
  const r = useResource("files:protected:" + id + ":" + version, (c) =>
    current ? c.files({ op: "protectedView", id, version }) : Promise.resolve(null),
  );
  return (
    <section className="files-protected" aria-label="Restricted preview">
      {!current ? (
        <p>Older versions require permission to download originals.</p>
      ) : r.error ? (
        <p role="alert">Preview unavailable. Check your access and reopen the file.</p>
      ) : !r.data ? (
        <p role="status">Preparing preview…</p>
      ) : (
        <>
          <b>Restricted preview</b>
          {r.data.thumbnail && <picture className="contents"><img decoding="async" alt="File thumbnail" src={"/api/drive/files/" + id + "/thumbnail?v=" + version} /></picture>}
          {r.data.text ? (
            <pre className="files-text">{r.data.text}</pre>
          ) : !r.data.thumbnail ? (
            <p>No text or thumbnail is available. Ask the manager for access to the original.</p>
          ) : null}
          {r.data.truncated && <p>Showing the first 32 KiB of text.</p>}
        </>
      )}
    </section>
  );
}

export function useRestrictions(items: DriveItem[], tick: number, skip = false) {
  const client = useClient();
  const [data, set] = useState<{ key: string; rows: Record<string, DeliveryFlags> }>();
  const selection = skip ? "" : items.filter((item) => /^(fil|fld)_[a-zA-Z0-9]{16,40}$/.test(item.id)).map((item) => item.id).join(".");
  const key = tick + ":" + selection;
  useEffect(() => {
    if (!selection) return;
    const ids = selection.split(".");
    return visibleRead(async (signal) => {
      const rows: Record<string, DeliveryFlags> = {};
      for (let i = 0; i < ids.length && !signal.aborted; i += 100) {
        Object.assign(rows, await client.files({ op: "deliveryFlags", ids: ids.slice(i, i + 100) }, signal));
        if (!signal.aborted) set({ key, rows: { ...rows } });
      }
    });
  }, [selection, key, client]);
  return data?.key === key ? data.rows : {};
}

export function DataRules({ close, refresh }: { close: () => void; refresh: () => void }) {
  const client = useClient(),
    { profile } = useOrganizer(),
    list = useResource("files:data-rules", (c) => c.files({ op: "dataRules" }));
  const [name, type] = useState(""),
    [actions, set] = useState<DeliveryAction[]>([]),
    [label, choose] = useState(""),
    [value, pick] = useState("");
  const [target, identify] = useState(""),
    [reason, justify] = useState(""),
    [hours, duration] = useState(1);
  const [mode, select] = useState<"observe" | "block">("observe");
  const [creating, add] = useState(false),
    [removing, remove] = useState<DeliveryRule>(),
    [exception, allow] = useState<DeliveryRule>();
  const [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [checked, confirm] = useState(false);
  const definition = profile.labels.find((row) => row.id === label);
  const run = async (fn: () => Promise<unknown>) => {
    wait(true);
    fail("");
    try {
      await fn();
      add(false);
      remove(undefined);
      allow(undefined);
      confirm(false);
      type("");
      set([]);
      choose("");
      pick("");
      select("observe");
      identify("");
      justify("");
      duration(1);
      list.reload();
      refresh();
    } catch (e) {
      fail(failed(e, "Updating data rules"));
    } finally {
      wait(false);
    }
  };
  const edit = !!(creating || removing || exception);
  const cancel = () => {
    fail("");
    add(false);
    remove(undefined);
    allow(undefined);
    confirm(false);
    identify("");
    justify("");
  };
  const validTarget = /^(fil|fld)_[A-Za-z0-9]{16,40}$/.test(target);
  return (
    <Modal
      open
      wide
      title="Data protection"
      onClose={() => !busy && close()}
      footer={
        <>
          {edit ? (
            <Button disabled={busy} onClick={cancel}>
              Cancel
            </Button>
          ) : (
            <Button onClick={close}>Done</Button>
          )}
          {creating ? (
            <Button
              variant="primary"
              loading={busy}
              disabled={!name.trim() || !actions.length || (mode === "block" && !checked) || name.trim().length < 2}
              onClick={() =>
                void run(() => client.files({ op: "createRule", name, actions, mode, label: label || undefined, value: value || undefined }))
              }
            >
              Save rule
            </Button>
          ) : removing ? (
            <Button variant="primary" loading={busy} onClick={() => void run(() => client.files({ op: "removeRule", id: removing.id }))}>
              Remove rule
            </Button>
          ) : exception ? (
            <Button
              loading={busy}
              disabled={!validTarget || reason.trim().length < 5}
              variant="primary"
              onClick={() => void run(() => client.files({ op: "exception", target, rule: exception.id, hours, reason }))}
            >
              Allow temporarily
            </Button>
          ) : (
            <Button variant="primary" onClick={() => add(true)}>
              New rule
            </Button>
          )}
        </>
      }
    >
      <div className="files-rules">
        {creating ? (
          <>
            <label>
              Rule name
              <Input value={name} maxLength={80} onChange={(e) => type(e.target.value)} placeholder="Internal reports" />
            </label>
            <label>
              Scope
              <Select
                value={label}
                onValueChange={(nextValue) => {
                  choose(nextValue);
                  pick("");
                  confirm(false);
                }}
              >
                <option value="">All files in this workspace</option>
                {profile.labels.map((l) => (
                  <option value={l.id} key={l.id}>
                    Label · {l.name}
                  </option>
                ))}
              </Select>
            </label>
            {definition && (
              <label>
                Label value
                <Select
                  value={value}
                  onValueChange={(nextValue) => {
                    pick(nextValue);
                    confirm(false);
                  }}
                >
                  <option value="">Any value</option>
                  {definition.choices.map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </Select>
              </label>
            )}
            <Controls
              value={actions}
              set={(v) => {
                set(v);
                confirm(false);
              }}
              all
            />
            <label>
              Mode
              <Select
                value={mode}
                onValueChange={(nextValue) => {
                  select(nextValue as typeof mode);
                  confirm(false);
                }}
              >
                <option value="observe">Observe and log</option>
                <option value="block">Block and log</option>
              </Select>
            </label>
            <p>
              Rules also apply to items inside matching folders, including existing files. The event log records attempts to use a restricted
              action. Browser print and clipboard controls are best effort.
            </p>
            {mode === "block" && (
              <CheckField className="files-review-tools" checked={checked} onChange={(e) => confirm(e.target.checked)} label="This affects current access, including managers and connected apps." />
            )}
          </>
        ) : removing ? (
          <>
            <strong>Remove {removing.name}?</strong>
            <p>
              Actions previously blocked by this rule may become available again. Existing links and apps will still be subject to other
              permissions.
            </p>
          </>
        ) : exception ? (
          <>
            <strong>Temporary exception · {exception.name}</strong>
            <p>
              Applies to one item and everyone with existing permission to that item. Other rules and file-manager restrictions remain active.
            </p>
            <label>
              File or folder ID
              <Input value={target} onChange={(e) => identify(e.target.value.trim())} placeholder="ID from an Admetos file link or event" />
            </label>
            <label>
              Hours
              <Select value={hours} onValueChange={(nextValue) => duration(Number(nextValue))}>
                {[1, 4, 8, 24].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </Select>
            </label>
            <label>
              Reason for workspace managers
              <Input minLength={5} value={reason} maxLength={240} onChange={(e) => justify(e.target.value)} />
            </label>
          </>
        ) : (
          <>
            <p>
              Try a rule in observation mode first. Review attempts under Files settings → Access review → Event log. These controls cannot
              prevent screenshots or recall saved copies.
            </p>
            {list.error ? (
              <p role="alert">Couldn’t load rules.</p>
            ) : !list.data ? (
              <p role="status">Checking policies…</p>
            ) : !list.data.items.length ? (
              <p>No data rules in this workspace.</p>
            ) : (
              list.data.items.map((r) => (
                <article key={r.id}>
                  <strong>
                    {r.name} · {r.mode === "observe" ? "Observing" : "Enforcing"}
                  </strong>
                  <p>
                    {r.label ? (profile.labels.find((l) => l.id === r.label)?.name ?? "Label") + " · " + (r.value ?? "Any value") : "All files"}{" "}
                    · {summary(r.actions)}
                  </p>
                  <small>{r.id}</small>
                  <div className="files-review-tools">
                    {r.mode === "block" && (
                      <Button size="sm" onClick={() => allow(r)}>
                        Add exception
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => remove(r)}>
                      Remove
                    </Button>
                  </div>
                </article>
              ))
            )}
            {!!list.data?.exceptions.length && <strong>Active exceptions</strong>}
            {list.data?.exceptions.map((e) => (
              <article key={e.rule + e.target}>
                <b>
                  {e.name} · {list.data?.items.find((i) => i.id === e.rule)?.name}
                </b>
                <p>
                  {e.reason} · Until {new Date(e.expires).toLocaleString()}
                </p>
                <Button
                  disabled={busy}
                  size="sm"
                  onClick={() =>
                    void run(() => client.files({ op: "exception", target: e.target, rule: e.rule, hours: 0, reason: "Ended by administrator" }))
                  }
                >
                  End exception
                </Button>
              </article>
            ))}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}

/** Print a snapshot of the open page. Never copy file HTML or hidden
 * elements into a print window and never fetch a second original. */
export function PrintPreview({ item }: { item: DriveItem }) {
  const client = useClient();
  const [pending, wait] = useState(false),
    [error, set] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  async function print() {
    const stage = button.current?.closest(".files-viewer")?.querySelector<HTMLElement>(".files-stage");
    if (!stage || !item.versionId) return;
    set("");
    wait(true);
    let teardown: (() => void) | undefined;
    const paper = document.createElement("section");
    paper.className = "files-print-page";
    const cleanup = () => {
      window.removeEventListener("afterprint", cleanup);
      teardown?.();
      teardown = undefined;
      paper.remove();
      if (!document.querySelector(".files-print-page")) delete document.body.dataset.filesPrint;
    };
    try {
      await client.files({ op: "print", id: item.id, version: item.versionId });
      if (!stage.isConnected || !button.current?.isConnected) return;
      const heading = document.createElement("h1");
      heading.textContent = item.name;
      paper.append(heading);
      const page = stage.querySelector<HTMLCanvasElement>(".files-pdf canvas[aria-label]");
      const image = stage.querySelector<HTMLImageElement>("img:not([hidden])");
      const documentBody=stage.querySelector<HTMLElement>("article.writer-page");
      const slide=stage.querySelector<HTMLElement>(".deck-reader .deck-holder");
      if(slide){
        const {printSlide}=await import("./slides/stage");
        teardown=printSlide(slide,paper);
        await Promise.all(Array.from(paper.querySelectorAll("img")).map(img=>img.decode()));
        if(!stage.isConnected||!button.current?.isConnected){cleanup();return;}
      } else if(documentBody){
        const {printDocument}=await import("./writer/reader");
        paper.replaceChildren(printDocument(documentBody));
        await Promise.all(Array.from(paper.querySelectorAll("img")).map(img=>img.decode()));
        if(!stage.isConnected||!button.current?.isConnected)return;
      } else if (page || (image && image.naturalWidth)) {
        const out = document.createElement("canvas");
        out.width = page?.width ?? image!.naturalWidth;
        out.height = page?.height ?? image!.naturalHeight;
        if (!out.width || !out.height || out.width * out.height > 32000000) throw new Error();
        const ctx = out.getContext("2d");
        if (!ctx) throw new Error();
        ctx.drawImage(page ?? image!, 0, 0);
        paper.append(out);
      } else {
        const body = stage.querySelector<HTMLElement>(".files-text, .files-reader-body, table, article");
        if (!body?.innerText.trim()) throw new Error();
        const text = document.createElement("pre");
        text.textContent = body.innerText;
        paper.append(text);
      }
      document.body.dataset.filesPrint = "active";
      document.body.append(paper);
      window.addEventListener("afterprint", cleanup, { once: true });
      window.print();
      setTimeout(cleanup, 30000);
    } catch {
      cleanup();
      set("Printing is restricted or this preview isn’t ready. Check permissions and try again.");
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <IconAction
        type="button"
        className="files-glyph"
        ref={button}
        aria-label="Print current preview"
        title="Print current preview"
        disabled={pending}
        onClick={() => void print()}
      >
        <JigWorkspacePrinter aria-hidden size={17} />
      </IconAction>
      {error && (
        <Modal open title="Print preview" onClose={() => set("")} footer={<Button onClick={() => set("")}>Done</Button>}>
          <p role="alert">{error}</p>
        </Modal>
      )}
    </>
  );
}
