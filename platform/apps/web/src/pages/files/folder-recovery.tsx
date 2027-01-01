import { Folder as JigFolder } from "@orbit/core/icons";
import { InlineAction } from "../../components/actions";
import { useEffect, useRef, useState } from "react";
import type { FolderTransfer, FolderTransferReview } from "@admetos/contracts";
import { Button, CheckField, Modal } from "../../components/ui";
import { useTransferQueue } from "../../components/file-transfers";
import type { DriveSpaceChoice, DriveUsageView } from "../../client/types";
import { ClientError } from "../../client/port";
import { useClient, useResource } from "../../lib/data";
import { droppedFiles, sourceFiles, type SourceEntry } from "../../lib/file-drop";
import { folderManifest, remainingFolder, type FolderManifest } from "../../lib/folder-transfer";
import { estimate } from "./intake-plan";
import { incrementalCost, dollars } from "./pricing";
import { transferProof } from "./transfer-proof";
import { NewFileAudience, audienceCount as count } from "./save-audience";
import { useOrganizer } from "./organizer";
import { displayBytes } from "./formats";
import "./folder-recovery.css";

type Props = { available: boolean; workspace: string; tick: number; refresh: () => void };
type Plan = {
  manifest: FolderManifest;
  review: FolderTransferReview;
  pending: ReturnType<typeof remainingFolder>;
  usage: DriveUsageView;
  allowance?: number;
};

