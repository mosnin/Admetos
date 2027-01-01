import { RowAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { DocumentRecord, RecordChallenge } from "@admetos/contracts";
import type { DriveFileDetail } from "../../client/types";
import { useClient, useOnline, useResource } from "../../lib/data";
import { useShell } from "../../lib/shell-context";
import { Button, CheckField, InputField, Modal, TextControl, inputCls } from "../../components/ui";
import { dateText, labels, recordEvent } from "./record-queue";
import { toggleDigest } from "../../components/file-digest";
import "./records.css";

type Kind = DocumentRecord["kind"];
const title = (kind: Kind) => (kind === "signature" ? "Signature request" : "Required reading");
const action = (kind: Kind) => (kind === "signature" ? "Review and sign" : "Confirm reading");
const timing = (d: Date) => new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const ref = (r: DocumentRecord) => ({ id: r.file, version: r.version, record: r.id });
type Form = { mode: "request"; kind: Kind } | { mode: "cancel" | "answer"; record: DocumentRecord };
type Props = { file: DriveFileDetail; active?: string; refresh: () => void; canDownload: boolean };

function useDirectory() {
  const { viewer } = useShell();
  const personal = viewer?.workspace.personal;
  const roster = useResource(personal ? "members:none" : "members", (c) =>
    personal ? Promise.resolve({ members: [], teams: [] }) : c.members(),
  );
  const list = (roster.error ? [] : (roster.data?.members ?? [])).filter(
    (p) => !p.invited && p.id.startsWith("usr_") && p.id !== viewer?.person.id,
  );
  return {
    viewer,
    list,
    error: !!roster.error,
    label: (id: string) => (id === viewer?.person.id ? "You" : list.find((p) => p.id === id)?.name || "Member"),
  };
}
export function DocumentRecords({ file, active, refresh, canDownload }: Props) {
  const [params, update] = useSearchParams();
  const id = file.item.id,
    requested = params.get("record"),
    focus = requested && /^rcd_[A-Za-z0-9]{24}$/.test(requested) ? requested : undefined,
    current = file.item.versionId;
  const [cursors, move] = useState<string[]>([]),
    before = cursors.at(-1);
  const [form, set] = useState<Form>(),
    [message, say] = useState("");
  const [expanded, toggle] = useState<boolean>();
  const res = useResource(
    `files:document-records:${id}:${current}:${before ?? ""}:${focus ?? ""}`,
    (c) => c.files({ op: "documentRecords", id, before, focus }),
    "fresh",
  );
  const reload = res.reload,
    online = useOnline();
  const { viewer, list, error, label } = useDirectory();
  const data = res.error ? undefined : res.data;
  const last = useRef("");
  const rows = data?.items ?? [];
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);
  const focused = data?.items.some((t) => t.id === focus) ? focus : undefined;
  const [shown, remember] = useState<string>();
  if (focused && shown !== focused) {
    remember(focused);
    toggle(true);
  }
  useEffect(() => {
    if (!focused || last.current === focused) return;
    const job = requestAnimationFrame(() => {
      last.current = focused;
      target.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(job);
  }, [focused]);
  if (!viewer || !current) return null;
  if (res.error)
    return (
      <section className="files-records">
        <p role="alert">Couldn’t load reading and signature requests.</p>
        <Button size="sm" onClick={reload}>
          Try again
        </Button>
      </section>
    );
  if (!data || (!focus && !data.manager && !rows.length && !before && !data.next)) return null;
  const waiting = rows.some((t) => t.mine),
    open = expanded ?? (!!focus || (waiting && !before));
  const ready = online && active === current && data.version === current;
  const complete = (notice: string) => {
    set(undefined);
    say(notice);
    move([]);
    toggle(true);
    reload();
    refresh();
    window.dispatchEvent(new Event(recordEvent));
    toggleDigest();
  };
  const openRequest = (kind: Kind) => {
    say("");
    set({ mode: "request", kind });
  };
  const personal = viewer.workspace.personal;
  const askReading = !personal && !rows.some((t) => t.kind === "read" && t.state === "pending");
  const askSignature = canDownload && data.eligible && !rows.some((t) => t.kind === "signature" && t.state === "pending");
  return (
    <section className="files-records" aria-label="Reading and signatures">
      <RowAction
        className="files-record-toggle"
        aria-expanded={open}
        onClick={() => {
          toggle(!open);
          if (!open) reload();
        }}
      >
        <b>Reading &amp; signatures{waiting ? " · Waiting" : ""}</b>
        <span>{open ? "−" : "+"}</span>
      </RowAction>
      {open && (
        <>
          {focus && (
            <div className="files-record-actions">
              <Button
                size="sm"
                onClick={() => {
                  const q = new URLSearchParams(params);
                  q.delete("record");
                  update(q, { replace: true });
                  move([]);
                }}
              >
                Show all records
              </Button>
            </div>
          )}
          {!before && !focus && data.manager && (
            <div className="files-record-actions">
              {askReading && (
                <Button size="sm" disabled={!ready} onClick={() => openRequest("read")}>
                  Request reading
                </Button>
              )}
              {askSignature && (
                <Button size="sm" disabled={!ready} onClick={() => openRequest("signature")}>
                  {personal ? "Sign PDF" : "Request signatures"}
                </Button>
              )}
            </div>
          )}
          {data.manager && !before && !data.eligible && <p>Use a PDF up to 24 MiB for electronic signatures.</p>}
          {!ready && <p>Go online and open the current version to send or answer requests.</p>}
          {message && <p role="status">{message}</p>}
          {!rows.length && !before && <p>{focus ? "This request is unavailable." : "No requests for this document."}</p>}
          {rows.map((t) => (
            <div key={t.id} data-focus={t.id === focus} ref={t.id === focus ? target : undefined} className="files-record-row">
              <b>
                {title(t.kind)} · Version {t.number}
              </b>
              <p>
                {labels[t.state]} · Requested by {label(t.requester)}
              </p>
              {t.state === "pending" && <p>Due {dateText(t.due)}</p>}
              {t.note && <blockquote dir="auto">{t.note}</blockquote>}
              {t.recipients.map((person) => (
                <small key={person.user}>
                  {label(person.user)} ·{" "}
                  {person.decision === "read"
                    ? "Confirmed"
                    : person.decision === "signature"
                      ? "Signed"
                      : person.decision === "decline"
                        ? "Declined"
                        : t.state === "pending"
                          ? "Waiting"
                          : "No response"}
                  {person.at && " · " + dateText(person.at)}
                </small>
              ))}
              <div className="files-record-actions">
                {t.mine && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!ready || t.version !== active}
                    onClick={() => set({ mode: "answer", record: t })}
                  >
                    {action(t.kind)}
                  </Button>
                )}
                {t.mayCancel && (
                  <Button size="sm" disabled={!online} onClick={() => set({ mode: "cancel", record: t })}>
                    Cancel request
                  </Button>
                )}
              </div>
              {t.mayExport && <Package record={t} allowed={canDownload} />}
              {t.expires && <p className="files-record-expires">Record expires {new Date(t.expires).toLocaleDateString()}.</p>}
            </div>
          ))}
          <div className="files-record-actions">
            {!!cursors.length && (
              <Button size="sm" onClick={() => move((c) => c.slice(0, -1))}>
                Newer records
              </Button>
            )}
            {data.next && (
              <Button size="sm" onClick={() => move((c) => [...c, data.next!])}>
                Older records
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={reload}>
              Refresh records
            </Button>
          </div>
        </>
      )}
      {form?.mode === "request" ? (
        <Request
          file={file}
          kind={form.kind}
          onDone={complete}
          close={() => set(undefined)}
          people={[...(form.kind === "signature" ? [{ id: viewer.person.id, name: "Me", email: viewer.person.email ?? "" }] : []), ...list]}
          error={error}
          personal={personal}
        />
      ) : form?.mode === "cancel" ? (
        <Cancel record={form.record} close={() => set(undefined)} onDone={complete} />
      ) : form?.mode === "answer" ? (
        <Answer record={form.record} close={() => set(undefined)} onDone={complete} />
      ) : null}
    </section>
  );
}

type FormProps = { close: () => void; onDone: (message: string) => void };
function Request({
  file,
  kind,
  people,
  personal,
  error,
  close,
  onDone,
}: FormProps & { file: DriveFileDetail; kind: Kind; people: { id: string; name: string; email: string }[]; personal: boolean; error: boolean }) {
  const client = useClient(),
    online = useOnline();
  const [note, write] = useState(""),
    [due, choose] = useState(() => timing(new Date(Date.now() + 7 * 86400000)));
  const [picked, select] = useState<string[]>(personal && people.length ? [people[0]!.id] : []);
  const [q, filter] = useState(""),
    [warning, report] = useState(""),
    [busy, wait] = useState(false);
  const ask = async () => {
    if (busy || !online || !file.item.versionId || !picked.length) return;
    const at = Date.parse(due);
    if (!Number.isFinite(at) || at <= Date.now() || at > Date.now() + 90 * 86400000) {
      report("Choose a due date within 90 days.");
      return;
    }
    wait(true);
    report("");
    try {
      await client.files({
        op: "requestRecord",
        id: file.item.id,
        kind,
        version: file.item.versionId,
        note: note.trim(),
        due: new Date(at).toISOString(),
        recipients: picked,
      });
      onDone(personal ? "Ready for your signature." : "Request added to the recipients’ Files inbox.");
    } catch {
      report("Check that everyone has access and this version has no pending request of the same kind. Signatures need verified email.");
    } finally {
      wait(false);
    }
  };
  const choices = people.filter((p) => (p.name + " " + p.email).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Modal
      open
      title={kind === "read" ? "Request reading confirmation" : "Request electronic signatures"}
      onClose={() => !busy && close()}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!picked.length || busy || !online || !due} onClick={() => void ask()}>
            {personal ? "Prepare signature" : "Send request"}
          </Button>
        </>
      }
    >
      <div className="files-record-form">
        <b>
          {file.item.name} · Version {file.version}
        </b>
        <p>
          {kind === "read"
            ? "Recipients choose whether to confirm reading. Only the requester and file managers see all responses."
            : "The completed record includes each signer’s typed name and verified email. Signers, the requester and file managers can download the original PDF and consent record while they have file access."}
        </p>
        {!personal && (
          <>
            <label>
              Recipients · {picked.length} of 10
              <InputField type="search" className={inputCls} placeholder="Find a member" value={q} onChange={(e) => filter(e.target.value)} />
            </label>
            <div className="files-record-roster">
              {choices.map((p) => (
                <CheckField key={p.id} checked={picked.includes(p.id)}
                    disabled={!picked.includes(p.id) && picked.length === 10}
                    onChange={(e) => select(e.target.checked ? [...picked, p.id] : picked.filter((id) => id !== p.id))} label={<><span>
                    {p.name}
                    <small>{p.email}</small>
                  </span></>} />
              ))}
              {!choices.length && <p>{error ? "Couldn’t load workspace members." : "No matching members."}</p>}
            </div>
            <p>Choose people who already have access. Sharing stays the same.</p>
          </>
        )}
        <label>
          Due by
          <InputField className={inputCls} type="datetime-local" value={due} onChange={(e) => choose(e.target.value)} />
        </label>
        <label>
          Message (optional)
          <TextControl className={inputCls} rows={2} maxLength={500} value={note} onChange={(e) => write(e.target.value)} />
        </label>
        <p>
          {kind === "signature"
            ? "Completing the request keeps this PDF version with the file, including after later edits. Deleting the entire file permanently removes its record."
            : "Records expire 180 days after the due date."}
        </p>
        {warning && <p role="alert">{warning}</p>}
      </div>
    </Modal>
  );
}

