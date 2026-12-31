import { type ButtonHTMLAttributes, type ReactNode, type Ref, useEffect } from "react";
import type { LucideIcon } from "lucide-react";
import { Avatar as OrbitAvatar } from "../apollo/components/Avatar";
import { Pill, type PillColor } from "../apollo/components/Pill";
import { SegmentedControl } from "../apollo/components/SegmentedControl";
import { SpinnerNoMargin } from "../apollo/components/Spinner";
import type { ClientError } from "../client/port";
import { useShell } from "../lib/shell-context";
import { Orb } from "./agent";
export { Overlay as Modal } from "./overlay";

export function cx(...xs: (string | false | null | undefined | 0)[]) {
  return xs.filter(Boolean).join(" ");
}

export function Avatar({ actor, size = 32, online }: {
  actor: { type: "user" | "agent"; id?: string; name: string; orb?: number }; size?: number; online?: boolean;
}) {
  if (actor.type === "agent") return <Orb agent={{ ...actor, id: actor.id ?? actor.name }} size={size}/>;
  return <span className="orbit-person" style={{ width: size, height: size }} data-online={online || undefined}>
    <OrbitAvatar name={actor.name} width={size} seed={actor.id ?? actor.name} className="size-full"/>
  </span>;
}

type Variant = "primary" | "secondary" | "ghost" | "danger" | "success" | "accent";
type Size = "sm" | "md" | "lg" | "icon";

export function Button({ variant = "secondary", size = "md", loading, className, children, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return <button type="button" {...rest} disabled={rest.disabled || loading} aria-busy={loading || undefined}
    className={cx("orbit-button", className)} data-variant={variant === "secondary" ? "outline" : variant}
    data-size={size === "icon" ? "sm" : size} data-icon={size === "icon" || undefined}>
    {loading && <SpinnerNoMargin className="size-4"/>}
    {children}
  </button>;
}
export const inputCls = "orbit-field w-full";

export type BadgeTone = "muted" | "live" | "agent" | "warn" | "accent" | "danger";
const colors: Record<BadgeTone, PillColor> = {
  muted: "gray", live: "green", agent: "purple", warn: "yellow", accent: "blue", danger: "red",
};
export function Badge({ children, tone = "muted", icon: Icon }: { children: ReactNode; tone?: BadgeTone; icon?: LucideIcon }) {
  return <Pill color={colors[tone]} className="px-2 py-1">
    {Icon && <Icon aria-hidden size={13}/>}<span>{children}</span>
  </Pill>;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return <section className="orbit-empty">
    {icon}
    <h2>{title}</h2>
    {children && <div>{children}</div>}
    {action && <footer>{action}</footer>}
  </section>;
}

export function Segmented<T extends string>({ options, ...rest }: {
  value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; count?: number }[]; label: string; className?: string;
}) {
  return <SegmentedControl {...rest} options={options.map(({ value, label, count }) => ({
    value, label: count === undefined ? label : <>{label} <span className="tabular">{count}</span></>,
  }))}/>;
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
  forbidden: "Your workspace role doesn’t allow this action.",
  not_found: "Check the link and your current workspace.",
  conflict: "This changed while you were viewing it. Reload to see it.",
  invalid: "Check the details and try again.",
  full: "Your workspace is out of storage. Free some space or raise the limit.",
  too_large: "This file exceeds the upload limit.",
  unpaid: "Your workspace needs credit to store more.",
  offline: "Reconnect to load the latest changes.",
  unavailable: "Please try again in a moment.",
  pending: "This service is unavailable in this workspace.",
};

export function ErrorState({ error, onRetry }: { error: ClientError; onRetry?: () => void }) {
  const blocked = ["forbidden", "not_found", "pending"].includes(error.code);
  return <div role="alert">
    <Empty title={error.code === "offline" ? "Offline" : blocked ? "Unavailable here" : "Couldn’t load this view"}
      action={onRetry && !blocked ? <Button onClick={onRetry}>Try again</Button> : undefined}>
      {ERROR_COPY[error.code]}
    </Empty>
  </div>;
}
