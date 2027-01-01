// A public Drive link has no workspace session. Show only the request's own
// metadata, the visitor's selection and the receipts returned for this tab.
import { useEffect, useRef, useState, type DragEvent } from "react";
import { useParams } from "react-router";
import {
  ArrowUp, CircleAlert, CircleCheck, CloudUpload, FileText, FileUp, FolderOpen,
  Link2Off, LockKeyhole, Plus, X,
} from "lucide-react";
import { ClientError } from "../client/port";
import type { DriveRequestView } from "../client/types";
import { BrandLogo } from "../components/brand-logo";
import { TickMeter } from "../components/data";
import { GroupSkeleton } from "../components/group-list";
import { Badge, Button, Empty, ERROR_COPY } from "../components/ui";
import { useClient, useResource } from "../lib/data";
import { bytes } from "../lib/format";
import { uploadToRequest } from "../lib/upload";
import "../styles/request.css";

type Row = {
  id: number;
  file: File;
  sent: number;
  state: "selected" | "waiting" | "sending" | "sent" | "blocked" | "failed";
  error?: string;
  handle?: string;
  retry?: boolean;
};

function failure(error: unknown) {
  if (error instanceof ClientError) {
    switch (error.code) {
      case "not_found":
      case "forbidden": return "This link no longer works. Ask for a new one.";
      case "full": return "This request can’t take more files. Contact the sender.";
      case "unpaid": return "The sender needs to check their Drive storage.";
      case "too_large": return ERROR_COPY.too_large;
      case "invalid": return "Check the file name, size and type.";
      case "conflict": return "Ask the sender to check the current version before trying again.";
    }
  }
  return "Delivery unconfirmed. Check with the sender before starting over.";
}

export function RequestPage() {
  const token = useParams().token ?? "";
  // Never carry files or feedback across two different requests.
  return <main className="drive-intake">
    <header><BrandLogo brand="admetos" size={34}/>Admetos <span>Drive</span></header>
    {token ? <Request key={token} token={token}/> : <Closed/>}
  </main>;
}

function Closed() {
  return <Empty title="This link no longer works" icon={<Link2Off size={28}/>}>
    Ask the person who sent the link for a new one. Keep the replacement link private.
  </Empty>;
}

function Request({ token }: { token: string }) {
  const resource = useResource("request:" + token, c => c.fileRequest(token));
  useEffect(() => { document.title = "File request · Admetos Drive"; }, []);
  if (resource.error && ["not_found", "forbidden"].includes(resource.error.code)) return <Closed/>;
  if (resource.status === "error") return <Empty title="Couldn’t open the request"
    action={<Button onClick={resource.reload}>Try again</Button>}>
    Check your connection. If this continues, contact the person who shared the link.
  </Empty>;
  if (resource.status === "loading") return <GroupSkeleton rows={3}/>;
  return <Intake token={token} request={resource.data} stale={!!resource.error} refresh={resource.reload}/>;
}

