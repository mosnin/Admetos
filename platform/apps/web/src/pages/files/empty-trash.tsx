import { InlineAction } from "../../components/actions";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TrashProgress, TrashReview } from "@admetos/contracts";
import { ClientError } from "../../client/port";
import { Button, Modal } from "../../components/ui";
import { useClient, useResource } from "../../lib/data";
import type { Commands } from "./actions/use-commands";
import { displayBytes } from "./formats";

const counted = (n: number, noun: string, plural = noun + "s") => n.toLocaleString() + " " + (n === 1 ? noun : plural);

// A review is never refetched automatically. A later addition cannot become
// part of the set the user is about to permanently delete.
export function EmptyTrash({ space, label, commands }: { space: string; label: string; commands: Commands }) {
  const client = useClient();
  const [plan, show] = useState<TrashReview>();
  const [busy, wait] = useState(false);
  const [problem, setProblem] = useState("");
  const active = useRef(false);
  const begin = async () => {
    if (active.current) return;
    active.current = true;
    wait(true);
    setProblem("");
    try {
      const review = await client.files({ op: "trashReview", space });
      if (review.space !== space) throw new Error("Space changed");
      show(review);
    } catch {
      commands.setError("Couldn’t review this Trash. Refresh and check your access.");
    } finally {
      wait(false);
      active.current = false;
    }
  };
  const confirm = async () => {
    if (active.current || !plan || plan.space !== space || !plan.roots) return;
    active.current = true;
    wait(true);
    try {
      await client.files({ op: "trashConfirm", id: plan.id, space, items: plan.files + plan.folders, permanent: true });
      show(undefined);
      commands.refresh();
    } catch (e) {
      setProblem(
        e instanceof ClientError && e.code === "conflict"
          ? "The selection changed or expired. Review the current Trash again."
          : e instanceof ClientError && e.code === "preserved"
            ? "A preservation hold now protects an item. Review the current Trash again."
            : "Couldn’t verify the result. Close this dialog and check deletion progress before trying again.",
      );
      commands.refresh();
    } finally {
      active.current = false;
      wait(false);
    }
  };
  return (
    <>
      <Button disabled={busy || commands.busy} loading={busy && !plan} onClick={() => void begin()}>
        Empty trash
      </Button>
      {plan && (
        <Modal
          open
          title="Empty trash?"
          onClose={() => show(undefined)}
          footer={
            <>
              <Button onClick={() => show(undefined)}>{busy || !plan.roots ? "Close" : "Cancel"}</Button>
              {problem ? (
                <Button disabled={busy} onClick={() => void begin()}>
                  Review again
                </Button>
              ) : (
                plan.roots > 0 && (
                  <Button variant="danger" loading={busy} disabled={busy} onClick={() => void confirm()}>
                    Delete forever
                  </Button>
                )
              )}
            </>
          }
        >
          <div className="files-trash-check">
            <p>
              Trash in <strong dir="auto">{label}</strong>
            </p>
            {plan.roots > 0 ? (
              <>
                <p>
                  Permanently delete <strong>{counted(plan.roots, "entry", "entries")}</strong> and their contents? This cannot be undone.
                </p>
                <dl>
                  <div>
                    <dt>Files</dt>
                    <dd>{plan.files.toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>Folders</dt>
                    <dd>{plan.folders.toLocaleString()}</dd>
                  </div>
                  <div>
                    <dt>Versions</dt>
                    <dd>{plan.versions.toLocaleString()}</dd>
                  </div>
                </dl>
                <p>{displayBytes(plan.bytes)} across all versions. Other copies can still use the same stored data.</p>
                <p>Only these items will be deleted, even if more arrive later. Cleanup continues if you close Files.</p>
              </>
            ) : (
              <p>There are no eligible items to delete.</p>
            )}
            {plan.skipped > 0 && (
              <p>
                {counted(plan.skipped, "protected entry", "protected entries")} will stay in Trash, including folders that contain preserved
                or unverified files.
              </p>
            )}
            {problem && <p role="alert">{problem}</p>}
          </div>
        </Modal>
      )}
    </>
  );
}

export function TrashProgressPanel({ space, label, tick, refresh }: { space: string; label: string; tick: number; refresh: () => void }) {
  const client = useClient();
  const resource = useResource("files:empty-trash:" + space + ":" + tick, (c) => c.files({ op: "trashProgress", space }), "fresh");
  const [paused, pause] = useState(false);
  const reloadProgress = resource.reload;
  const job = resource.data?.find((row) => row.remaining);
  const refreshRef = useRef(refresh);
  useLayoutEffect(() => { refreshRef.current = refresh; });
  useEffect(() => {
    if (!job || paused) return;
    let ended = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) {
        timer = setTimeout(check, 6000);
        return;
      }
      try {
        const result = await client.files({ op: "trashContinue", space, id: job.id });
        if (ended) return;
        if (!result.remaining) refreshRef.current();
        else reloadProgress();
      } catch {
        if (!ended) pause(true);
      }
    };
    timer = setTimeout(check, 2400);
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [job, paused, client, space, reloadProgress]);
  const rows = resource.data;
  if (!rows?.length) return null;
  const render = (r: TrashProgress) => {
    const total = r.files + r.folders;
    const date = new Date(r.startedAt);
    return (
      <div className="files-trash-receipt" key={r.id}>
        <div>
          <strong>{r.remaining ? "Deleting " + counted(total, "item") : "Deleted " + counted(total, "item")}</strong>
          <small>
            {label} · {date.toLocaleDateString()} {date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
          </small>
        </div>
        {r.remaining > 0 && (
          <>
            <progress aria-label="Deletion progress" value={total - r.remaining} max={total} />
            <span>{r.remaining.toLocaleString()} left</span>
          </>
        )}
      </div>
    );
  };
  return (
    <section aria-label="Deletion progress" className="files-trash-progress">
      <div role="status">{render(rows[0]!)}</div>
      {rows.length > 1 && (
        <details>
          <summary>More deletions ({rows.length - 1})</summary>
          {rows.slice(1).map(render)}
        </details>
      )}
      {paused && job ? (
        <p>
          Background cleanup will retry.{" "}
          <InlineAction
            className="files-link"
            onClick={() => {
              pause(false);
              resource.reload();
            }}
          >
            Check progress
          </InlineAction>
        </p>
      ) : (
        <p>{job ? "Deletion continues in the background." : "Storage totals can take time to update."}</p>
      )}
    </section>
  );
}
