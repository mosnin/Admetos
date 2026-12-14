// The app's primitives. Screens compose these and never restyle by hand: one button, one view header,
// one grouped list, one row, one pill, one sheet, one empty, loading and error state.
// The group and row are Podium's grouped list (apps/web/src/components/group-list.tsx there: sticky 36px
// headers that fold, 40px rows, outlined pills), whose anatomy is adapted from yoji (Apache-2.0).
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import type { ClientError } from "../client/port";
import { initials } from "../lib/format";
import { useShell } from "../lib/shell-context";
import { ChevronDown, Dismiss, type Icon } from "./icons";
import { PageHeader } from "./page";

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md" | "lg"; icon?: Icon };

export function Button({ variant = "secondary", size = "md", icon: I, className = "", children, ...rest }: ButtonProps) {
  const sizes = { sm: "h-7 px-2.5 text-[0.78125rem] gap-1.5", md: "h-8 px-3 text-[0.8125rem] gap-1.5", lg: "h-11 px-4 text-sm gap-2" }[size];
  const looks = {
    primary: "bg-primary text-primary-foreground hover:bg-primary/88",
    secondary: "bg-card text-foreground shadow-hairline hover:bg-muted",
    ghost: "text-muted-foreground hover:bg-[var(--section)] hover:text-foreground",
    danger: "bg-card text-destructive shadow-hairline hover:bg-destructive/8",
  }[variant];
  return (
    <button type="button" className={`press hit inline-flex shrink-0 items-center justify-center rounded-full font-medium whitespace-nowrap disabled:opacity-45 ${sizes} ${looks} ${className}`} {...rest}>
      {I ? <I size={16} /> : null}
      {children}
    </button>
  );
}

export function IconButton({ icon: I, label, className = "", ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: Icon; label: string }) {
  return (
    <button type="button" aria-label={label} title={label} className={`press hit grid size-7 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-[var(--section)] hover:text-foreground ${className}`} {...rest}>
      <I size={16} />
    </button>
  );
}

/** The page names itself: the tab's title says where the person is. */
export function useCrumb(title: string | null) {
  const { setCrumb } = useShell();
  useEffect(() => {
    setCrumb(title);
    return () => setCrumb(null);
  }, [title, setCrumb]);
}

/** The 52px view header for a view with no page head of its own (Not found). */
export function ViewHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; onMenu?: () => void }) {
  useCrumb(typeof title === "string" ? title : null);
  return (
    <PageHeader title={title} subtitle={sub}>
      {actions}
    </PageHeader>
  );
}

/** A group in a grouped list: a sticky 36px header that folds its rows. */
export function Group({ title, count, actions, children, defaultOpen = true, id }: { title: ReactNode; count?: ReactNode; actions?: ReactNode; children: ReactNode; defaultOpen?: boolean; id?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const body = useId();
  return (
    <section className="grp" data-collapsed={open ? undefined : ""} id={id}>
      <div className="gh">
        <button type="button" className="gh-toggle min-w-0" aria-expanded={open} aria-controls={body} onClick={() => setOpen((o) => !o)}>
          <ChevronDown size={12} className="text-faint" />
          <span className="truncate">{title}</span>
          {count !== undefined ? <span className="gc tabular">{count}</span> : null}
        </button>
        {actions ? <div className="gh-actions">{actions}</div> : null}
      </div>
      <div className="gb" id={body}>
        <div inert={!open}>{children}</div>
      </div>
    </section>
  );
}

/** A row: leading glyph, a title with at most one meta line, and a value or actions at the right end. */
export function Row({ lead, title, sub, end, href, onClick, tall, label }: { lead?: ReactNode; title: ReactNode; sub?: ReactNode; end?: ReactNode; href?: string; onClick?: () => void; tall?: boolean; label?: string }) {
  const inner = (
    <>
      <span className="flex items-center">{lead}</span>
      <span className="min-w-0">
        <span className="row-title block">{title}</span>
        {sub ? <span className="row-sub block">{sub}</span> : null}
      </span>
      <span className="meta">{end}</span>
    </>
  );
  const common = { className: "row", "data-tall": tall || sub ? "" : undefined, "aria-label": label };
  if (href && href.startsWith("/")) return <Link to={href} {...common}>{inner}</Link>;
  if (href) return <a href={href} {...common}>{inner}</a>;
  if (onClick)
    return (
      <div role="button" tabIndex={0} data-interactive="" onClick={onClick} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onClick())} {...common}>
        {inner}
      </div>
    );
  return <div {...common}>{inner}</div>;
}

export function Pill({ children, tone, icon: I }: { children: ReactNode; tone?: "danger" | "warning" | "success"; icon?: Icon }) {
  return (
    <span className="pill rounded-full tabular" data-tone={tone}>
      {I ? <I size={12} /> : null}
      {children}
    </span>
  );
}

/** A person: a circle with initials. Presence (online, last seen) is the one place the app draws a dot. */
export function Avatar({ name, size = 24, online }: { name: string; size?: number; online?: boolean }) {
  return (
    <span className="relative inline-grid shrink-0 place-items-center rounded-full bg-muted font-medium text-muted-foreground" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden>
      {initials(name)}
      {online !== undefined ? (
        <span role="img" aria-label={online ? "Online" : "Away"} className={`absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-card ${online ? "bg-success" : "bg-border-strong"}`} />
      ) : null}
    </span>
  );
}

