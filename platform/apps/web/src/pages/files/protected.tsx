import { Suspense, useEffect, useRef, useState, useEffectEvent } from "react";
import { Link } from "react-router";
import type { DrivePlace } from "../../client/types";
import { useClient } from "../../lib/data";
import { FileReview } from "../../lib/file-review";
import { uploadFile } from "../../lib/upload";
import { useShell } from "../../shell";
import { Button, CheckField, Input, Modal } from "../../components/ui";
import { linkPath } from "./attachments";
import { SaveToFiles } from "./embedded";
import { displayBytes, extension, limits, isValidName } from "./formats";
import { DocumentView, loading } from "./document-view";
import { incrementalCost, dollars } from "./pricing";
import { openProtected, LocalProblem, unsupported } from "./local-office";
import "./protected.css";

interface Props {
  source?: { name: string; bytes: ArrayBuffer };
  close: () => void;
  saved?: () => void;
}
type Copy = { name: string; to: DrivePlace; destination: string };
export default function ProtectedOffice({ source, close, saved }: Props) {
  const client = useClient(),
    { viewer } = useShell();
  const [actor] = useState(() => ({ person: viewer?.person.id ?? "", workspace: viewer?.workspace.id ?? "" }));
  const samePerson = actor.person === viewer?.person.id && actor.workspace === viewer.workspace.id;
  const [file, select] = useState<File>();
  const [busy, wait] = useState(false),
    [error, fail] = useState("");
  const [preview, display] = useState<Awaited<ReturnType<typeof openProtected>>>();
  const [chooser, pick] = useState(false),
    [copy, target] = useState<Copy>(),
    [confirmed, confirm] = useState(false),
    [done, success] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const clear = useRef<ArrayBuffer | null>(null);
  const [storage, estimate] = useState<{ summary: string; allowed: boolean }>();
  useEffect(() => {
    if (!copy || !preview) return;
    let stale = false;
    const bytes = preview.data.byteLength;
    void Promise.all([
      client.driveUsage(),
      copy.to.space === "private"
        ? null
        : client.files({ op: "allowance", area: copy.to.space ?? "workspace", ...(copy.to.folder ? { item: copy.to.folder } : {}) }),
    ])
      .then(([usage, budget]) => {
        if (stale) return;
        const price = incrementalCost(usage, bytes);
        const allowed =
          price.amount <= usage.quota &&
          bytes <= (usage.maxFileBytes ?? Infinity) &&
          !(usage.writesHeld && price.amount > (usage.freeBytes ?? 0)) &&
          (!budget || budget.available >= bytes);
        estimate({
          allowed,
          summary: allowed
            ? "After saving, up to " +
              displayBytes(price.amount) +
              " of " +
              displayBytes(usage.quota) +
              " used." +
              (price.monthly
                ? " Estimated " + dollars(price.monthly) + " over 30 days, including up to " + dollars(price.increase) + " more today."
                : "")
            : "This copy exceeds the available budget, storage or upload limit.",
        });
      })
      .catch(() => {
        if (!stale) estimate({ allowed: false, summary: "Couldn’t check available storage. Go back and try again." });
      });
    return () => {
      stale = true;
    };
  }, [client, copy, preview]);
  const name = source?.name ?? file?.name ?? "";
  const size = source?.bytes.byteLength ?? file?.size ?? 0;
  const supported = /^(docx|pptx|xlsx)$/.test(extension(name)) && size >= 512 && size <= limits.office!;
  const dismiss = useEffectEvent(close);
  useEffect(() => {
    const leave = () => {
      active.current?.abort();
      if (password.current) password.current.value = "";
      if (clear.current) new Uint8Array(clear.current).fill(0);
      clear.current = null;
    };
    const hide = () => {
      leave();
      dismiss();
    };
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      leave();
    };
  }, []);
  useEffect(() => {
    if (!samePerson) dismiss();
  }, [samePerson]);
  if (!samePerson) return null;
  async function open() {
    if (!name || !supported || !password.current?.value || busy || active.current) return;
    wait(true);
    fail("");
    const job = new AbortController();
    active.current = job;
    try {
      const bytes = source?.bytes ?? (await file!.arrayBuffer());
      job.signal.throwIfAborted();
      const doc = await openProtected(name, bytes, password.current!, job.signal);
      if (job.signal.aborted) {
        new Uint8Array(doc.data).fill(0);
        return;
      }
      clear.current = doc.data;
      display(doc);
    } catch (e) {
      if (!job.signal.aborted) fail(e instanceof LocalProblem ? e.message : unsupported);
    } finally {
      if (password.current) password.current.value = "";
      if (!job.signal.aborted) {
        wait(false);
        active.current = null;
      }
    }
  }
  async function save() {
    if (!storage?.allowed) return;
    if (
      !preview ||
      !copy ||
      !confirmed ||
      busy ||
      active.current ||
      source ||
      !actor.person ||
      !isValidName(copy.name) ||
      extension(name) !== extension(copy.name)
    )
      return;
    const job = new AbortController();
    active.current = job;
    wait(true);
    fail("");
    try {
      const item = await uploadFile(
        client,
        new File([preview.data], copy.name, { type: "application/zip" }),
        { actor, ...copy.to },
        { signal: job.signal },
      );
      job.signal.throwIfAborted();
      if (clear.current) new Uint8Array(clear.current).fill(0);
      clear.current = null;
      display(undefined);
      success(item.id);
      saved?.();
    } catch {
      if (!job.signal.aborted) fail("The copy could not be saved. Check file safety, access and storage, then try again.");
    } finally {
      if (!job.signal.aborted) {
        wait(false);
        active.current = null;
      }
    }
  }
  const title = done ? "Copy saved" : copy ? "Review unprotected copy" : preview ? "Local preview" : "Open protected Office file";
  const label =
    copy?.to.space === "private"
      ? "Only me"
      : copy?.to.space === "workspace"
        ? viewer?.workspace.personal
          ? "My account and its agents"
          : "Workspace members and agents"
        : "Team members and managers";
  return (
    <>
      <Modal
        open
        title={title}
        wide={!!preview && !copy}
        onClose={close}
        footer={
          <>
            <Button onClick={close}>{done ? "Done" : busy ? "Cancel" : preview ? "Close preview" : "Cancel"}</Button>
            {done ? (
              <Link className="embed-open" to={linkPath({ id: done, workspace: actor.workspace })} onClick={close}>
                Open in Files
              </Link>
            ) : copy ? (
              <>
                <Button
                  disabled={busy}
                  onClick={() => {
                    target(undefined);
                    confirm(false);
                    fail("");
                  }}
                >
                  Back
                </Button>
                <Button loading={busy} disabled={!confirmed || !storage?.allowed} variant="primary" onClick={() => void save()}>
                  Save unprotected copy
                </Button>
              </>
            ) : preview ? (
              !source && (
                <Button
                  variant="primary"
                  onClick={() => {
                    fail("");
                    pick(true);
                  }}
                >
                  Save a copy
                </Button>
              )
            ) : (
              <Button type="submit" form="files-open-office" disabled={!supported} variant="primary" loading={busy}>
                Open locally
              </Button>
            )}
          </>
        }
      >
        <div className="files-protected files-panel">
          {done ? (
            <p>
              {copy?.name} was saved without a password in {copy?.destination}. The protected original is unchanged.
            </p>
          ) : copy ? (
            <>
              <strong>{copy.name}</strong>
              <p>
                {copy.destination} · {displayBytes(preview?.data.byteLength ?? size)} · {label}
              </p>
              <p>
                Anyone with access to the destination can read this copy without a password. Files can scan, index and preview its contents.
                Hidden sheets, notes and other parts of the original are included.
              </p>
              <p role={storage && !storage.allowed ? "alert" : "status"}>{storage?.summary ?? "Checking storage…"}</p>
              <CheckField className="files-protected-confirm" checked={confirmed} disabled={busy} onChange={(e) => confirm(e.target.checked)} label={<>I want to save a
                separate copy without password protection.</>} />
            </>
          ) : preview ? (
            <>
              <strong title={name}>{name}</strong>
              <p>On this device only. Text and saved cell values may differ from the original layout. Close to discard the preview.</p>
              <div className="files-protected-reader">
                <FileReview.Provider value={null}>
                  <Suspense fallback={loading}>
                    <DocumentView doc={preview.doc} item={{ kind: "document", name }} />
                  </Suspense>
                </FileReview.Provider>
              </div>
            </>
          ) : (
            <form
              id="files-open-office"
              autoComplete="off"
              onSubmit={(e) => {
                e.preventDefault();
                void open();
              }}
            >
              <p>
                Use the current password for a modern Word, Excel or PowerPoint file up to 24 MiB. The password and preview stay on this device.
              </p>
              {source ? (
                <strong>{name}</strong>
              ) : (
                <label>
                  Protected file
                  <input
                    type="file"
                    accept=".docx,.xlsx,.pptx"
                    disabled={busy}
                    onChange={(e) => {
                      if (password.current) password.current.value = "";
                      fail("");
                      select(e.target.files?.[0]);
                    }}
                  />
                </label>
              )}
              {name && !supported && <p role="alert">Choose a DOCX, XLSX or PPTX of up to 24 MiB.</p>}
              <label>
                Office password
                <Input ref={password} type="password" autoComplete="off" maxLength={255} disabled={busy || !supported} required />
              </label>
              {busy && <p role="status">Opening on this device…</p>}
            </form>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </Modal>
      {chooser && (
        <SaveToFiles
          input={{
            product: "Local preview",
            name: name.replace(/\.[^.]+$/, "").slice(0, 210) + " (unprotected)." + extension(name),
            choose: (newName, to, destination) => {
              pick(false);
              if (extension(newName) !== extension(name)) {
                fail("Keep the original file extension when naming the copy.");
                return;
              }
              estimate(undefined);
              target({ name: newName, to, destination });
              confirm(false);
            },
          }}
          onClose={() => pick(false)}
        />
      )}
    </>
  );
}
