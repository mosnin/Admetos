import { useEffect, useState } from "react";
import { Link } from "react-router";
import type { DocumentRecord } from "@admetos/contracts";
import { useShell } from "../../lib/shell-context";
import { useResource } from "../../lib/data";
import { Button, inputCls } from "../../components/ui";
import "./records.css";

export const labels: Record<DocumentRecord["state"], string> = {
  pending: "Pending",
  completed: "Complete",
  declined: "Declined",
  expired: "Expired",
  superseded: "Version changed",
  canceled: "Canceled",
};
export const dateText = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const recordEvent = "files:records";
type Tab = "mine" | "sent" | "closed";
export function useRecordsPage(view: Tab = "mine", offset = 0) {
  const r = useResource("files:records:" + view + ":" + offset, (c) => c.files({ op: "recordQueue", view, offset }), "fresh");
  const reload = r.reload;
  useEffect(() => {
    window.addEventListener(recordEvent, reload);
    window.addEventListener("focus", reload);
    return () => {
      window.removeEventListener(recordEvent, reload);
      window.removeEventListener("focus", reload);
    };
  }, [reload]);
  const count = r.error ? 0 : (r.data?.items.length ?? 0);
  return { count, r };
}
export function RecordQueue({ compact = false }: { compact?: boolean }) {
  const [view, set] = useState<Tab>("mine"),
    [pages, move] = useState<number[]>([]);
  const { viewer } = useShell();
  const { r, count } = useRecordsPage(view, pages.at(-1));
  const next = r.data?.next;
  if (!viewer || (compact && !count)) return null;
  return (
    <section className="files-record-list" aria-label="Reading and signatures">
      <header>
        <h3>Reading &amp; signatures</h3>
        {compact ? (
          <span>{count} waiting</span>
        ) : (
          <>
            <select
              className={inputCls}
              aria-label="Record view"
              value={view}
              onChange={(e) => {
                set(e.target.value as Tab);
                move([]);
              }}
            >
              <option value="mine">Waiting for me</option>
              <option value="sent">Requested by me</option>
              <option value="closed">Answered or closed</option>
            </select>
            <Button variant="ghost" size="sm" onClick={r.reload}>
              Refresh
            </Button>
          </>
        )}
      </header>
      {r.error ? (
        <p role="alert">Couldn’t check document requests.</p>
      ) : !r.data ? (
        <p role="status">Checking document requests…</p>
      ) : !count ? (
        <p>No matching requests on this page.</p>
      ) : (
        <ul>
          {r.data.items.slice(0, compact ? 3 : 16).map((t) => {
            const state = t.mine ? "Your response is needed" : labels[t.state];
            const href =
              "/files?" +
              new URLSearchParams({
                workspace: viewer.workspace.id,
                item: "urn:admetos:drive:file:" + t.file,
                details: "1",
                record: t.id,
                ...(t.mayExport || t.state === "pending" ? { version: t.version } : {}),
              });
            return (
              <li key={t.id}>
                <Link to={href}>
                  <div>
                    <b>{t.name}</b>
                    <small>
                      {t.kind === "read" ? "Required reading" : "Signature request"} · Version {t.number} · {state}
                    </small>
                    {t.note && <span>{t.note}</span>}
                  </div>
                  <time dateTime={t.due}>{t.state === "pending" ? "Due " + dateText(t.due) : "View record"}</time>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {!compact && (
        <footer>
          {!!pages.length && (
            <Button size="sm" onClick={() => move((p) => p.slice(0, -1))}>
              Previous
            </Button>
          )}
          {next !== undefined && (
            <Button size="sm" onClick={() => move((p) => [...p, next])}>
              Next
            </Button>
          )}
        </footer>
      )}
    </section>
  );
}