export function EmptyLine({ children }: { children: ReactNode }) {
  return <p className="empty-line">{children}</p>;
}

export function EmptyState({ title, line, action }: { title: string; line?: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <h2 className="t-heading">{title}</h2>
      {line ? <p className="max-w-sm text-[0.8125rem] text-faint">{line}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

/** Loading keeps the real row geometry: 40px rows with a bar where the title goes. */
export function SkeletonRows({ rows = 5, label = "Loading" }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-label={label} className="tl">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row" data-tall="">
          <span className="skel-bar size-6 rounded-full" />
          <span className="grid gap-2">
            <span className="skel-bar rounded-full" style={{ width: `${46 + ((i * 17) % 34)}%` }} />
            <span className="skel-bar rounded-full" style={{ width: `${22 + ((i * 11) % 18)}%`, height: 8 }} />
          </span>
          <span className="skel-bar w-12 rounded-full" />
        </div>
      ))}
    </div>
  );
}

export const ERROR_COPY: Record<ClientError["code"], string> = {
  unauthenticated: "Your session ended. Sign in again to continue.",
  forbidden: "Your role in this workspace does not include this.",
  not_found: "This no longer exists, or it belongs to another workspace.",
  conflict: "Someone changed this while you were looking. Reload to see it.",
  invalid: "That was not accepted. Check the name and try again.",
  full: "Your workspace is out of storage. Free some space or raise the limit.",
  too_large: "That file is larger than Drive takes.",
  unpaid: "Your workspace needs credit to store more.",
  offline: "You are offline. This will load when you are back.",
  unavailable: "This could not load. Try again in a moment.",
  pending: "Not connected yet.",
};

/** Errors say what happened and what to do next, in one sentence, inside the card. */
export function ErrorState({ error, onRetry }: { error: ClientError; onRetry?: () => void }) {
  if (error.code === "pending")
    return <EmptyState title="Not connected yet" line="This part of Admetos is still being wired to the platform. Nothing is lost; it fills in when it lands." />;
  return (
    <div className="empty-state" role="alert">
      <h2 className="t-heading">{error.code === "offline" ? "Offline" : "Something went wrong"}</h2>
      <p className="max-w-sm text-[0.8125rem] text-faint">{ERROR_COPY[error.code]}</p>
      {onRetry && error.code !== "forbidden" && error.code !== "not_found" ? (
        <div className="mt-3">
          <Button onClick={onRetry}>Try again</Button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A sheet: a native modal dialog, so focus is trapped, Escape closes it and focus returns. Centred by default;
 * `side` is Podium's right-side sheet (a profile, an agent), which slides in from the right edge.
 */
export function Sheet({ open, onClose, title, children, footer, side, aside }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; side?: boolean; aside?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const box = side
    ? "t-side fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-dvh w-full max-w-full overflow-hidden bg-card p-0 text-foreground shadow-modal sm:inset-y-1.5 sm:right-1.5 sm:h-[calc(100dvh-12px)] sm:max-h-[calc(100dvh-12px)] sm:w-[400px] sm:rounded-2xl sm:border sm:border-border"
    : "t-sheet m-auto w-[min(520px,calc(100vw-16px))] max-h-[min(720px,calc(100dvh-16px))] overflow-hidden rounded-2xl bg-card p-0 text-foreground shadow-modal max-sm:mb-2";
  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === e.currentTarget && onClose()} className={box}>
      {open ? (
        <div className={side ? "flex h-full flex-col" : "flex max-h-[inherit] flex-col"}>
          <div className="flex h-13 shrink-0 items-center gap-2 border-b border-border pr-3 pl-5">
            <h2 className="t-heading min-w-0 truncate">{title}</h2>
            <div className="ml-auto flex shrink-0 items-center gap-2">
              {aside}
              <IconButton icon={Dismiss} label="Close" onClick={onClose} />
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
          {footer ? <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-5 py-3 max-sm:[&>*]:flex-1">{footer}</div> : null}
        </div>
      ) : null}
    </dialog>
  );
}

/** A segmented control for a view's one filter. One tab stop; arrows move within it. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; count?: number }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex h-7 items-center gap-0.5 rounded-lg bg-muted p-0.5">
      {options.map((o, i) => (
        <button
          key={o.value}
          role="tab"
          type="button"
          aria-selected={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!d) return;
            const next = options[(i + d + options.length) % options.length]!;
            onChange(next.value);
            (e.currentTarget.parentElement?.children[(i + d + options.length) % options.length] as HTMLElement | undefined)?.focus();
          }}
          onClick={() => onChange(o.value)}
          className={`press flex h-6 items-center gap-1.5 rounded-lg px-2.5 text-[0.78125rem] font-medium whitespace-nowrap transition-colors ${o.value === value ? "bg-card text-foreground shadow-hairline" : "text-muted-foreground hover:text-foreground"}`}
        >
          {o.label}
          {o.count !== undefined ? <span className="tabular text-faint">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** A labelled figure for a metrics strip. */
export function Figure({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 px-6 py-4">
      <div className="t-meta text-faint">{label}</div>
      <div className="t-title tabular mt-1">{children}</div>
      {hint ? <div className="t-meta mt-0.5 truncate text-faint">{hint}</div> : null}
    </div>
  );
}
