import { Check as JigCheck, FileText as JigFileText, User as JigUser } from "@orbit/core/icons";
import { personalReaders, personalRoot, rootName } from "../../lib/files-destination";
import { useEffect, useRef, useState, useEffectEvent } from "react";
import { useNavigate } from "react-router";
import type { AccountCopyReplies, CopyDestination, CopyReview, CopyStatus } from "@admetos/contracts";
import type { DriveItem } from "../../client/types";
import { ClientError } from "../../client/port";
import { useClient } from "../../lib/data";
import { useFileWorkspaces } from "./workspaces";
import { useShell } from "../../shell";
import { Button, Input, Select, Modal } from "../../components/ui";
import { displayBytes } from "./formats";
import { GiB, dollars } from "./pricing";
import "./account-copies.css";

const when = (time: string) => new Date(time).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const problem = (e: unknown, offer: boolean) => {
  if (e instanceof ClientError) {
    if (e.code === "forbidden") return "Check your verified email, access to this file and the workspace transfer policy.";
    if (e.code === "not_found" || e.code === "invalid")
      return offer
        ? "Check the current file and recipient address. Refresh Files if the file has changed."
        : "Check the code and receiving account. This offer may have ended or the file may have changed.";
    if (e.code === "conflict")
      return "Review the current file and active transfers again. An earlier session may have already started this copy.";
    if (e.code === "blocked") return "Inspection blocked this file. No copy was added.";
    if (["full", "unpaid", "too_large"].includes(e.code))
      return "Check the receiving workspace’s storage, transfer budget and file size limit.";
  }
  return "Check your connection and the destination for completed copies. You can review the same code to continue an unfinished transfer.";
};
type Props = { file: DriveItem | null; refresh: () => void; devices: () => void; close: () => void };

