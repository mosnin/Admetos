import { createContext, useContext, useMemo, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useShell } from "../lib/shell-context";
import { useClient } from "../lib/data";
import { OfflineFiles, type OfflineState } from "../lib/offline-files";

const Context = createContext<OfflineFiles | null>(null);
const none: OfflineState = { entries: [], online: true, locked: false, notice: "", pending: undefined, bytes: 0 };
const empty = () => none;
const ignore = () => () => {};
export function useOfflineFiles() {
  const manager = useContext(Context);
  const status = useSyncExternalStore(manager?.subscribe ?? ignore, manager?.snapshot ?? empty, empty);
  return { manager, status };
}
export function OfflineProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  const { viewer } = useShell();
  const person = viewer?.person.id,
    workspace = viewer?.workspace.id;
  const manager = useMemo(() => (person && workspace ? new OfflineFiles(client, { person, workspace }) : null), [client, person, workspace]);
  useEffect(() => {
    if (!manager) return;
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel("admetos-files-signout");
      channel.onmessage = (e) => {
        if (e.data === "clear") manager.clear();
      };
    } catch {
      /* Cross-tab notification is optional in isolated browser contexts. */
    }
    const end = () => {
      manager.clear();
      channel?.postMessage("clear");
    };
    const warn = (e: BeforeUnloadEvent) => {
      if (manager.snapshot().entries.some((s) => s.hasDraft)) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const verify = () => {
      void manager.verify();
    };
    const visible = () => {
      manager.expire();
      if (!document.hidden && navigator.onLine && manager.snapshot().entries.length) verify();
    };
    if (!navigator.onLine) manager.offline();
    const timer = setInterval(manager.expire, 10000);
    const refresh = setInterval(visible, 5 * 60 * 1000);
    window.addEventListener("admetos:signout", end);
    window.addEventListener("pagehide", manager.clear);
    window.addEventListener("beforeunload", warn);
    window.addEventListener("online", verify);
    window.addEventListener("offline", manager.offline);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
      clearInterval(refresh);
      window.removeEventListener("admetos:signout", end);
      window.removeEventListener("pagehide", manager.clear);
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("online", verify);
      window.removeEventListener("offline", manager.offline);
      document.removeEventListener("visibilitychange", visible);
      channel?.close();
      manager.clear();
    };
  }, [manager]);
  return <Context.Provider value={manager}>{children}</Context.Provider>;
}
