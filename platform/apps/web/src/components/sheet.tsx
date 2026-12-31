import type { ReactNode } from "react";
import { Dialog } from "../../.apollo/build/controls";
import { useVeiled } from "./preloader/veil";
import { Button } from "./ui";

export function Sheet({ open, onClose, title, children, label, aside, footer, closeIcon }: { closeIcon?: ReactNode; open: boolean; onClose: () => void; title: ReactNode; label?: string; children: ReactNode; aside?: ReactNode; footer?: ReactNode }) {
  const veiled = useVeiled();
  return <Dialog open={open && !veiled} onOpenChange={shown => { if(!shown) onClose(); }}
    className="admetos-dialog apollo-sheet" size="md" aria-label={label} closeButton={!closeIcon}
    title={<span className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate">{title}</span>{aside}
      {closeIcon && <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}>{closeIcon}</Button>}
    </span>} footer={footer}>
      {children}
  </Dialog>;
}
