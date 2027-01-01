import { RowAction } from "./actions";
// The page primitives every view is built from: the 52px view header, a page's opening, a nested panel,
// a card, a section title and a quiet empty note. Ported from Podium's apps/web/src/components/page.tsx (our own code), with
// the view header's line adapted from yoji (Apache-2.0; see THIRD_PARTY_NOTICES.md). The header is drawn
// into the shell's slot above the card's scroll, so it stays put while the page scrolls under it.
import type { CSSProperties, ReactNode } from "react";
import { createPortal } from "react-dom";
import { useShell } from "../lib/shell-context";
import { InboxBell } from "./collab";
import { PanelLeft } from "@orbit/core/icons";
import { cx } from "./ui";

export { cx };


export const viewHeaderCls = "flex h-13 shrink-0 items-center gap-2.5 border-b border-border pl-6 pr-3.5 max-[980px]:pl-4 max-[980px]:pr-2.5 max-md:pl-2";
export const viewTitleCls = "min-w-0 truncate text-sm font-medium tracking-[-0.02em]";

/** The view header: a title, a quiet subtitle, the actions on the right, a hairline under it. On a phone it carries the menu. */
export function PageHeader({ title, subtitle, lead, children, className }: { title: ReactNode; subtitle?: ReactNode; lead?: ReactNode; children?: ReactNode; className?: string }) {
  const { headerSlot, openNav } = useShell();
  const header = (
    <header className={cx(viewHeaderCls, className)}>
      <RowAction type="button" onClick={openNav} className="press hit grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted md:hidden" aria-label="Open navigation">
        <PanelLeft size={18} />
      </RowAction>
      {lead}
      <h1 className={cx(viewTitleCls, "shrink-0 max-sm:shrink")}>{title}</h1>
      {subtitle ? <p className="min-w-0 truncate text-[13px] text-muted-foreground max-sm:hidden">{subtitle}</p> : null}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {children}
        {title === "Files" ? <div className="flex min-w-10 shrink-0 justify-end"><InboxBell /></div> : <InboxBell />}
      </div>
    </header>
  );
  return headerSlot ? createPortal(header, headerSlot) : header;
}

/** A page's opening: a large title and one sentence. */
export function PageIntro({ title, children, className }: { title: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cx("t-stagger mb-8", className)}>
      <h2 className="text-[26px] font-medium leading-[1.15] tracking-[-0.022em]">{title}</h2>
      {children ? <p className="mt-2.5 max-w-[60ch] text-[15px] leading-relaxed text-muted-foreground">{children}</p> : null}
    </div>
  );
}

/** A soft frame with a quiet label, holding a card: a document's sections and other self-contained blocks. */
export function Panel({ label, action, children, className, bodyClassName, style }: { label?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; style?: CSSProperties }) {
  return (
    <section className={cx("rounded-[20px] border border-border bg-subtle p-1.5", className)}>
      {label || action ? (
        <div className="flex min-h-9 items-center justify-between gap-3 px-3.5 pt-1 pb-1.5">
          <h2 className="min-w-0 text-[14px] font-normal text-muted-foreground">{label}</h2>
          {action}
        </div>
      ) : null}
      <div className={cx("rounded-[14px] bg-card shadow-[0_0_0_0.5px_rgb(0_0_0/0.06),0_1px_2px_rgb(0_0_0/0.04)] dark:shadow-[inset_0_0_0_1px_var(--border)]", bodyClassName ?? "px-5 py-4")} style={style}>
        {children}
      </div>
    </section>
  );
}

/** A card: the surface, a hairline, the surface corner. */
export function Card({ className, children, inset }: { className?: string; children: ReactNode; inset?: boolean }) {
  return <div className={cx(inset ? "rounded-[14px] bg-subtle shadow-[inset_0_0_0_1px_var(--border)]" : "rounded-[20px] border border-border bg-card", className)}>{children}</div>;
}

/** The quiet 13px label a section of a page opens with. One style, so pages read as one product. */
export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-2.5 flex min-h-5 items-center justify-between gap-3">
      <h2 className="text-[13px] font-normal text-muted-foreground">{children}</h2>
      {action}
    </div>
  );
}

/** A quiet empty row: one line of what will appear here. */
export function EmptyNote({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("rounded-[14px] bg-subtle px-4 py-5 text-[13px] text-muted-foreground", className)}>{children}</p>;
}