function Cancel({ record, close, onDone }: FormProps & { record: DocumentRecord }) {
  const client = useClient(),
    online = useOnline();
  const [busy, wait] = useState(false),
    [failed, report] = useState(false);
  const cancel = async () => {
    wait(true);
    try {
      await client.files({ op: "cancelRecord", ...ref(record) });
      onDone("Request canceled.");
    } catch {
      report(true);
    } finally {
      wait(false);
    }
  };
  return (
    <Modal
      open
      onClose={() => !busy && close()}
      title="Cancel this request?"
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Keep request
          </Button>
          <Button variant="danger" onClick={() => void cancel()} disabled={!online || busy}>
            Confirm cancellation
          </Button>
        </>
      }
    >
      <p>
        Remaining recipients won’t be able to respond to version {record.number} of {record.name}. Previous responses stay with the record until
        it expires.
      </p>
      {failed && <p role="alert">This request changed. Refresh the records.</p>}
    </Modal>
  );
}
function Answer({ record, close, onDone }: FormProps & { record: DocumentRecord }) {
  const client = useClient(),
    online = useOnline();
  const signing = record.kind === "signature";
  const [challenge, show] = useState<RecordChallenge>();
  const [agree, agreeTo] = useState(false),
    [name, type] = useState("");
  const [busy, wait] = useState(false),
    [warning, report] = useState("");
  const [digest, setDigest] = useState("");
  const [declining, decline] = useState(false);
  const request = useRef<Promise<RecordChallenge> | null>(null);
  const verify = useRef<Promise<string> | null>(null);
  useEffect(() => {
    let live = true;
    request.current ??= client.files({ op: "prepareRecord", ...ref(record) });
    void request.current.then(
      (value) => {
        if (live) show(value);
      },
      () => {
        if (live) report("Couldn’t verify this request. Open it again to check your access.");
      },
    );
    if (signing) {
      verify.current ??= import("./signature-package").then((m) => m.inspectOriginal(client, record)).then((result) => result.digest);
      void verify.current.then(
        (hash) => {
          if (live) setDigest(hash);
        },
        () => {
          if (live) report("Couldn’t verify the PDF bytes. Check the version and your download access before signing.");
        },
      );
    }
    return () => {
      live = false;
    };
  }, [client, record, signing]);
  const canSend =
    online &&
    !!challenge &&
    !busy &&
    (declining || (agree && (!signing || (!!digest && !!challenge.email && !!name.trim() && /\p{L}/u.test(name)))));
  const submit = async () => {
    if (!canSend || !challenge) return;
    wait(true);
    report("");
    try {
      await client.files({
        op: "answerRecord",
        ...ref(record),
        token: challenge.token,
        decision: declining
          ? { type: "decline" }
          : signing
            ? { type: "signature", digest, name: name.trim(), agree: true }
            : { type: "read", agree: true },
      });
      onDone(declining ? "Request declined." : signing ? "Signature recorded for this PDF." : "Reading confirmed.");
    } catch {
      report("This confirmation may have expired. Reopen the request and check your version and access.");
    } finally {
      wait(false);
    }
  };
  return (
    <Modal
      open
      onClose={() => !busy && close()}
      title={declining ? "Decline this request?" : signing ? "Sign this PDF" : "Confirm required reading"}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          {!declining && (
            <Button variant="ghost" disabled={busy} onClick={() => decline(true)}>
              Decline
            </Button>
          )}
          <Button variant={declining ? "danger" : "primary"} disabled={!canSend} onClick={() => void submit()}>
            {declining ? "Confirm decline" : signing ? "Sign PDF" : "I’ve read it"}
          </Button>
        </>
      }
    >
      <div className="files-record-form">
        <b>
          {record.name} · Version {record.number}
        </b>
        {record.note && <p dir="auto">{record.note}</p>}
        {declining ? (
          <p>Your decision will close this request for everyone. The requester and file managers can see it.</p>
        ) : !challenge && !warning ? (
          <p role="status">Checking your account…</p>
        ) : challenge ? (
          <>
            {signing ? (
              <>
                {!challenge.email ? (
                  <p role="alert">Sign in with a verified email before signing.</p>
                ) : (
                  <>
                    <p>
                      Signed as {challenge.email}. Your typed name, verified email and the time of signing will be visible to signers, the
                      requester and file managers with file access.
                    </p>
                    <p>
                      This is an electronic consent record. It does not include a third-party digital certificate. The original PDF and completed
                      record stay together until the file is permanently deleted.
                    </p>
                    <details>
                      <summary>{digest ? "Original PDF verified" : "Verifying PDF…"}</summary>
                      <small>SHA-256 · {digest || "Checking…"}</small>
                    </details>
                    <label>
                      Type your full name
                      <InputField
                        autoComplete="off"
                        className={inputCls}
                        maxLength={120}
                        value={name}
                        onChange={(e) => {
                          type(e.target.value);
                          agreeTo(false);
                        }}
                      />
                    </label>
                  </>
                )}
              </>
            ) : (
              <p>
                The requester and file managers can see your confirmation and its time. The record expires 180 days after the due date. Opening
                the file does not confirm reading.
              </p>
            )}
            <CheckField checked={agree} onChange={(e) => agreeTo(e.target.checked)} label={<>{challenge.statement}</>} />
            <p>Confirm by {dateText(challenge.expires)} or reopen the request.</p>
          </>
        ) : null}
        {warning && <p role="alert">{warning}</p>}
      </div>
    </Modal>
  );
}