function Intake({ token, request, stale, refresh }: {
  token: string; request: DriveRequestView; stale: boolean; refresh: () => void;
}) {
  const client = useClient();
  const [rows, setRows] = useState<Row[]>([]);
  const [issue, warn] = useState("");
  const [dragging, drag] = useState(false);
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const key = useRef(0);
  const active = useRef(false);
  const edit = !!request.edit;
  const selected = rows.filter(row => row.state === "selected");
  const previous = rows.filter(row => row.state !== "selected");
  const count = selected.length;
  const amount = selected.reduce((sum, row) => sum + row.file.size, 0);
  const expires = new Date(request.expiresAt);
  const complete = rows.filter(row => row.state === "sent").length;
  const locked = busy || stale;

  function add(list: FileList | null) {
    if (!list?.length || active.current || stale) return;
    if (edit && (list.length !== 1 || count)) {
      warn("Only one file can become the new version. Remove your selection before choosing another.");
      return;
    }
    warn("");
    const fresh = Array.from(list, file => ({ id: ++key.current, file, sent: 0, state: "selected" as const }));
    setRows(current => [...current, ...fresh]);
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    drag(false);
    add(event.dataTransfer.files);
  }

  function change(id: number, patch: Partial<Row>) {
    setRows(current => current.map(r => r.id === id ? { ...r, ...patch } : r));
  }

  async function send(batch: Row[]) {
    if (active.current || stale || !batch.length || (edit && batch.length > 1)) return;
    active.current = true;
    setBusy(true);
    warn("");
    const queue = new Set(batch.map(r => r.id));
    setRows(current => current.map(r => queue.has(r.id) ? { ...r, state: "waiting" } : r));
    try {
      // The existing resumable uploader already transfers parts in parallel.
      for (const row of batch) {
        change(row.id, { state: "sending" });
        try {
          const receipt = await uploadToRequest(client, token, row.file, {
            handle: row.handle,
            onHandle: handle => change(row.id, { handle }),
            onProgress: sent => change(row.id, { sent }),
          });
          change(row.id, { state: receipt.blocked ? "blocked" : "sent", sent: receipt.bytes });
        } catch (error) {
          const retry = error instanceof ClientError && ["offline", "unavailable"].includes(error.code);
          change(row.id, { state: "failed", error: failure(error), retry });
          if (error instanceof ClientError && ["not_found", "forbidden", "full", "unpaid", "offline"].includes(error.code)) {
            setRows(current => current.map(r => r.state === "waiting" ? { ...r, state: "selected" } : r));
            break;
          }
        }
      }
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  return <section className="intake-content" onDrop={drop}
    onDragOver={e => { e.preventDefault(); drag(!locked && e.dataTransfer.types.includes("Files")); }}
    onDragLeave={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) drag(false); }}>
    <div className="intake-heading">
      <Badge tone="accent" icon={edit ? FileUp : FolderOpen}>{edit ? "New file version" : "File request"}</Badge>
      <h1><bdi>{request.folder}</bdi></h1>
      <p>Link expires <time dateTime={request.expiresAt}>{expires.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time></p>
    </div>
    {request.note && <div className="intake-note">
      <span>Note from the sender</span><blockquote dir="auto">{request.note}</blockquote>
    </div>}
    <div className="intake-drop" data-active={dragging || undefined} data-empty={!count && !previous.length || undefined}>
      {!count && !previous.length && <div className="intake-mark" aria-hidden><CloudUpload size={31}/></div>}
      <input ref={picker} type="file" multiple={!edit} hidden disabled={locked}
        onChange={e => { add(e.currentTarget.files); e.currentTarget.value = ""; }}/>
      <Button variant={count || previous.length ? "secondary" : "primary"} disabled={locked || (edit && count > 0)}
        onClick={() => picker.current?.click()}>
        {!edit && count > 0 && <Plus size={15}/>}
        {edit ? "Choose a new version" : count ? "Add files" : "Choose files"}
      </Button>
      <p>{dragging ? "Drop to review" : count ? "Review your selection below." :
        edit ? "Drop one file here to review it." : "Or drop files here. Review them before sending."}</p>
    </div>
    {issue && <p className="intake-error" role="alert">{issue}</p>}
    {stale && <p className="intake-error" role="alert">Refresh the request before sending. <button className="orbit-link" onClick={refresh}>Refresh</button></p>}
    {count > 0 && <section className="intake-list" aria-label="Review selection">
      <header><h2>Ready to review</h2><span>{bytes(amount)}</span></header>
      <ul>{selected.map(row => <li key={row.id}>
        <FileText aria-hidden size={20}/><div><bdi>{row.file.name}</bdi><small>{bytes(row.file.size)}</small></div>
        <Button variant="ghost" size="icon" aria-label={"Remove " + row.file.name} disabled={busy}
          onClick={() => { setRows(current => current.filter(r => r.id !== row.id)); warn(""); }}><X size={18}/></Button>
      </li>)}</ul>
      <footer>
        <p>{edit ? "Sending replaces the current version of " : "Send to "}<bdi>{request.folder}</bdi>.</p>
        <Button variant="primary" disabled={locked} onClick={() => void send(selected)}>
          {edit ? "Send new version" : "Send " + count + (count === 1 ? " file" : " files")}<ArrowUp size={17}/>
        </Button>
      </footer>
    </section>}
    <div role="status" className="sr-only">{busy ? "Sending files" : previous.length ? complete + " of " + previous.length + " sent" : count + " selected"}</div>
    {previous.length > 0 && <section className="intake-list" aria-label="Upload results">
      <header><h2>{busy ? "Sending" : "Transfers"}</h2><span>{complete} of {previous.length} sent</span></header>
      <ul>{previous.map(row => <li key={row.id} data-state={row.state}>
        {row.state === "sent" ? <CircleCheck size={20}/> :
          row.state === "blocked" || row.state === "failed" ? <CircleAlert size={20}/> : <FileUp size={20}/>}
        <div><bdi>{row.file.name}</bdi>
          <small>{row.state === "failed" ? row.error : row.state === "blocked" ? "Refused by the virus scan" :
            row.state === "waiting" ? "Waiting" : row.state === "sent" ? "Sent · " + bytes(row.sent) :
              row.sent === row.file.size ? "Confirming delivery…" : bytes(row.sent) + " of " + bytes(row.file.size)}</small>
        </div>
        {row.state === "sending" && <span className="intake-meter">
          <TickMeter label={"Sending " + row.file.name} value={row.sent} max={Math.max(row.file.size, 1)} ticks={16} tone="accent"/>
        </span>}
        {row.state === "failed" && row.retry && <Button disabled={locked || (edit && count > 0)} size="sm"
          onClick={() => void send([row])}>{row.handle ? "Resume" : "Retry"}</Button>}
      </li>)}</ul>
    </section>}
    <div className="intake-privacy"><LockKeyhole aria-hidden size={17}/><p>
      Only send files if you recognize the request. Confirm the destination with the sender first.
      {!edit && " This link does not show you the other files in the folder."}
    </p></div>
  </section>;
}
