import { createRoot } from "react-dom/client";
import { ConnectCenter } from "../../platform/apps/web/src/apollo/ConnectCenter";

export function mount(container: HTMLElement) {
  const query = new URL(location.href).searchParams;
  createRoot(container).render(<ConnectCenter
    task={query.get("task")} client={query.get("client")} entry={query.get("view")} app={query.get("app")}/>);
}
