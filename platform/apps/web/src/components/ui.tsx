// The app's primitives, ported from Podium's apps/web/src/components/ui.tsx (our own code): Button, Field,
// Input, Modal, IconTile, Badge, Segmented, Switch, Avatar, Empty and the rest. Screens compose these and never
// restyle by hand; if one cannot do what a screen needs, extend it here so every use gets the change.
// Differences from Podium's file, each because Admetos differs: an agent is drawn by Admetos's Orb (the shared
// agent face) and a person has initials only (no photos here); Badge gains a `danger` tone for refusals; the
// last block holds what Admetos's screens need that Podium's do not (an icon-only button, the error and empty
// states of a resource that failed to load, the page naming itself).
import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes, type TextareaHTMLAttributes, useEffect, useRef } from "react";
import type { ClientError } from "../client/port";
import { initials } from "../lib/format";
import { useShell } from "../lib/shell-context";
import { Orb } from "./agent";
import { Bot, CompletionCircle, Dismiss as X, type Icon, IncompleteCircle, Spinner } from "./icons";
import { useVeiled } from "./preloader/veil";

export function cx(...xs: (string | false | null | undefined | 0)[]) {
  return xs.filter(Boolean).join(" ");
}

/** People's colour: a soft pastel from their name. Agents keep their face. */
function personTint(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return { background: `linear-gradient(160deg, hsl(${h} 78% 88%), hsl(${h} 62% 75%))`, color: `hsl(${h} 45% 24%)` };
}

/**
 * Everyone's avatar. People get initials on a soft pastel from their name, and presence is the one dot in the
 * product (online, or away). Agents are their face (Orb), never a dot: its expression carries their state.
 */
export function Avatar({ actor, size = 32, online }: { actor: { type: "user" | "agent"; id?: string; name: string; orb?: number }; size?: number; online?: boolean }) {
  if (actor.type === "agent") return <Orb agent={{ id: actor.id ?? actor.name, orb: actor.orb }} size={(size >= 32 ? 32 : size >= 24 ? 24 : size >= 20 ? 20 : 16) as 16 | 20 | 24 | 32} label={actor.name} />;
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }}>
      <span
        aria-hidden
        className="flex size-full items-center justify-center rounded-full font-medium"
        style={{ fontSize: size * 0.38, letterSpacing: "-0.01em", boxShadow: "inset 0 0 0 0.5px rgb(0 0 0 / 0.1)", ...personTint(actor.name) }}
      >
        {initials(actor.name)}
      </span>
      {online !== undefined && (
        <span role="img" aria-label={online ? "Online" : "Away"} className={cx("absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background", online ? "bg-floor" : "bg-faint")} />
      )}
    </span>
  );
}

