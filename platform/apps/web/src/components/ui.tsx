// Admetos binds product data, permissions and validation to Apollo Design controls.
import { type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, Children, isValidElement, type ComponentProps, type OptionHTMLAttributes, type TextareaHTMLAttributes, useEffect } from "react";
import { twMerge } from "tailwind-merge";
import * as Apollo from "../../.apollo/build/controls";
import type { ClientError } from "../client/port";
import { useShell } from "../lib/shell-context";
import { Bot, CompletionCircle, type Icon, IncompleteCircle } from "./icons";

export function cx(...xs: (string | false | null | undefined | 0)[]) {
  return xs.filter(Boolean).join(" ");
}

export function Avatar({ actor, size = 32, online }: { actor: { type: "user" | "agent"; id?: string; name: string; orb?: number }; size?: number; online?: boolean }) {
  return <Apollo.Avatar name={actor.name} seed={actor.id} kind={actor.type === "agent" ? "agent" : "person"}
    size={size >= 40 ? 40 : size >= 32 ? 32 : size >= 24 ? 24 : 20} style={{width:size,height:size}}
    status={online === undefined ? undefined : online ? "online" : "away"} />;
}

export function AgentMark({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <Bot className={className} style={style} />;
}

type Variant = "primary" | "secondary" | "ghost" | "danger" | "success" | "accent";
type Size = "sm" | "md" | "lg" | "icon";
/** A Button's classes, for a link that must look like one (an <a> to Accounts, a router <Link>). */
const tone = {primary:"default",secondary:"secondary",danger:"destructive",success:"default",accent:"default",ghost:"ghost"} as const;
const dimension = {sm:"sm",md:"default",lg:"lg",icon:"icon"} as const;
const shape = (variant: Variant, size: Size) => cx(
  "apollo-action", "apollo-"+variant, "apollo-size-"+size,
  size === "icon" && "size-9 p-0",
);

// Anchor actions use the exact same classes as Apollo buttons without nesting interactive elements.
export function buttonCls(variant: Variant = "secondary", size: Size = "md", className?: string) {
  return twMerge(Apollo.buttonVariants({variant:tone[variant],size:dimension[size]}),shape(variant,size),"rounded-full",className);
}

export function Button({ variant = "secondary", size = "md", loading, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; loading?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return <Apollo.Button type="button" data-destructive={variant === "danger" || undefined}
    data-cue={children === "Cancel" || children === "Dismiss" ? "sunrise" : undefined}
    {...rest} loading={loading} variant={tone[variant]} size={dimension[size]}
    className={twMerge(shape(variant,size),className)} wrapperClassNames="min-w-0 justify-center">
    {children}
  </Apollo.Button>;
}

export const inputCls = "apollo-field w-full min-w-0 text-sm outline-none";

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

export function Input(props: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <Apollo.Input {...props}/>;
}

export function Textarea(props: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return <Apollo.TextArea {...props}/>;
}

export const CheckField = Apollo.Checkbox;

// Compact fields stay directly in their toolbar, table or document grid.
// The Apollo base controls supply refs and caret behavior without another flex box.
export function InputField({ className, type, ...props }: ComponentProps<typeof Apollo.InputBase>) {
  const custom = type === "color" || type === "range";
  return <Apollo.InputBase {...props} type={type}
    className={twMerge(custom ? "h-auto w-auto rounded-none border-0 p-0" : "apollo-input min-w-0 text-sm", className)} />;
}

export function TextControl({ className, ...props }: ComponentProps<typeof Apollo.TextareaBase>) {
  return <Apollo.TextareaBase {...props} className={twMerge("apollo-textarea min-h-0 min-w-0 text-sm", className)} />;
}

type ChoiceProps = Pick<ComponentProps<typeof Apollo.Select>, "id" | "name" | "ref" | "disabled" | "required" | "aria-label" | "className"> & {
  title?: string;
  "aria-invalid"?: boolean;
  children?: ReactNode;
  value?: string | number;
  onValueChange?: (value: string) => void;
};

// Existing forms supply the actual options, including translated labels, numeric
// values and disabled choices. Apollo owns selection, focus, typeahead and placement.
export function Select({ value, onValueChange, children, className, title, ...props }: ChoiceProps) {
  const options = Children.toArray(children).flatMap((child) => {
    if (!isValidElement<OptionHTMLAttributes<HTMLOptionElement>>(child) || child.type !== "option") return [];
    const { children, label, value, disabled } = child.props;
    const name = label ?? Children.toArray(children).join("");
    return [{ label: name, value: String(value ?? name), disabled: !!disabled }];
  });
  const control = <Apollo.Select {...props}
    className={cx("apollo-choice", className)} options={options}
    defaultValue={options.find(option => !option.disabled)?.value ?? null}
    value={value === undefined ? undefined : String(value)}
    onChange={onValueChange}
    error={props["aria-invalid"] || undefined}
  />;
  return title ? <div title={title}>{control}</div> : control;
}

export function Modal({ open, onClose, title, children, wide, bare, card, footer, aside }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean; bare?: boolean; card?: boolean; footer?: ReactNode; aside?: ReactNode }) {
  const heading = aside ? <span className="flex min-w-0 items-center gap-2"><span className="min-w-0 flex-1 truncate">{title}</span>{aside}</span> : title;
  return <Apollo.Dialog className={cx("admetos-dialog",bare && "apollo-bare")} open={open}
    onOpenChange={shown => {if(!shown) onClose()}} size={card ? "sm" : wide ? "lg" : "md"}
    title={heading} closeButton={!bare} closeLabel="Close" footer={footer}>
      {children}
  </Apollo.Dialog>;
}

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
  const tones = { muted:"neutral",live:"success",agent:"purple",warn:"warning",accent:"info",danger:"danger" } as const;
  return <Apollo.Badge tone={tones[tone]} icon={I ? <I size={13}/> : undefined}>{children}</Apollo.Badge>;
}

export function Count({ n, label }: { n: number; label?: string }) {
  return n > 0 ? <Apollo.Badge count={n} aria-label={label} /> : null;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return <Apollo.EmptyState title={title} icon={icon} text={children} action={action} bare />;
}

export function ErrorText({ error }: { error: string | null }) {
  return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null;
}

export function Segmented<T extends string>({ value, onChange, options, label, className }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; count?: number }[]; label: string; className?: string }) {
  return <Apollo.SegmentedControl aria-label={label} className={className} options={options} value={value} onChange={onChange} variant="tray" size="sm" />;
}

export function CheckCircle({ done = true, className }: { done?: boolean; className?: string }) {
  return done ? <CompletionCircle className={cx("size-5 shrink-0 text-accent",className)} /> : <IncompleteCircle className={cx("size-5 shrink-0 text-faint",className)} />;
}

export function Switch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <Apollo.Switch aria-label={label} checked={checked} onChange={event=>onChange(event.currentTarget.checked)} disabled={disabled}/>;
}

export function IconButton({ icon: I, label, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: Icon; label: string }) {
  return <Apollo.IconButton icon={<I size={16}/>} label={label} className={cx("hit",className)} {...rest}/>;
}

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