export function FolderRecovery({ available, tick, workspace, refresh }: Props) {
  const receipts = useResource("files:folder-transfers", (c) => c.files({ op: "folderTransfers" }), "fresh");
  const [selected, open] = useState<{ row: FolderTransfer; forget: boolean }>();
  const [update, notify] = useState("");
  const initial = useRef(tick);
  const { reload } = receipts;
  useEffect(() => {
    if (available && initial.current !== tick) {
      initial.current = tick;
      reload();
    }
  }, [available, tick, reload]);
  useEffect(() => {
    if (!receipts.data?.length) return;
    const next = Math.min(...receipts.data.map((t) => Date.parse(t.expires)));
    const timer = setTimeout(reload, Math.max(2000, next - Date.now() + 500));
    return () => clearTimeout(timer);
  }, [receipts.data, reload]);
  if (selected)
    return (
      <Continuation
        row={selected.row}
        forget={selected.forget}
        workspace={workspace}
        close={(note) => {
          open(undefined);
          notify(note ?? "");
          reload();
          refresh();
        }}
      />
    );
  if (!available)
    return update ? (
      <p className="files-notice" role="status">
        {update}
      </p>
    ) : null;
  if (receipts.error)
    return (
      <p className="files-notice" role="status">
        Couldn’t check unfinished folders.{" "}
        <InlineAction className="files-link" onClick={reload}>
          Try again
        </InlineAction>
      </p>
    );
  if (!receipts.data?.length && !update) return null;
  return (
    <>
      {update && (
        <p className="files-notice" role="status">
          {update}{" "}
          <InlineAction className="files-link" onClick={() => notify("")}>
            Dismiss
          </InlineAction>
        </p>
      )}
      {!!receipts.data?.length && (
        <section className="files-recovery" aria-label="Unfinished folders">
          <h3>
            Unfinished folders{" "}
            <InlineAction className="files-link" onClick={reload}>
              Refresh folders
            </InlineAction>
          </h3>
          <p>Choose the original folder to finish uploads. Files skips items you already saved or canceled.</p>
          <ul>
            {receipts.data.map((row) => (
              <li key={row.id}>
                <JigFolder aria-hidden size={22} />
                <div>
                  <strong dir="auto">{row.name}</strong>
                  <span>
                    {row.saved} of {row.files} files saved{row.discarded ? " · " + row.discarded + " canceled" : ""} ·{" "}
                    {row.files - row.started} waiting · {displayBytes(row.bytes)} total
                  </span>
                  <span>
                    Expires <time dateTime={row.expires}>{new Date(row.expires).toLocaleString()}</time>
                  </span>
                </div>
                <Button size="sm" onClick={() => open({ row, forget: false })}>
                  Review folder
                </Button>
                <Button size="sm" onClick={() => open({ row, forget: true })}>
                  Forget folder
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

type ReviewProps = { row: FolderTransfer; forget: boolean; workspace: string; close: (note?: string) => void };
const entryName = (s: SourceEntry) => [...s.path.slice(1), ...(s.file ? [s.file.name] : [])].join("/");
const take = (s: SourceEntry) => s.file?.size ?? 0;
function Continuation({ row, forget, workspace, close }: ReviewProps) {
  const { spaceName } = useOrganizer();
  const queue = useTransferQueue(),
    client = useClient();
  const [plan, setPlan] = useState<Plan>();
  const [issue, report] = useState("");
  const [working, setWorking] = useState("");
  const [progress, show] = useState(0);
  const [limit, extend] = useState(25);
  const [excluded, exclude] = useState(() => new Set<SourceEntry>());
  const [committing, confirm] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const ref = { id: row.id, revision: row.revision };
  const cancel = () => {
    if (!committing) {
      controller.current?.abort();
      close();
    }
  };
  const fail = (e: unknown) =>
    e instanceof ClientError && (e.code === "unavailable" || e.code === "offline")
      ? "Reconnect and try again. Files needs to check the latest progress."
      : e instanceof ClientError && e.code === "not_found"
        ? "This folder upload may have expired or been removed. Close to refresh."
        : "Choose the original folder with unchanged names, sizes, dates and contents. The destination and its sharing must also match.";
  const select = async (input: Promise<SourceEntry[]>) => {
    if (controller.current) return;
    const ac = (controller.current = new AbortController()),
      signal = ac.signal;
    setPlan(undefined);
    show(0);
    report("");
    extend(25);
    exclude(new Set());
    setWorking("Checking this folder on your device…");
    try {
      const sources = await input;
      signal.throwIfAborted();
      const manifest = await folderManifest(sources, row.salt, {
        signal,
        destinationRoot: row.name,
        progress: (n) => {
          if (!signal.aborted) show(n);
        },
      });
      signal.throwIfAborted();
      if (manifest.bytes !== row.bytes || manifest.files.length !== row.files || manifest.slots.folders.size !== row.folders) throw Error();
      setWorking("Checking destination and progress…");
      const review = await client.files({ op: "reviewFolderTransfer", ...ref, fingerprint: manifest.fingerprint }, signal);
      const pending = remainingFolder(manifest, review);
      const [usage, budget] = await Promise.all([
        client.driveUsage(),
        review.space === "private"
          ? null
          : client.files({ op: "allowance", area: review.space, ...(review.root ? { item: review.root } : {}) }, signal),
      ]);
      if (!signal.aborted)
        setPlan({ manifest, review, pending, usage, ...(typeof budget?.available === "number" ? { allowance: budget.available } : {}) });
    } catch (e) {
      if (!signal.aborted) report(fail(e));
    } finally {
      if (!signal.aborted) setWorking("");
      controller.current = null;
    }
  };
  const remove = async () => {
    if (controller.current) return;
    const control = (controller.current = new AbortController());
    confirm(true);
    try {
      await client.files({ op: "forgetFolderTransfer", ...ref }, control.signal);
      if (!control.signal.aborted) close("Folder recovery information removed.");
    } catch {
      if (!control.signal.aborted) report("Couldn’t remove this record. Close to refresh its status.");
    } finally {
      if (!control.signal.aborted) confirm(false);
      controller.current = null;
    }
  };
  const pending = plan?.pending;
  const waiting = pending?.missing.filter((s) => !excluded.has(s)) ?? [];
  const partial = pending?.pending.filter((r) => !excluded.has(r.source)) ?? [];
  const amount = waiting.reduce((n, s) => n + take(s), 0);
  const network = amount + partial.reduce((n, r) => n + r.transfer.bytes - r.transfer.receivedBytes, 0);
  const projected = plan && estimate(plan.usage, amount),
    cost = plan && incrementalCost(plan.usage, amount);
  const held =
    plan &&
    projected &&
    ((amount > 0 &&
      (projected.exceeds || (plan.usage.writesHeld && projected.over > 0) || (plan.allowance !== undefined && amount > plan.allowance))) ||
      waiting.some((s) => take(s) > (plan.usage.maxFileBytes ?? Infinity)));
  const total = waiting.length + partial.length;
  const start = async () => {
    if (!queue || !total || !plan || controller.current || held) return;
    const ac = (controller.current = new AbortController()),
      signal = ac.signal;
    const proofs = new Map<string, string>();
    report("");
    let taken = 0;
    try {
      for (const { source, transfer } of partial) {
        const check = (n: number) =>
          setWorking("Checking " + source.file.name + " · " + displayBytes(n) + " of " + displayBytes(transfer.receivedBytes));
        check(0);
        proofs.set(
          transfer.id,
          await transferProof(
            transfer,
            source.file,
            (n) => {
              if (!signal.aborted) check(n);
            },
            signal,
          ),
        );
        signal.throwIfAborted();
      }
      confirm(true);
      setWorking("Confirming folder access…");
      const drop = await client.files(
        { op: "resumeFolderTransfer", ...ref, fingerprint: plan.manifest.fingerprint, proof: plan.review.proof },
        signal,
      );
      signal.throwIfAborted();
      if (!drop.tree || drop.tree.id !== row.id || drop.tree.revision !== row.revision + 1 || drop.root !== plan.review.root) throw Error();
      for (const { source, transfer: t } of partial) {
        const ticket = await client.driveResumeTransfer(
          { id: t.id, revision: t.revision, proof: proofs.get(t.id)!, review: t.review!.proof },
          signal,
        );
        signal.throwIfAborted();
        if (!queue.resume(source.file, ticket.handle)) throw Error();
        taken++;
      }
      if (waiting.length)
        taken += queue.add(waiting, {
          space: plan.review.space as DriveSpaceChoice,
          folder: drop.root,
          drop,
          slots: plan.manifest.slots,
        }).length;
      if (taken !== total) throw Error();
      close("Resumed " + count(taken, "item") + " in " + row.name + ".");
    } catch {
      if (!signal.aborted)
        close(
          (taken ? "Started " + count(taken, "item") + ". " : "") +
            "Check the original files and review this folder again. Progress or access may have changed.",
        );
    } finally {
      controller.current = null;
    }
  };
  const all = [...(pending?.pending.map((p) => p.source) ?? []), ...(pending?.missing ?? [])];
  const toggle = (s: SourceEntry) =>
    exclude((previous) => {
      const next = new Set(previous);
      if (!next.delete(s)) next.add(s);
      return next;
    });
  const busy = !!working || committing;
  return (
    <Modal
      open
      title={forget ? "Forget this folder upload?" : "Continue a folder upload"}
      wide={!forget}
      onClose={cancel}
      footer={
        <>
          <Button disabled={committing} onClick={cancel}>
            {busy ? "Stop checking" : "Cancel"}
          </Button>
          {forget ? (
            <Button variant="danger" loading={committing} onClick={() => void remove()}>
              Forget recovery
            </Button>
          ) : (
            plan && (
              <Button variant="primary" loading={committing} disabled={!!held || !total || busy} onClick={() => void start()}>
                {total ? "Resume " + count(total, "item") : "Choose items"}
              </Button>
            )
          )}
        </>
      }
    >
      <div className="files-tree-review">
        <div className="files-tree-title">
          <JigFolder aria-hidden size={22} />
          <div>
            <strong dir="auto">{row.name}</strong>
            <small>
              {count(row.files, "file")} · {count(row.folders, "folder")} · {displayBytes(row.bytes)}
            </small>
          </div>
        </div>
        {issue && <p role="alert">{issue}</p>}
        {forget ? (
          <>
            <p>This removes your saved progress for this folder and stops other tabs from starting more files with it.</p>
            <p>Saved files stay in Files. To release space held by a partial upload, discard it separately in Unfinished uploads.</p>
          </>
        ) : (
          <>
            {!plan && !working && (
              <>
                <div
                  className="files-tree-drop"
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!controller.current) void select(droppedFiles(e.dataTransfer));
                  }}
                >
                  <p>Drop the same folder here, including any empty folders.</p>
                  <label className="files-reselect">
                    Choose original folder
                    <input
                      type="file"
                      multiple
                      aria-label="Choose original folder"
                      ref={(el) => {
                        el?.setAttribute("webkitdirectory", "");
                      }}
                      onChange={(e) => {
                        const list = Array.from(e.currentTarget.files ?? []);
                        e.currentTarget.value = "";
                        if (list.length) void select(Promise.resolve(sourceFiles(list)));
                      }}
                    />
                  </label>
                </div>
                <p>
                  Files checks names, sizes, dates and small samples on your device. Only a combined fingerprint is sent for matching. If
                  the folder has changed, you can still review partial uploads individually.
                </p>
              </>
            )}
            {working && (
              <div role="status">
                <p>{working}</p>
                {!plan && <progress max={row.files} value={progress} aria-label="Files checked" />}
              </div>
            )}

            {plan && pending && cost && projected && (
              <>
                <section aria-label="Destination" className="files-tree-note">
                  <strong>
                    <bdi>{workspace}</bdi> / <bdi>{plan.review.destination.name ?? spaceName(plan.review.space as DriveSpaceChoice)}</bdi> /{" "}
                    <bdi>{row.name}</bdi>
                  </strong>
                  <NewFileAudience result={plan.review.destination} workspace={workspace} />
                </section>
                <div className="files-tree-status">
                  <div>
                    <strong>{pending.saved}</strong>
                    <small>Already saved</small>
                  </div>
                  <div>
                    <strong>{pending.pending.length}</strong>
                    <small>Started</small>
                  </div>
                  <div>
                    <strong>{pending.missing.length}</strong>
                    <small>Waiting</small>
                  </div>
                </div>
                {pending.skipped > 0 && (
                  <p>
                    {count(pending.skipped, "item")} discarded, busy or unavailable. Files will skip these. Check any remaining reservations
                    in Unfinished uploads.
                  </p>
                )}
                {!!all.length && (
                  <>
                    <div className="files-tree-row">
                      <strong>
                        {total} selected · {displayBytes(network)} left to send
                      </strong>
                      <InlineAction
                        type="button"
                        className="files-link"
                        disabled={busy}
                        onClick={() => exclude(excluded.size ? new Set() : new Set(all))}
                      >
                        {excluded.size ? "Select all" : "Clear selection"}
                      </InlineAction>
                    </div>
                    <ul aria-label="Remaining items" tabIndex={0}>
                      {all.slice(0, limit).map((s, i) => {
                        const t = pending.pending[i]?.transfer;
                        return (
                          <li key={i}>
                            <CheckField checked={!excluded.has(s)} disabled={busy} onChange={() => toggle(s)} label={<><span>
                                <bdi>{entryName(s)}</bdi>
                                <small>
                                  {t
                                    ? "Check " + displayBytes(t.receivedBytes) + " saved · Send " + displayBytes(t.bytes - t.receivedBytes)
                                    : s.file
                                      ? "Waiting · " + displayBytes(s.file.size)
                                      : "Empty folder"}
                                </small>
                              </span></>} />
                          </li>
                        );
                      })}
                    </ul>
                    {all.length > limit && (
                      <Button size="sm" disabled={busy} onClick={() => extend((n) => n + 50)}>
                        Show more items
                      </Button>
                    )}
                    <p>
                      Up to {displayBytes(projected.projected)} of {displayBytes(plan.usage.quota)} after upload, including reservations.{" "}
                      {plan.allowance !== undefined && "Library allowance remaining before upload · " + displayBytes(plan.allowance) + "."}
                    </p>
                    {cost.monthly > 0 && (
                      <p>
                        Estimated storage cost · {dollars(cost.today)} today and {dollars(cost.monthly)} for 30 days at this usage.
                      </p>
                    )}
                    {held && <p role="alert">Check your storage and file size limits. Choose fewer items or make space before resuming.</p>}
                    <p>
                      Files checks saved parts before resuming. Other tabs can’t start more files from this folder once you continue here.
                    </p>
                  </>
                )}
                {!all.length && <p>Nothing to resume right now. Check individual reservations or forget the folder.</p>}
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
