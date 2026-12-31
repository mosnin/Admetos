import { RowAction } from "../../components/actions";
import { deferredView } from "./deferred";
import type { Commands } from "./actions/use-commands";
import { useOrganizer } from "./organizer";
import { useClient } from "../../lib/data";
import { useState, useEffect } from "react";
import { ArchiveDownload } from "./download-parts";
import { ReviewDelivery } from "./transfer-actions";
import { ColorDialog } from "./display";
import { moveFrom } from "./actions/locations";
import { Modal, Button } from "../../components/ui";

export { useCommands, type Commands } from "./actions/use-commands";

const Inquiry = deferredView(
  "Ask Files",
  () => import("./sources").then((m) => m.Inquiry),
  (props) => props.close(),
);
const PlanActions = deferredView(
  "file actions",
  () => import("./assist").then((m) => m.PlanActions),
  (props) => props.c.planActions(undefined),
);
const RestoreHistory = deferredView(
  "version history",
  () => import("./restore-history").then((m) => m.RestoreHistory),
  (props) => props.close(),
);
const MoveSheet = deferredView(
  "destinations",
  () => import("./actions/move-sheet").then((m) => m.MoveSheet),
  (props) => props.onClose(),
);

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
          item={
            moving.items.length > 1 ? { ...first, kind: "other", name: moving.items.length + " items", id: "bulk:" + first.id } : first
          }
          verb={moving.shortcut ? "Add shortcut" : moving.copy ? "Copy" : "Move"}
          {...moveFrom(first, moving.here)}
          exclude={moving.items.filter((i) => i.kind === "folder").map((i) => i.id)}
          onClose={() => setMoving(undefined)}
          onFolder={c.refresh}
          onTeam={
            !moving.copy && !moving.shortcut && moving.items.length === 1 && org.canTransfer(first)
              ? () => {
                  setMoving(undefined);
                  org.transfer(first);
                }
              : undefined
          }
          onMove={async (folder, name, space) => {
            c.setDelivery({
              kind: moving.shortcut ? "shortcut" : moving.copy ? "copy" : "move",
              items: moving.items,
              to: { folder, space },
              name,
            });
            return true;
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
              <strong className="break-words">
                {purge.items.length === 1 ? purge.items[0]?.name : purge.items.length + " selected items"}
              </strong>{" "}
              permanently?
            </p>
            <p>
              All saved versions
              {purge.items.some((d) => d.kind === "folder") ? " and the contents moved to trash with these folders" : ""} will be deleted.
              This cannot be undone.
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
            <RowAction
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
            </RowAction>
          )}
          <RowAction
            className="press hit shrink-0"
            aria-label="Dismiss message"
            onClick={() => {
              setHeld(false);
              setStatus(undefined);
            }}
          >
            ×
          </RowAction>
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