function Package({ record, allowed }: { record: DocumentRecord; allowed: boolean }) {
  const client = useClient(),
    online = useOnline();
  const pick = useRef<HTMLInputElement>(null);
  const [busy, wait] = useState(false),
    [result, show] = useState(""),
    [failed, report] = useState("");
  const run = async (input?: File) => {
    if (!online || busy || !allowed) return;
    wait(true);
    show("");
    report("");
    try {
      const mod = await import("./signature-package");
      if (input) {
        const pass = await mod.verifySigned(client, record, input);
        if (pass) show("Verified. The PDF and consent record both match Files.");
        else report("This package doesn’t match this signed record.");
      } else await mod.downloadSigned(client, record);
    } catch {
      report(
        input
          ? "Couldn’t verify this package. Check the ZIP and your current access."
          : "Couldn’t download the record. Check the original and your access.",
      );
    } finally {
      wait(false);
    }
  };
  if (!allowed) return <p>Download restrictions apply to this signed record.</p>;
  return (
    <>
      <details>
        <summary>Signed record</summary>
        <p>The ZIP contains the unchanged PDF and a readable consent record, including verified email addresses. Share it carefully.</p>
        <small>SHA-256 · {record.sha256}</small>
        <p>To verify a package, choose its ZIP. Only the two content fingerprints are sent to Files.</p>
      </details>
      <div className="files-record-actions">
        <Button size="sm" onClick={() => void run()} disabled={busy || !online}>
          Download signed ZIP
        </Button>
        <Button size="sm" onClick={() => pick.current?.click()} disabled={busy || !online}>
          Verify ZIP
        </Button>
        <input
          ref={pick}
          hidden
          aria-label="Choose signed ZIP"
          type="file"
          accept=".zip"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void run(file);
          }}
        />
      </div>
      {busy && <p role="status">Checking package…</p>}
      {result && <p role="status">{result}</p>}
      {failed && <p role="alert">{failed}</p>}
    </>
  );
}
