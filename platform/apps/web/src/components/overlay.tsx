import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";

export interface OverlayProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  label?: string;
  aside?: ReactNode;
  footer?: ReactNode;
}

/** Keep dialogs in the browser's top layer, including focus return and Escape.
 * Do not transform their contents. Drive's anchored menus use viewport coordinates.
 */
export function Overlay({ open, onClose, title, label, aside, children, footer, sheet = false }: OverlayProps & { sheet?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return <dialog ref={ref} className={sheet ? "orbit-overlay orbit-sheet" : "orbit-overlay orbit-modal"}
    aria-label={label} aria-labelledby={label ? undefined : id}
    onCancel={e => { e.preventDefault(); onClose(); }}
    onClick={e => { if (e.target === ref.current) onClose(); }}>
    {open && <div className="orbit-overlay-content">
      <header><div id={id}>{title}</div>{aside}
        <button type="button" className="orbit-button" data-variant="ghost" data-icon data-size="sm"
          aria-label="Close" title="Close" onClick={onClose}><X/></button>
      </header>
      <div className="orbit-overlay-body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </div>}
  </dialog>;
}