export function AgentMark({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <Bot className={className} style={style} />;
}

type Variant = "primary" | "secondary" | "ghost" | "danger" | "success" | "accent";
type Size = "sm" | "md" | "lg" | "icon";
/** A Button's classes, for a link that must look like one (an <a> to Accounts, a router <Link>). */
export function buttonCls(variant: Variant = "secondary", size: Size = "md", className?: string) {
  return cx(
    "press inline-flex shrink-0 touch-manipulation select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45 [-webkit-tap-highlight-color:transparent] [&_svg]:size-4",
    size === "sm" && "h-8 px-3 text-[13px]",
    size === "md" && "h-9 px-4 text-sm",
    size === "lg" && "h-11 px-6 text-[15px]",
    size === "icon" && "size-9 rounded-full",
    variant === "primary" && "bg-primary text-primary-foreground hover:opacity-90",
    variant === "accent" && "bg-accent text-accent-foreground hover:brightness-110",
    variant === "secondary" && "border border-border bg-card text-foreground hover:bg-muted/60 dark:border-transparent dark:bg-muted dark:hover:bg-border-strong",
    variant === "ghost" && "text-muted-foreground hover:bg-muted hover:text-foreground",
    variant === "danger" && "bg-destructive text-white hover:brightness-110",
    variant === "success" && "bg-floor text-white hover:brightness-110",
    className,
  );
}

export function Button({ variant = "secondary", size = "md", loading, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button type="button" data-destructive={variant === "danger" || undefined} data-cue={children === "Cancel" || children === "Dismiss" ? "sunrise" : undefined} {...rest} disabled={rest.disabled || loading} aria-busy={loading || undefined} className={buttonCls(variant, size, className)}>
      {loading && <Spinner className="size-4 motion-safe:animate-spin" />}
      {children}
    </button>
  );
}

export const inputCls =
  "w-full rounded-[14px] border border-border bg-background px-3 py-2 text-sm outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-faint hover:border-border-strong focus:border-accent focus:ring-4 focus:ring-accent/15";

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

/** Like Field, for a group of controls (pickers, button sets): no <label> wrapping, so buttons keep their own names. */
export function FieldGroup({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

export const Input = (p: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) => <input {...p} className={cx(inputCls, p.className)} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) => <textarea {...p} className={cx(inputCls, "resize-y", p.className)} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(inputCls, "pr-8", p.className)} />;

/**
 * A centred dialog: a native modal <dialog>, so focus is trapped, Escape closes it and focus returns. `footer`
 * is the row of actions under the body (Admetos's dialogs end on their actions; Podium's put them in the body).
 */
export function Modal({ open, onClose, title, children, wide, bare, card, footer, aside }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean; bare?: boolean; card?: boolean; footer?: ReactNode; aside?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Held while the post-sign-in preloader plays, so a dialog never opens over it.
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
      aria-label={typeof title === "string" ? title : undefined}
      onClick={(e) => e.target === ref.current && onClose()}
      className={cx("t-modal m-auto max-h-[90vh] w-[calc(100%-2rem)] overflow-y-auto bg-card p-0 text-foreground shadow-modal", card ? "max-w-96 rounded-[26px]" : "rounded-[20px]", !card && (wide ? "max-w-2xl" : "max-w-lg"))}
    >
      {open &&
        (bare ? (
          children
        ) : (
          <div className="p-6">
            <div className="mb-5 flex items-center justify-between gap-3">
              <h2 className="min-w-0 truncate text-[17px] font-medium tracking-[-0.01em]">{title}</h2>
              <div className="flex shrink-0 items-center gap-2">
                {aside}
                <Button variant="ghost" size="icon" className="-mr-2 size-8" onClick={onClose} aria-label="Close">
                  <X className="size-4" />
                </Button>
              </div>
            </div>
            {children}
            {footer && <div className="mt-6 flex flex-wrap justify-end gap-2 max-sm:[&>*]:flex-1">{footer}</div>}
          </div>
        ))}
    </dialog>
  );
}

/**
 * The one icon tile: an icon on a rounded-square tile. 8px corners, `muted` fill with `muted-foreground` icon in
 * both themes; `live` (floor tint) only for something happening now. Every icon tile in the app is this component.
 */
export function IconTile({ children, size = 32, tone = "muted", className }: { children: ReactNode; size?: number; tone?: "muted" | "live"; className?: string }) {
  return (
    <span
      aria-hidden
      className={cx("flex shrink-0 items-center justify-center rounded-lg [&_svg]:size-4", tone === "live" ? "bg-floor/12 text-floor" : "bg-muted text-muted-foreground", size >= 44 && "[&_svg]:size-5", className)}
      style={{ width: size, height: size }}
    >
      {children}
    </span>
  );
}

