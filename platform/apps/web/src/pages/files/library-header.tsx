import { RowAction } from "../../components/actions";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { Grid2x2, RefreshCw } from "../../../.apollo/build/controls";
import { InboxBell } from "../../components/collab";
import { IconButton, useCrumb } from "../../components/ui";
import { useShell } from "../../lib/shell-context";
import { NavigationToggle } from "./navigation";
import { FileSearch } from "./search-box";
import { SymbolIcon } from "./symbol";

export function LibraryHeader({ workspace, switchWorkspace, value, search, refresh, inspecting, children }: {
  workspace: string;
  switchWorkspace: () => void;
  value: string;
  search: (query: string) => void;
  refresh: () => void;
  inspecting: boolean;
  children: ReactNode;
}) {
  const { headerSlot, openNav } = useShell();
  useCrumb("Files");
  const bar = (
    <header className="files-chrome" data-inspect={inspecting}>
      <div className="files-identity">
        <IconButton icon={Grid2x2} className="files-apps" label="Open navigation" onClick={openNav} />
        <h1>Files</h1>
        <RowAction type="button" className="files-current-workspace" aria-label={"Switch workspace, " + workspace}
          aria-haspopup="dialog" onClick={switchWorkspace}>
          <span dir="auto">{workspace}</span><SymbolIcon name="down" size={13}/>
        </RowAction>
      </div>
      <div className="files-top">
        <NavigationToggle />
        <FileSearch value={value} onSearch={search} />
      </div>
      <div className="files-utilities">
        <IconButton icon={RefreshCw} label="Refresh" onClick={refresh} className="files-refresh" />
        {children}
        <InboxBell />
      </div>
    </header>
  );
  return headerSlot ? createPortal(bar, headerSlot) : bar;
}
