import { createContext, useContext, useState, type ReactNode } from "react";
import { useOfflineFiles } from "../../components/offline-provider";
import { offlineLimits } from "../../lib/offline-files";
import { useShell } from "../../lib/shell-context";
import { Button, Modal } from "../../components/ui";
import { ClientError } from "../../client/port";
import type { DriveItem } from "../../client/types";
import { designType, format, limits, displayBytes } from "./formats";
import { SymbolIcon } from "./symbol";
import { prepareOffline } from "./offline-edit";
import { OfflineBatch } from "./offline-batch";
import OfflineWindow from "./offline-window";
import "./offline.css";

type Panel = {
  batch: (items: DriveItem[]) => void;
  view: (id: string) => void;
  open: (item?: DriveItem) => void;
  has: (id: string) => boolean;
  total: number;
  online: boolean;
  queued: number;
};
const Context = createContext<Panel | null>(null);
export const useOfflinePanel = () => useContext(Context);
export function OfflineButton({ close }: { close: () => void }) {
  const panel = useOfflinePanel();
  if (!panel) return null;
  return (
    <div className="files-nav-line">
      <button
        type="button"
        aria-label="Offline files"
        title="Offline files"
        onClick={() => {
          close();
          panel.open();
        }}
      >
        <SymbolIcon name="offline" size={17} />
        <span>Offline{panel.total ? " (" + panel.total + ")" : ""}</span>
      </button>
    </div>
  );
}
export function OfflineBanner() {
  const panel = useOfflinePanel();
  if (!panel || (panel.online && !panel.queued)) return null;
  return (
    <div className="files-offline-banner" role="status">
      <SymbolIcon name="offline" />
      <span>
        {panel.online
          ? "Offline changes ready for review"
          : panel.total
            ? "You’re offline · " + panel.total + " saved in this tab"
            : "You’re offline · reconnect to see the latest files"}
      </span>
      {!!panel.total && (
        <button type="button" className="files-link" onClick={() => panel.open()}>
          {panel.online ? "Review" : "Open offline files"}
        </button>
      )}
    </div>
  );
}
export function OfflineHost({ children, refresh }: { children: ReactNode; refresh: () => void }) {
  const { manager, status } = useOfflineFiles();
  const [panel, open] = useState<{ pin?: DriveItem } | null>(null);
  const [batch, review] = useState<DriveItem[]>();
  const [current, read] = useState<string>();
  const [remove, ask] = useState<string>();
  const [error, fail] = useState("");
  const { viewer } = useShell();
  if (!manager) return <>{children}</>;
  const pin = panel?.pin;
  const selected = status.entries.find((s) => s.item.id === current);
  const target = status.entries.find((s) => s.item.id === remove);
  const already = pin && status.entries.find((s) => s.item.id === pin.id);
  const busy = !!status.pending;
  const show = (item?: DriveItem) => {
    review(undefined);
    fail("");
    read(undefined);
    ask(undefined);
    open(item ? { pin: item } : {});
  };
  const close = () => {
    if (!busy) {
      open(null);
      read(undefined);
      ask(undefined);
      fail("");
    }
  };
  const keep = async (item: DriveItem) => {
    fail("");
    try {
      await manager.keep(item, (writable) => prepareOffline(manager, item, writable));
      open({});
    } catch (e) {
      fail(
        e instanceof ClientError
          ? "Couldn’t confirm access or read these bytes. Reconnect and check the file."
          : e instanceof Error
            ? e.message
            : "Couldn’t prepare the offline copy.",
      );
    }
  };
  const tooBig = !!pin && (pin.sizeBytes === null || pin.sizeBytes > offlineLimits.single);
  const reader = pin ? format(pin).reader : undefined;
  const onlineOnly = pin && reader && (pin.mediaType === designType || reader === "download" || (pin.sizeBytes ?? 0) > (limits[reader] ?? Infinity));
  const panelValue = {
    batch: (items: DriveItem[]) => {
      if (!busy && items.length) review([...items]);
    },
    view: (id: string) => {
      show();
      read(id);
    },
    open: show,
    has: (id: string) => status.entries.some((s) => s.item.id === id),
    total: status.entries.length,
    queued: status.entries.filter((s) => s.hasDraft).length,
    online: status.online,
  };
  return (
    <Context.Provider value={panelValue}>
      {children}
      {batch && (
        <div className="files-panel files-offline-host">
          <OfflineBatch
            key={manager.actor.person + ":" + manager.actor.workspace}
            manager={manager}
            status={status}
            workspace={viewer?.workspace.name ?? "Files"}
            selection={batch}
            close={() => review(undefined)}
            view={() => show()}
          />
        </div>
      )}
      {panel && (
        <div className="files-panel files-offline-host">
          {selected ? (
            <OfflineWindow
              key={selected.item.id}
              manager={manager}
              state={status}
              row={selected}
              close={() => read(undefined)}
              refresh={refresh}
            />
          ) : (
            <Modal
              open
              wide={!pin}
              title={pin ? "Make available offline" : "Offline files"}
              onClose={close}
              footer={
                <>
                  {pin && (
                    <Button disabled={busy} onClick={close}>
                      Cancel
                    </Button>
                  )}
                  {pin ? (
                    <Button
                      variant="primary"
                      loading={busy}
                      disabled={tooBig || status.locked || !status.online || already?.hasDraft}
                      onClick={() => void keep(pin)}
                    >
                      Save in this tab
                    </Button>
                  ) : (
                    <Button disabled={busy} onClick={close}>
                      Done
                    </Button>
                  )}
                </>
              }
            >
              <div className="files-offline-info">
                {pin && (
                  <h3>
                    {pin.name} · {displayBytes(pin.sizeBytes ?? 0)}
                  </h3>
                )}
                <p>
                  Keep encrypted copies in this tab for up to 8 hours. They disappear on reload, sign-out or account change. Files checks
                  permissions again when you reconnect.
                </p>
                <div className="files-offline-meter">
                  <progress value={status.bytes} max={offlineLimits.total} aria-label="Offline memory used" />
                  <span>
                    {displayBytes(status.bytes)} of {displayBytes(offlineLimits.total)} · {viewer?.workspace.name}
                  </span>
                </div>
                {pin && (
                  <p>
                    {onlineOnly ? "Only the original download will be available offline. " : ""}Offline copies do not use additional cloud
                    storage. Review and save any changes before leaving the tab.
                  </p>
                )}
                {tooBig && <p role="alert">Choose a file up to {displayBytes(offlineLimits.single)} for offline use.</p>}
                {already?.hasDraft && <p role="alert">Review the existing draft in Offline files first.</p>}
                {error && <p role="alert">{error}</p>}
                {status.notice && !pin && <p role="status">{status.notice}</p>}
                {status.locked && (
                  <Button size="sm" onClick={() => void manager.verify()}>
                    Check access again
                  </Button>
                )}
                {!pin && !status.entries.length && (
                  <div className="files-offline-empty">
                    <SymbolIcon name="offline" size={28} />
                    <h3>No offline copies</h3>
                    <p>
                      Choose “Make available offline” on a file, folder or selection. Each file can be up to{" "}
                      {displayBytes(offlineLimits.single)}.
                    </p>
                  </div>
                )}
                {!pin &&
                  !status.locked &&
                  status.entries.map((row) => (
                    <div key={row.item.id} className="files-offline-line">
                      <button disabled={busy} className="files-offline-name" onClick={() => read(row.item.id)}>
                        <strong>{row.item.name}</strong>
                        <small>
                          {row.hasDraft ? "Changes queued" : row.newer ? "New version online" : "Available offline"} · v{row.version} ·{" "}
                          {displayBytes(row.size)} · Until{" "}
                          {new Date(row.expiresAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                        </small>
                      </button>
                      {row.newer && !row.hasDraft && status.online && (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            try {
                              const detail = await manager.latest(row.item.id);
                              show(detail);
                            } catch {
                              fail("Check your connection and permissions.");
                            }
                          }}
                        >
                          Update
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-label={"Remove offline copy of " + row.item.name}
                        onClick={() => ask(row.item.id)}
                      >
                        Remove
                      </Button>
                    </div>
                  ))}
              </div>
            </Modal>
          )}
          {target && (
            <Modal
              open
              title="Remove offline copy?"
              onClose={() => ask(undefined)}
              footer={
                <>
                  <Button onClick={() => ask(undefined)}>Cancel</Button>
                  <Button
                    variant="primary"
                    onClick={() => {
                      manager.remove(target.item.id);
                      ask(undefined);
                    }}
                  >
                    Remove copy
                  </Button>
                </>
              }
            >
              <p>
                {target.item.name} will stay in Files. {target.hasDraft ? "Your queued edits will be discarded." : ""}
              </p>
            </Modal>
          )}
        </div>
      )}
    </Context.Provider>
  );
}
