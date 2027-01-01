import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { FileDigest, DigestEntry } from "@admetos/contracts";
import { useClient, useOnline } from "../lib/data";
import { Button } from "./ui";
import "./file-digest.css";

const event = "files:digest";
export const toggleDigest = () => window.dispatchEvent(new Event(event));
const names: Record<DigestEntry["kind"], string> = {
  budget:"Storage budget",
  share: "Shared with you",
  invite: "Invitation to Files",
  request: "Access requested",
  decision: "Access request answered",
  review: "New review note",
  approval: "Review requested",
  signature: "Signature requested",
  read: "Required reading",
};

/** No activity titles are kept in the shell while the sheet is closed.
 * Delivery runs at the first active check in a new calendar window. */
export function useFileDigest(open: boolean) {
  const client = useClient(),
    online = useOnline();
  const [current, show] = useState<{ value: FileDigest; open: boolean; client: typeof client }>();
  const seq = useRef(0);
  const [error, report] = useState(false);
  const refresh = useCallback(async () => {
    const token = ++seq.current;
    if (!online) return;
    try {
      const value = await client.files({ op: "digest", open });
      if (token === seq.current) {
        show({ value, open, client });
        report(false);
      }
    } catch {
      if (token === seq.current) {
        show(undefined);
        report(true);
      }
    }
  }, [client, online, open]);
  if (!online && current) show(undefined);
  const enabled = current?.client === client && !!current.value?.settings;
  useEffect(() => {
    const invalidate = () => { seq.current++; };
    let active = true;
    void Promise.resolve().then(() => { if (active) void refresh(); });
    if (open) window.dispatchEvent(new Event("files:refresh-activity"));
    return () => {
      active = false;
      invalidate();
    };
  }, [open, refresh]);
  useEffect(() => {
    const update = () => {
      if (!document.hidden) void refresh();
    };
    const timer = enabled ? window.setInterval(update, 120000) : undefined;
    if (enabled) window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    window.addEventListener(event, update);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener(event, update);
    };
  }, [refresh, enabled]);
  const data = current?.client === client && open === current.open && online ? current.value : undefined;
  return { data, refresh, error };
}

export function DigestCard({ digest, close }: { digest: ReturnType<typeof useFileDigest>; close: () => void }) {
  const { data, refresh } = digest;
  const client = useClient(),
    online = useOnline();
  const [busy, wait] = useState(false),
    [warning, warn] = useState(false);
  if (!data?.settings || !data.unread || !data.entries?.length) return null;
  const read = async () => {
    if (!online || busy || !data.delivery) return;
    wait(true);
    warn(false);
    try {
      await client.files({ op: "digestRead", delivery: data.delivery });
      toggleDigest();
    } catch {
      warn(true);
      void refresh();
    } finally {
      wait(false);
    }
  };
  return (
    <section aria-label="Files digest" className="file-digest">
      <header>
        <strong>Files digest</strong>
        <span>{data.unread} unread</span>
      </header>
      {data.deliveredAt && <p>{new Date(data.deliveredAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</p>}
      <ul>
        {data.entries.slice(0, 5).map((item, i) => (
          <li key={i}>
            <Link
              to={
                item.kind==="budget"?"/files?view=storage":item.file ? "/files?" + new URLSearchParams({ item: "urn:admetos:drive:file:" + item.file, details: "1" }) : "/files?view=inbox"
              }
              onClick={close}
            >
              <b>{item.name ?? names[item.kind]}</b>
              {item.name && (
                <span>
                  {names[item.kind]}
                  {item.due ? " · Due " + new Date(item.due).toLocaleDateString() : ""}
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
      {data.unread > 5 && <p>{data.unread - 5} more in Files</p>}
      <footer>
        <Link to="/files?view=inbox" onClick={close}>
          Files inbox
        </Link>
        <Button size="sm" variant="secondary" disabled={!online || busy} onClick={() => void read()}>
          Mark digest read
        </Button>
      </footer>
      <p>Marking a digest read leaves requests and reviews open.</p>
      {warning && <p role="alert">The digest changed. Check the updated list.</p>}
    </section>
  );
}
