import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes, type TextareaHTMLAttributes, useEffect, useRef } from "react";
import type { ClientError } from "../client/port";

import { useShell } from "../lib/shell-context";

import { Bot, CompletionCircle, Dismiss as X, type Icon, IncompleteCircle } from "./icons";
import { useId } from "react";
import { IconButton as OrbitIconButton, TextField, Avatar as OrbitAvatar, Badge as OrbitBadge, EmptyState, SegmentedControl, Spinner, Switch as OrbitSwitch, Tooltip } from "../apollo";

export function cx(...xs: (string | false | null | undefined | 0)[]) {
  return xs.filter(Boolean).join(" ");
}

export function Avatar({ actor, size = 32, online }: { actor: { type: "user" | "agent"; id?: string; name: string; orb?: number }; size?: number; online?: boolean }) {
  return <OrbitAvatar name={actor.name} seed={actor.id ?? actor.name}
    kind={actor.type === "agent" ? "agent" : "person"} size={size>=40?40:size>=32?32:size>=24?24:20}
    shape={actor.type==="agent"?"square":"circle"} status={online === undefined ? undefined : online ? "online" : "away"}/>;
}

export function AgentMark({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <Bot className={className} style={style} />;
}

type Variant = "primary" | "secondary" | "ghost" | "danger" | "success" | "accent";
type Size = "sm" | "md" | "lg" | "icon";

export function buttonCls(variant: Variant = "secondary", size: Size = "md", className?: string) {
  return cx("aui-button", "aui-button-" + variant, "aui-size-" + size, className);
}

export function Button({ variant = "secondary", size = "md", loading, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return <button {...rest} disabled={rest.disabled || loading} aria-busy={loading || undefined} className={buttonCls(variant,size,className)}>
    {loading && <Spinner size={16} label="Working"/>}{children}
  </button>;
}

export const inputCls = "aui-field";

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

export function FieldGroup({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="space-y-1.5">
      <span className="text-[13px] font-medium text-foreground">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </div>
  );
}

export const Input = (p: React.ComponentProps<typeof TextField>) => <TextField {...p} />;
export const Textarea = (p: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) => <textarea {...p} className={cx(inputCls, "resize-y", p.className)} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(inputCls, "pr-8", p.className)} />;

export function Modal({ open, onClose, title, children, wide, bare, card, footer, aside }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean; bare?: boolean; card?: boolean; footer?: ReactNode; aside?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const el = ref.current!;
    if (open && !el.open) el.showModal();
    if (!open) el.close();
  }, [open]);
  return <dialog ref={ref} aria-labelledby={bare ? undefined : id} aria-label={bare && typeof title==="string" ? title : undefined}
    className={cx("aui-dialog", wide && "is-wide",card && "is-card")}
    onCancel={e=>{e.preventDefault(); onClose();}}
    onClick={e=>{if(e.target === ref.current) onClose();}}>
    {open && (bare ? children : <>
      <header><h2 id={id}>{title}</h2>{aside}<IconButton icon={X} label="Close" onClick={onClose}/></header>
      <div className="aui-content">{children}</div>
      {footer && <footer>{footer}</footer>}
    </>)}
  </dialog>;
}

export function IconTile({ children, size = 32, tone = "muted", className }: { children: ReactNode; size?: number; tone?: "muted" | "live"; className?: string }) {
  return <span className={cx("aui-tile",tone==="live" && "is-live",className)} style={{width:size,height:size}}>{children}</span>;
}

export type BadgeTone = "muted" | "live" | "agent" | "warn" | "accent" | "danger";
export function Badge({ children, tone = "muted", icon: I }: { children: ReactNode; tone?: BadgeTone; icon?: Icon }) {
  const tones = {muted:"neutral",live:"success",agent:"purple",warn:"warning",accent:"info",danger:"danger"} as const;
  return <OrbitBadge tone={tones[tone]} icon={I && <I size={13}/>}>{children}</OrbitBadge>;
}

export function Count({ n, label }: { n: number; label?: string }) {
  return n>0 ? <OrbitBadge count={n} aria-label={label}/> : null;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return <EmptyState bare title={title} text={children} icon={icon ?? null} action={action}/>;
}

export function ErrorText({ error }: { error: string | null }) {
  return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null;
}

export function Segmented<T extends string>({ value, onChange, options, label, className }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; count?: number }[]; label: string; className?: string }) {
  return <SegmentedControl options={options} value={value} variant="tray" onChange={onChange}
    aria-label={label} className={className}/>;
}

export function CheckCircle({ done = true, className }: { done?: boolean; className?: string }) {
  return done ? <CompletionCircle className={cx("t-check size-5 shrink-0 text-accent", className)} /> : <IncompleteCircle className={cx("size-4.5 shrink-0 text-faint", className)} />;
}

export function Switch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <OrbitSwitch checked={checked} disabled={disabled} aria-label={label} onChange={e=>onChange(e.currentTarget.checked)}/>;
}

// ---------------------------------------------------------------------------------------------------------
// Admetos additions, built from the primitives above.

export function IconButton({ icon: I, label, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: Icon; label: string }) {
  return <Tooltip content={label}><OrbitIconButton type="button" {...rest} className={className} label={label} icon={<I size={17}/>}/></Tooltip>;
}

export function useCrumb(title: string | null) {
  const { setCrumb } = useShell();
  useEffect(() => {
    setCrumb(title);
    return () => setCrumb(null);
  }, [title, setCrumb]);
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

export function ErrorState({ error, onRetry }: { error: ClientError; onRetry?: () => void }) {
  if (error.code === "pending") return <Empty title="This action is unavailable" action={<a className={buttonCls()} href={import.meta.env.BASE_URL}>Back to workspace</a>}/>;
  return (
    <div role="alert">
      <Empty title={error.code === "offline" ? "Offline" : "Something went wrong"} action={onRetry && error.code !== "forbidden" && error.code !== "not_found" ? <Button onClick={onRetry}>Try again</Button> : undefined}>
        {ERROR_COPY[error.code]}
      </Empty>
    </div>
  );
}
