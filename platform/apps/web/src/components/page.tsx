import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useShell } from "../lib/shell-context";
import { cx } from "./ui";

export function PageHeader({ title, subtitle, lead, children, className }: { title: ReactNode; subtitle?: ReactNode; lead?: ReactNode; children?: ReactNode; className?: string }) {
  const {headerSlot} = useShell();
  const header = <header className={cx("ws-header",className)}>
    {lead}
    <h1 className="ws-title">{title}</h1>
    {subtitle && <p className="ws-sub">{subtitle}</p>}
    {children && <div className="ws-actions">{children}</div>}
  </header>;
  return headerSlot ? createPortal(header,headerSlot) : header;
}

export function EmptyNote({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("empty-line",className)}>{children}</p>;
}
