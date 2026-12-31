import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { PanelLeft } from "lucide-react";
import { useShell } from "../lib/shell-context";
import { InboxBell } from "./collab";

export function PageHeader({ title, subtitle, lead, children }: {
  title: ReactNode; subtitle?: ReactNode; lead?: ReactNode; children?: ReactNode;
}) {
  const { headerSlot, openNav } = useShell();
  const header = <header className="workspace-bar">
    <button type="button" className="orbit-button workspace-menu" data-variant="ghost" data-icon
      onClick={openNav} aria-label="Open navigation"><PanelLeft/></button>
    {lead}
    <div className="workspace-crumb">{title}</div>
    {subtitle && <div className="workspace-subtitle">{subtitle}</div>}
    <div className="workspace-actions">
      {children}
      <InboxBell/>
    </div>
  </header>;
  return headerSlot ? createPortal(header, headerSlot) : header;
}

export function EmptyNote({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <p className={"orbit-note " + className}>{children}</p>;
}