export type BadgeTone = "muted" | "live" | "agent" | "warn" | "accent" | "danger";
export function Badge({ children, tone = "muted", icon: I }: { children: ReactNode; tone?: BadgeTone; icon?: Icon }) {
  return (
    <span
      className={cx(
        "inline-flex h-5 min-w-0 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium whitespace-nowrap",
        tone === "muted" && "bg-muted text-muted-foreground",
        tone === "live" && "bg-floor/12 text-floor",
        tone === "agent" && "bg-muted text-muted-foreground",
        tone === "warn" && "bg-queued/12 text-queued",
        tone === "accent" && "bg-accent/10 text-accent",
        tone === "danger" && "bg-destructive/10 text-destructive",
      )}
    >
      {I ? <I size={12} className="shrink-0" /> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** An unread or waiting count, in place of a dot. */
export function Count({ n, label }: { n: number; label?: string }) {
  return n > 0 ? <span aria-label={label} className="tabular text-xs font-medium text-muted-foreground">{n}</span> : null;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="t-enter mx-auto flex max-w-sm flex-col items-center gap-2 px-6 py-12 text-center">
      {icon && <IconTile size={44} className="mb-1">{icon}</IconTile>}
      <div className="font-medium">{title}</div>
      {children && <div className="text-sm text-muted-foreground">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null;
}

/** Segmented control with a sliding pill (transitions.dev 16). One tab stop; the arrows move within it. */
export function Segmented<T extends string>({ value, onChange, options, label, className }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; count?: number }[]; label: string; className?: string }) {
  const i = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div role="tablist" aria-label={label} className={cx("relative grid h-7 shrink-0 rounded-lg bg-muted p-0.5", className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(max-content, 1fr))` }}>
      <span
        aria-hidden
        className="absolute inset-y-0.5 left-0.5 rounded-[6px] bg-seg-pill shadow-pill transition-transform duration-250 ease-[var(--ease-out)]"
        style={{ width: `calc((100% - 4px) / ${options.length})`, transform: `translateX(${i * 100}%)` }}
      />
      {options.map((o, n) => (
        <button
          key={o.value}
          type="button"
          role="tab"
          aria-selected={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!d) return;
            const to = (n + d + options.length) % options.length;
            onChange(options[to]!.value);
            (e.currentTarget.parentElement?.querySelectorAll("[role=tab]")[to] as HTMLElement | undefined)?.focus();
          }}
          onClick={() => onChange(o.value)}
          className={cx("relative z-10 flex h-6 items-center justify-center gap-1.5 rounded-[6px] px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors duration-150", o.value === value ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          {o.label}
          {o.count !== undefined && <span className="tabular text-faint">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** A filled check for what is done, an open circle for what is not. */
export function CheckCircle({ done = true, className }: { done?: boolean; className?: string }) {
  return done ? <CompletionCircle className={cx("t-check size-5 shrink-0 text-accent", className)} /> : <IncompleteCircle className={cx("size-4.5 shrink-0 text-faint", className)} />;
}

/** An on/off switch. Use it for settings that apply at once (no Save button). */
export function Switch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx("relative h-6 w-10 shrink-0 rounded-full transition-colors duration-200 disabled:opacity-40", checked ? "bg-accent" : "bg-border-strong")}
    >
      <span className={cx("absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow-pill transition-transform duration-200 [transition-timing-function:var(--ease-out)]", checked && "translate-x-4")} />
    </button>
  );
}

// ---------------------------------------------------------------------------------------------------------
// Admetos additions, built from the primitives above.

/** A small icon-only button: Podium's ghost icon button, with its name for screen readers and as a tooltip. */
export function IconButton({ icon: I, label, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: Icon; label: string }) {
  return (
    <Button variant="ghost" size="icon" aria-label={label} title={label} className={cx("hit size-8", className)} {...rest}>
      <I size={16} />
    </Button>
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

export const ERROR_COPY: Record<ClientError["code"], string> = {
  preserved: "A workspace hold protects one or more files. Keep them in Trash or contact the workspace owner.",
  unauthenticated: "Your session ended. Sign in again to continue.",
  forbidden: "Your role in this workspace does not include this.",
  not_found: "This no longer exists, or it belongs to another workspace.",
  conflict: "Someone changed this while you were looking. Reload to see it.",
  invalid: "That was not accepted. Check the name and try again.",
  full: "The account or destination has reached its storage limit. Free space or check the budget in Storage.",
  blocked: "This file was blocked by the safety scan.",
  inspection_held: "All parts arrived. Retry the safety check in Storage to finish saving.",
  too_large: "This file exceeds the upload limit.",
  unpaid: "Your workspace needs credit to store more.",
  offline: "You are offline. This will load when you are back.",
  unavailable: "This could not load. Try again in a moment.",
  pending: "Not connected yet.",
};

/** A resource that failed to load: what happened and what to do next, in one sentence, with a retry. */
export function ErrorState({ error, onRetry }: { error: ClientError; onRetry?: () => void }) {
  if (error.code === "pending") return <Empty title="Not connected yet">This part of Admetos is still being wired to the platform. Nothing is lost; it fills in when it lands.</Empty>;
  return (
    <div role="alert">
      <Empty title={error.code === "offline" ? "Offline" : "Something went wrong"} action={onRetry && error.code !== "forbidden" && error.code !== "not_found" ? <Button onClick={onRetry}>Try again</Button> : undefined}>
        {ERROR_COPY[error.code]}
      </Empty>
    </div>
  );
}