export default function AccountCopies({ file, close, devices, refresh }: Props) {
  const { viewer } = useShell(),
    client = useClient(),
    navigate = useNavigate();
  const actor = { person: viewer?.person.id ?? "", workspace: viewer?.workspace.id ?? "" };
  const personal = !!viewer?.workspace.personal,
    email = viewer?.person.email ?? "";
  const directory = useFileWorkspaces();
  const others = (directory.data?.workspaces ?? viewer?.workspaces ?? []).filter((w) => w.id !== actor.workspace && !w.personal);
  const [access, show] = useState<CopyStatus>(),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [message, tell] = useState("");
  const [place, pick] = useState(personal ? "address" : "personal"),
    [address, edit] = useState(""),
    [org, enterOrg] = useState("");
  const [issued, issue] = useState<AccountCopyReplies["offerCopy"]>(),
    [confirming, confirm] = useState(false);
  const [review, inspect] = useState<CopyReview>(),
    [code, enter] = useState(""),
    [done, finish] = useState<string>();
  const [progress, report] = useState<number>(),
    [working, work] = useState(false),
    [withdraw, ask] = useState("");
  const stop = useRef(false),
    open = useRef(true);
  const recv = place === "address" ? address.trim() : email;
  const workspace = place === "id" ? org.trim() : others.find((w) => w.id === place)?.id;
  const destination: CopyDestination = workspace ? { kind: "workspace", workspace } : { kind: "personal", email: recv };
  const valid =
    place === "id"
      ? /^org_[a-zA-Z0-9_-]{2,80}$/.test(org.trim()) && org.trim() !== actor.workspace
      : place === "address"
        ? /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recv) && (!personal || recv.toLowerCase() !== email.toLowerCase())
        : place === "personal" || !!workspace;
  const location = workspace ? "Only me in " + (others.find((w) => w.id === workspace)?.name ?? workspace) : "Personal Files";
  const allowed = access?.verified && access.allowed;
  const label = rootName(personal);
  const cost = review ? (Math.max(0, review.bytes - review.included) * review.microsPerGiBMonth) / GiB : 0;
  const maxed = review && (review.bytes > review.maxBytes || review.bytes > review.available);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    fail("");
    tell("");
    wait(true);
    try {
      await action();
    } catch (e) {
      if (open.current) fail(problem(e, !!file));
    } finally {
      if (open.current) wait(false);
    }
  }
  async function load() {
    show(await client.files({ op: "accountCopies", actor }));
  }
  const initialLoad = useEffectEvent(() => run(load));
  useEffect(() => {
    open.current = true;
    stop.current = false;
    let mounted = true;
    void Promise.resolve().then(() => { if (mounted) void initialLoad(); });
    return () => {
      mounted = false;
      open.current = false;
      stop.current = true;
    };
  }, []);
  const leave = () => {
    stop.current = true;
    open.current = false;
    close();
  };
  const reset = () => {
    inspect(undefined);
    report(undefined);
    fail("");
    tell("");
    confirm(false);
    ask("");
  };
  async function offer() {
    if (!file?.versionId || !valid) return;
    issue(await client.files({ op: "offerCopy", file: file.id, version: file.versionId, actor, destination }));
    confirm(false);
  }
  async function check() {
    reset();
    const r = await client.files({ op: "reviewCopy", actor, code: code.trim() });
    if (r.destination !== personalRoot(personal)) throw new ClientError("conflict");
    inspect(r);
    report(r.transferred);
  }
  async function receive() {
    if (!review || maxed) return;
    stop.current = false;
    work(true);
    try {
      let received = review.transferred;
      while (!stop.current) {
        const r = await client.files({ op: "receiveCopy", actor, code: code.trim(), review: review.review });
        if (!open.current) return;
        report(r.transferred);
        if (r.file) {
          finish(r.file);
          enter("");
          refresh();
          return;
        }
        if (r.transferred <= received) throw Error();
        received = r.transferred;
      }
      tell("Paused. Review the same code to continue before it expires.");
    } finally {
      if (open.current) {
        work(false);
        refresh();
        void load().catch(() => {});
      }
    }
  }
  async function cancel(id: string) {
    await client.files({ op: "cancelCopy", actor, id });
    reset();
    issue(undefined);
    enter("");
    refresh();
    tell("Offer cancelled. The original stays in place.");
    await load();
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      tell("Copied to clipboard.");
    } catch {
      fail("Select the text and use the copy command on your device.");
    }
  }
  const remove = (id: string) =>
    withdraw === id ? (
      <div className="files-copy-buttons">
        <Button disabled={busy} onClick={() => ask("")}>
          Keep
        </Button>
        <Button disabled={busy} onClick={() => void run(() => cancel(id))}>
          Confirm cancellation
        </Button>
      </div>
    ) : (
      <Button disabled={busy} onClick={() => ask(id)}>
        Cancel offer
      </Button>
    );
  const pending = access
    ? [...access.receiving.map((r) => ({ ...r, incoming: true })), ...access.sent.map((r) => ({ ...r, incoming: false }))]
    : [];
  return (
    <Modal
      open
      title={file ? "Copy to another account" : "Account copies"}
      onClose={leave}
      footer={
        <>
          {working ? (
            <Button
              onClick={() => {
                stop.current = true;
                tell("Stopping after the current step…");
              }}
            >
              Pause transfer
            </Button>
          ) : (
            <Button disabled={busy} onClick={leave}>
              {done || issued ? "Done" : "Close"}
            </Button>
          )}
          {!busy && error && !review && !issued && <Button onClick={() => void run(load)}>Refresh access</Button>}
          {!working && access && !access.allowed && <Button onClick={devices}>Devices and transfers</Button>}
          {allowed && file && !issued && (
            <>
              {confirming && (
                <Button disabled={busy} onClick={() => confirm(false)}>
                  Back
                </Button>
              )}
              <Button disabled={!valid || busy} variant="primary" onClick={() => (confirming ? void run(offer) : confirm(true))}>
                {confirming ? "Create one-use code" : "Review recipient"}
              </Button>
            </>
          )}
          {allowed &&
            !file &&
            !done &&
            !working &&
            (review ? (
              <>
                <Button disabled={busy} onClick={reset}>
                  Back
                </Button>
                <Button variant="primary" disabled={busy || !!maxed} onClick={() => void run(receive)}>
                  {progress ? "Resume copy" : personal ? "Save to My files" : "Save a private copy"}
                </Button>
              </>
            ) : (
              <Button disabled={busy || !/^acf_[a-zA-Z0-9]{32}$/.test(code.trim())} variant="primary" onClick={() => void run(check)}>
                Review file
              </Button>
            ))}
          {done && (
            <Button
              variant="primary"
              onClick={() => {
                leave();
                void navigate("/files?" + new URLSearchParams({ item: "urn:admetos:drive:file:" + done }));
              }}
            >
              Open copy
            </Button>
          )}
        </>
      }
    >
      <div className="files-form-stack files-copy-account" aria-busy={busy}>
        {access && (
          <div className="files-copy-identity">
            <JigUser aria-hidden size={19} />
            <span>
              <strong>{viewer?.workspace.name}</strong>
              <small>{email}</small>
            </span>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {!access && busy && <p role="status">Checking transfer access…</p>}
        {access && !access.verified && <p>Verify your Admetos email and sign in again to transfer files.</p>}
        {access && !access.allowed && (
          <p>
            This workspace restricts transfers. A manager can review external sharing, downloads and account transfers in Files preferences.
          </p>
        )}
        {allowed && file && (
          <>
            <div className="files-copy-sheet">
              <JigFileText aria-hidden size={22} />
              <span>
                <strong>{file.name}</strong>
                <small>{displayBytes(file.sizeBytes ?? 0)} · Current version only</small>
              </span>
            </div>
            {issued ? (
              <>
                <div className="files-copy-review">
                  <strong>Ready for {recv}</strong>
                  <p>
                    {location} · Use by {when(issued.expires)}
                  </p>
                  <label>
                    One-use code
                    <Input readOnly value={issued.code} onFocus={(e) => e.target.select()} spellCheck={false} />
                  </label>
                  <Button variant="primary" onClick={() => void copy(issued.code)}>
                    Copy code
                  </Button>
                  <p>
                    Pass this code privately. The recipient opens Files in that account and chooses <strong>New → Receive a file</strong>.
                    The code won’t be shown again.
                  </p>
                </div>
                {remove(issued.id)}
              </>
            ) : confirming ? (
              <>
                <div className="files-copy-review">
                  <h3>{location}</h3>
                  <strong>{recv}</strong>
                  <p>
                    The verified recipient can see your email, file name and size, then save an independent copy and share it. You can
                    cancel until they finish.
                  </p>
                  <p>The original, sharing permissions, comments and earlier versions stay here. Admetos won’t send an email.</p>
                </div>
              </>
            ) : (
              <>
                <label>
                  Destination
                  <Select
                    value={place}
                    onValueChange={(nextValue) => {
                      pick(nextValue);
                      fail("");
                    }}
                  >
                    {!personal && <option value="personal">My personal Files</option>}
                    {others.map((w) => (
                      <option key={w.id} value={w.id}>
                        Only me in {w.name}
                      </option>
                    ))}
                    <option value="address">Another person’s personal Files</option>
                    <option value="id">My other workspace by ID</option>
                  </Select>
                </label>
                {directory.error && (
                  <p>
                    Couldn’t load linked workspaces.{" "}
                    <Button size="sm" onClick={directory.reload}>
                      Retry
                    </Button>
                  </p>
                )}
                {place === "address" && (
                  <label>
                    Recipient’s verified email
                    <Input type="email" autoComplete="off" maxLength={254} value={address} onChange={(e) => edit(e.target.value)} />
                  </label>
                )}
                {place === "id" && (
                  <>
                    <label>
                      Destination workspace ID
                      <Input
                        maxLength={84}
                        placeholder="org_…"
                        autoComplete="off"
                        spellCheck={false}
                        value={org}
                        onChange={(e) => enterOrg(e.target.value)}
                      />
                    </label>
                    <p>Use the same Admetos identity. Find the workspace ID under New → Receive a file in that workspace.</p>
                  </>
                )}
                <p>
                  A one-use code lets the recipient review and accept this copy for up to 30 minutes. Both accounts must allow transfers.
                </p>
              </>
            )}
          </>
        )}
        {allowed && !file && (
          <>
            {done ? (
              <div role="status" className="files-copy-review">
                <h3>
                  <JigCheck aria-hidden /> Saved in {label}
                </h3>
                <strong>{review?.name}</strong>
                <p>
                  {personal ? personalReaders + " can open this copy." : "Only you can open this copy unless you share it."} The original
                  stays in the sending account.
                </p>
              </div>
            ) : review ? (
              <>
                <div className="files-copy-sheet">
                  <JigFileText aria-hidden size={22} />
                  <span>
                    <strong>{review.name}</strong>
                    <small>
                      {review.mediaType} · {displayBytes(review.bytes)}
                    </small>
                  </span>
                </div>
                <div className="files-copy-review">
                  <dl>
                    <dt>From</dt>
                    <dd>{review.sender}</dd>
                    <dt>Save to</dt>
                    <dd>
                      {label} · {viewer?.workspace.name}
                    </dd>
                    <dt>Access</dt>
                    <dd>{personal ? personalReaders : "Only you"}</dd>
                    <dt>Available</dt>
                    <dd>{displayBytes(review.available)}</dd>
                    <dt>Extra storage</dt>
                    <dd>{cost ? "Up to " + dollars(cost) + " / 30 days" : "Included"}</dd>
                    <dt>Expires</dt>
                    <dd>{when(review.expires)}</dd>
                  </dl>
                  <p>This copy will be inspected and saved in your account. It won’t receive updates to the original.</p>
                  {maxed && (
                    <p role="alert">
                      {review.bytes > review.maxBytes
                        ? "Exceeds your file limit of " + displayBytes(review.maxBytes) + "."
                        : "This file needs more space than is available."}
                    </p>
                  )}
                  {(working || !!progress) && (
                    <div role="status">
                      <progress value={progress ?? 0} max={review.bytes || 1} />
                      {displayBytes(progress ?? 0)} of {displayBytes(review.bytes)} · {working ? "Copying and checking…" : "Paused"}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <>
                <label>
                  Receive a file
                  <Input
                    value={code}
                    autoComplete="off"
                    spellCheck={false}
                    autoCapitalize="none"
                    maxLength={64}
                    placeholder="Paste your one-use code"
                    onChange={(e) => {
                      enter(e.target.value);
                      fail("");
                      tell("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && /^acf_[a-zA-Z0-9]{32}$/.test(code.trim())) void run(check);
                    }}
                  />
                </label>
                <p>
                  Only accept files you expect. Review the sender, file and storage cost before saving to <strong>{label}</strong>.
                </p>
                {!personal && (
                  <details>
                    <summary>Receive from my other workspace</summary>
                    <div className="files-copy-review">
                      <p>
                        To send from your other workspace, choose <strong>My other workspace by ID</strong> and enter this ID.
                      </p>
                      <code>{actor.workspace}</code>
                      <Button onClick={() => void copy(actor.workspace)}>Copy workspace ID</Button>
                    </div>
                  </details>
                )}
              </>
            )}
          </>
        )}
        {!issued && !done && !working && !review && !!pending.length && (
          <section>
            <h3>Pending copies</h3>
            {pending.map((r) => (
              <div key={r.id} className="files-copy-pending">
                <span>
                  <strong>{r.name ?? "Unavailable source"}</strong>
                  <small>
                    {r.incoming ? "Receiving" : "Sending"} · Expires {when(r.expires)}
                  </small>
                </span>
                {remove(r.id)}
              </div>
            ))}
          </section>
        )}
      </div>
    </Modal>
  );
}
