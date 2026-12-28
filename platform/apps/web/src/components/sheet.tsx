// The right-side sheet (a record's detail: a file, a run, a member). Ported from Podium's
// apps/web/src/components/sheet.tsx (our own code). A native modal <dialog>, so focus is trapped and Escape
// closes it. Slides in from the right on lib/surfaces.ts's timing (ease-out, faster out than in), and
// collapses under reduced motion like everything else. `aside` sits beside the close button (who else is here);
// `footer` is the sheet's row of actions, pinned under the scroll.
import { type ReactNode, useEffect, useRef } from "react";
import { Dismiss as X } from "./icons";
import { useVeiled } from "./preloader/veil";
import { Button } from "./ui";

export function Sheet({ open, onClose, title, children, label, aside, footer, closeIcon }: { closeIcon?: ReactNode; open: boolean; onClose: () => void; title: ReactNode; label?: string; children: ReactNode; aside?: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const veiled = useVeiled();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !veiled && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open, veiled]);
  return (
    <dialog
      ref={ref}
      onClose={(e) => e.target === e.currentTarget && onClose()}
      aria-label={label ?? (typeof title === "string" ? title : undefined)}
      onClick={(e) => e.target === ref.current && onClose()}
      className={[
        "fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-dvh w-full max-w-full overflow-hidden bg-card p-0 text-foreground shadow-modal sm:inset-y-1.5 sm:right-1.5 sm:h-[calc(100dvh-12px)] sm:max-h-[calc(100dvh-12px)] sm:w-[400px] sm:rounded-[20px] sm:border sm:border-border",
        // Open, the sheet carries no translate at all (not even 0px): any translate makes it the containing block for the
        // fixed menus inside it, which would then be placed against the sheet instead of the viewport.
        // Travel, timing and scrim are lib/surfaces.ts's (--sheet-*); the backdrop keeps fallbacks, as in styles.css.
        "translate-x-(--sheet-offset) opacity-0 open:translate-none open:opacity-100 starting:open:translate-x-(--sheet-offset) starting:open:opacity-0",
        "transition-[translate,opacity,overlay,display] transition-discrete duration-(--sheet-close) ease-[var(--ease-out)] open:duration-(--sheet-open)",
        "backdrop:bg-black/0 backdrop:transition-[background-color,overlay,display] backdrop:transition-discrete backdrop:duration-[var(--sheet-open,250ms)] open:backdrop:bg-[rgb(0_0_0/var(--sheet-scrim,20%))] starting:open:backdrop:bg-black/0",
      ].join(" ")}
    >
      {open && (
        <div className="flex h-full flex-col">
          <div className="flex h-13 shrink-0 items-center gap-2 border-b border-border px-5">
            <div className="min-w-0 flex-1 truncate text-[15px] font-medium">{title}</div>
            {aside}
            <Button variant="ghost" size="icon" className="-mr-2 size-8" onClick={onClose} aria-label="Close" title="Close">
              {closeIcon ?? <X className="size-4" />}
            </Button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
          {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-5 py-3 max-sm:[&>*]:flex-1">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}
