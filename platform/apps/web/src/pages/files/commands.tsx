import { useEffect, useRef, useState } from "react";
import { useOrganizer } from "./organization";
import { ReviewDelivery, type Delivery, type ClipboardItems } from "./transfer-actions";
import type { BulkInput } from "../../client/port";
import type { DriveItem, DrivePlace } from "../../client/types";
import { Button, Modal } from "../../components/ui";
import { useClient } from "../../lib/data";
import { failed, moveFrom, MoveSheet, withRecent } from "./actions";
import { ClientError } from "../../client/port";
import type { Action } from "./browser";
import { fileLink } from "./formats";
import { useShell } from "../../shell";
import { ColorDialog } from "./display";
import { ArchiveDownload, partUrl, type DownloadRequest } from "./download-parts";
import { PlanActions } from "./assist";
import { Inquiry, type InquiryInput } from "./sources";
import { RestoreHistory } from "./restore-history";

type Undo = () => Promise<void>;
type Status = { text: string; undo?: Undo };
type Move = { items: DriveItem[]; copy: boolean; shortcut?: boolean; here: DrivePlace };
type Purge = { items: DriveItem[]; lastCopy?: boolean };

export function useCommands(refresh: () => void) {
  const client = useClient();
  const { viewer } = useShell();
  const [editing, setEditing] = useState<string | null>(null);
  const session = useRef(0);
  const edit = (id: string | null) => {
    session.current++;
    setEditing(id);
  };
  const [clip, setClip] = useState<ClipboardItems>();
  const [downloadRequest, showDownload] = useState<DownloadRequest>();
  const [planned,planActions]=useState<DriveItem[]>();
  const [inquiry, ask] = useState<InquiryInput>();
  const [restoreFiles, showRestore] = useState<string[]>();
  const [delivery, setDelivery] = useState<Delivery>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [coloring, setColoring] = useState<DriveItem>();
  const [moving, setMoving] = useState<Move>();
  const [purge, setPurge] = useState<Purge>();
  const [sharing, setSharing] = useState<DriveItem>();
  const [status, setStatus] = useState<Status>();
  const act = async (what: string, work: () => Promise<unknown>) => {
    setError("");
    setBusy(true);
    try {
      await work();
      return true;
    } catch (e) {
      setError(failed(e, what));
      return false;
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const undoPlan =
    (plan: Parameters<typeof client.driveApplyPlan>[0]): Undo =>
    async () => {
      const result = await client.driveApplyPlan(plan);
      if (result.skipped) setError(result.skipped + " changed items were left alone.");
    };
  const copy = (d: DriveItem, to: DrivePlace) =>
    act("Copying", async () => {
      if (d.kind === "folder") {
        const { plan, digest, count } = await client.drivePlanCopy(d.id, to);
        const done = await client.driveApplyPlan({ plan, digest, count });
        setStatus({
          text: "Copied " + done.applied + " items" + (done.skipped ? " · " + done.skipped + " skipped" : ""),
          undo: undoPlan(done.undo),
        });
      } else {
        const made = await client.driveCopy(d.id, to, d.versionId);
        setStatus({ text: "Copied " + d.name, undo: () => client.driveTrash(made.id) });
      }
    });
  const change = (op: BulkInput["op"], items: DriveItem[], target?: { id: string | null; name: string }) =>
    act(op === "move" ? "Moving" : op === "trash" ? "Moving to trash" : "Restoring", async () => {
      // The Drive journal handles file batches, with one guarded inverse plan.
      // Folders are distinct operations because each affects a whole subtree.
      const undo: Undo[] = [];
      let applied = 0,
        skipped = 0;
      const files = items.filter((d) => d.kind !== "folder");
      const folders = items.filter((d) => d.kind === "folder");
      const destination = target?.id ?? null;
      for (let i = 0; i < files.length; i += 100) {
        const chunk = files.slice(i, i + 100);
        try {
          const result = await client.drivePlanBulk({ op, files: chunk.map((d) => d.id), ...(op === "move" ? { folder: destination } : {}) });
          skipped += result.refused + result.unchanged;
          if (result.count) {
            const { plan, digest, count } = result;
            const done = await client.driveApplyPlan({ plan, digest, count });
            skipped += done.skipped;
            applied += done.applied;
            if (done.applied) undo.push(undoPlan(done.undo));
          }
        } catch (e) {
          if (items.length <= 100) throw e;
          skipped += chunk.length;
        }
      }
      for (const d of folders) {
        try {
          if (op === "move") {
            if (d.id === destination || destination === d.folder) {
              skipped++;
              continue;
            }
            await client.driveMove(d.id, destination);
            undo.unshift(() => client.driveMove(d.id, d.folder ?? null));
          } else if (op === "trash") {
            await client.driveTrash(d.id);
            undo.unshift(() => client.driveRestore(d.id));
          } else {
            await client.driveRestore(d.id);
            undo.unshift(() => client.driveTrash(d.id));
          }
          applied++;
        } catch (e) {
          if (items.length === 1) throw e;
          skipped++;
        }
      }
      if (target?.id && applied) setRecent((r) => withRecent(r, target.id!));
      const label = applied === 1 ? "" : " " + applied + " items";
      if (!applied) {
        setError("Nothing changed. Check access and the destination, then try again.");
        return;
      }
      const text =
        op === "trash" ? "Moved" + label + " to trash" : op === "restore" ? "Restored" + label : "Moved" + label + " to " + target?.name;
      setStatus({
        text: text + (skipped ? " · " + skipped + " skipped" : ""),
        undo: async () => {
          let missed = 0;
          for (const revert of undo) {
            try {
              await revert();
            } catch {
              missed++;
            }
          }
          if (missed) setError("Some changes could not be undone. Refresh to check the current files.");
        },
      });
    });
  const preference = (op: "star" | "unstar" | "forget", items: DriveItem[]) =>
    act("Updating your files", async () => {
      let missed = 0;
      if(items.length>1 && op!=="forget"){
        for(let i=0;i<items.length;i+=100){
          const result=await client.files({op:"setStars",starred:op==="star",ids:items.slice(i,i+100).map(d=>d.id)});
          missed+=result.skipped;
        }
      }else for (let start = 0; start < items.length; start += 4) {
          const results = await Promise.allSettled(items.slice(start, start + 4).map((d) => client.drivePreference(d.id, op)));
          missed += results.filter((r) => r.status === "rejected").length;
        }
      if (missed) setError("Couldn’t update " + missed + (missed === 1 ? " item." : " items."));
    });
  const run = (action: Exclude<Action, "location" | "rename">, items: DriveItem[], here: DrivePlace, to?: DriveItem) => {
    const d = items[0];
    if (!d || busy) return;
    switch (action) {
      case "plan":
        planActions(items);
        break;
      case "ask":
        ask({ items });
        break;
      case "cut":
      case "clipboard":
        setClip({ items, cut: action === "cut" });
        setStatus({ text: (action === "cut" ? "Cut " : "Copied ") + items.length + " · Choose a destination to paste" });
        break;
      case "shortcut":
        setMoving({ items, copy: false, shortcut: true, here });
        break;
      case "move":
      case "copy":
        if (to && action === "move" && (to.space === "private" || to.sharedSpace || items.some((item) => item.space !== to.space)))
          setDelivery({ kind: "move", items, to: { space: to.space ?? here.space, folder: to.id }, name: to.name });
        else if (to && action === "move") void change("move", items, to);
        else setMoving({ items, copy: action === "copy", here });
        break;
      case "trash":
      case "restore":
        void change(action, items);
        break;
      case "purge":
        if (items.some((item) => !item.trashedAt)) return;
        if (items.length === 1 && d.kind !== "folder")
          void client.drivePurgeCheck(d.id).then(
            ({ lastCopy }) => setPurge({ items, lastCopy }),
            () => setPurge({ items }),
          );
        else setPurge({ items });
        break;
      case "share":
        if (items.length > 1) setDelivery({ kind: "share", items });
        else setSharing(d);
        break;
      case "color":
        if (d.kind === "folder") setColoring(d);
        break;
      case "star":
      case "unstar":
      case "forget":
        void preference(action, items);
        break;
      case "link": {
        const url = new URL(fileLink(d), window.location.origin);
        if (viewer) url.searchParams.set("workspace", viewer.workspace.id);
        const link = url.href;
        if (!navigator.clipboard) {
          setError("Clipboard unavailable. Use Share to create a link.");
          return;
        }
        void navigator.clipboard.writeText(link).then(
          () => setStatus({ text: "Link copied. Access is unchanged." }),
          () => setError("Clipboard access was denied."),
        );
        break;
      }
      case "download": {
        const download = (url: string, name: string) => {
          const a = document.createElement("a");
          a.href = url;
          a.download = name;
          a.click();
        };
        if (items.length === 1 && d.kind !== "folder") {
          download(client.driveContentUrl(d.id, { version: d.versionId, download: true }), d.name);
          break;
        }
        if (items.length > 250) {
          setError("Choose up to 250 items at a time. Folders can contain up to 4,000 entries in total.");
          break;
        }
        const ids = items.map((i) => i.id);
        setBusy(true);
        setError("");
        void client
          .files({ op: "archivePlan", ids, mib: 2048 })
          .then(
            (plan) => {
              if (plan.parts.length === 1 && !plan.skipped && !plan.entries.some((e) => e.individual) && items.length > 1) {
                download(partUrl(plan, 1), "Files.zip");
                setStatus({ text: plan.files + " files · " + plan.folders + " folders. Check the ZIP manifest for any changes." });
              } else showDownload({ ids, plan });
            },
            (err) =>
              setError(
                err instanceof ClientError && err.code === "too_large"
                  ? "Select fewer folders. A prepared download holds up to 4,000 entries."
                  : "Couldn’t prepare the download. Check your access and try again.",
              ),
          )
          .finally(() => setBusy(false));
        break;
      }
    }
  };
  return {
    restoreFiles,
    showDownload,
    downloadRequest,
    showRestore,
    planned, planActions,
    inquiry,
    ask,
    clip,
    setClip,
    delivery,
    setDelivery,
    editing,
    edit,
    session,
    act,
    run,
    recent,
    error,
    setError,
    busy,
    sharing,
    setSharing,
    status,
    setStatus,
    purge,
    setPurge,
    moving,
    setMoving,
    copy,
    change,
    refresh,
    coloring,
    setColoring,
  };
}
export type Commands = ReturnType<typeof useCommands>;

export function CommandDialogs({ commands: c }: { commands: Commands }) {
  const org = useOrganizer();
  const { status, setStatus, moving, setMoving, purge, setPurge, coloring, setColoring } = c;
  const client = useClient();
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!status || held) return;
    const timer = setTimeout(() => setStatus(undefined), 10000);
    return () => clearTimeout(timer);
  }, [status, held, setStatus]);
  const first = moving?.items[0];
  return (
    <>
      {c.downloadRequest && <ArchiveDownload request={c.downloadRequest} close={() => c.showDownload(undefined)} />}
      {c.delivery && <ReviewDelivery commands={c} request={c.delivery} />}
      {c.planned && <PlanActions items={c.planned} c={c} />}
      {c.inquiry && <Inquiry initial={c.inquiry} close={() => c.ask(undefined)} />}
      {c.restoreFiles && <RestoreHistory files={c.restoreFiles} close={() => c.showRestore(undefined)} refresh={c.refresh} />}
      {coloring && (
        <ColorDialog
          item={coloring}
          close={() => setColoring(undefined)}
          choose={(color) => {
            setColoring(undefined);
            void c.act("Setting folder color", () => client.drivePreference(coloring.id, { color }));
          }}
        />
      )}
      {moving && first && (
        <MoveSheet
          item={moving.items.length > 1 ? { ...first, kind: "other", name: moving.items.length + " items", id: "bulk:" + first.id } : first}
          verb={moving.shortcut ? "Add shortcut" : moving.copy ? "Copy" : "Move"}
          {...moveFrom(first, moving.here)}
          exclude={moving.items.filter((i) => i.kind === "folder").map((i) => i.id)}
          onClose={() => setMoving(undefined)}
          onFolder={c.refresh}
          onTeam={!moving.copy&&!moving.shortcut&&moving.items.length===1&&org.canTransfer(first)?()=>{setMoving(undefined);org.transfer(first)}:undefined}
          onMove={async (folder, name, space) => {
            if (
              moving.shortcut ||
              moving.items.length > 1 ||
              (moving.copy && first.space !== space) ||
              (space === "private" && folder !== first.folder)
            ) {
              c.setDelivery({
                kind: moving.shortcut ? "shortcut" : moving.copy ? "copy" : "move",
                items: moving.items,
                to: { folder, space },
                name,
              });
              return true;
            }
            return moving.copy ? c.copy(first, { space, folder }) : c.change("move", moving.items, { id: folder, name });
          }}
        />
      )}
      <Modal
        open={!!purge}
        onClose={() => setPurge(undefined)}
        title="Delete forever"
        footer={
          <>
            <Button onClick={() => setPurge(undefined)}>Cancel</Button>
            <PurgeButton commands={c} />
          </>
        }
      >
        {purge && (
          <div className="space-y-3 text-[13px]">
            <p>
              Delete{" "}
              <strong className="break-words">{purge.items.length === 1 ? purge.items[0]?.name : purge.items.length + " selected items"}</strong>{" "}
              permanently?
            </p>
            <p>
              All saved versions{purge.items.some((d) => d.kind === "folder") ? " and the contents moved to trash with these folders" : ""} will
              be deleted. This cannot be undone.
            </p>
            {purge.lastCopy && <p>There are no other visible copies in Files.</p>}
          </div>
        )}
      </Modal>
      {status && (
        <div
          role="status"
          className="drive-status t-pop rounded-xl"
          onPointerEnter={() => setHeld(true)}
          onPointerLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          <span className="min-w-0 truncate">{status.text}</span>
          {status.undo && (
            <button
              type="button"
              className="press hit shrink-0 font-medium"
              disabled={c.busy}
              onClick={() => {
                setHeld(false);
                setStatus(undefined);
                void c.act("Undoing", status.undo!);
              }}
            >
              Undo
            </button>
          )}
          <button
            className="press hit shrink-0"
            aria-label="Dismiss message"
            onClick={() => {
              setHeld(false);
              setStatus(undefined);
            }}
          >
            ×
          </button>
        </div>
      )}
    </>
  );
}

function PurgeButton({ commands: c }: { commands: Commands }) {
  const client = useClient();
  return (
    <Button
      variant="danger"
      onClick={() => {
        const items = c.purge?.items;
        c.setPurge(undefined);
        if (items?.length)
          void c.act("Deleting", async () => {
            const result = { items: 0, pending: false };
            // Preserve the exact ids and timestamps confirmed in the dialog.
            // Stop on conflict. Never retry permanent deletion against a refreshed list.
            for (let i = 0; i < items.length; i += 100) {
              try {
                const batch = await client.driveDeleteTrash(items.slice(i, i + 100).map((d) => ({ id: d.id, trashedAt: d.trashedAt! })));
                result.items += batch.items;
                result.pending ||= batch.pending;
              } catch (e) {
                if (!i) throw e;
                c.setError("Stopped after " + i + " selected items. Check Trash before continuing.");
                break;
              }
            }
            c.setStatus({
              text:
                (result.items === 1 ? "Item deleted" : result.items + " items deleted") +
                (result.pending ? " · Storage will update as cleanup finishes" : ""),
            });
          });
      }}
    >
      Delete forever
    </Button>
  );
}
