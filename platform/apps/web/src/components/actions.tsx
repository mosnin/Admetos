import type { ComponentProps } from "react";
import { Button, ButtonBase, IconButton } from "../../.apollo/build/controls";

type ActionProps = ComponentProps<"button">;

/** Rows keep their own contents and semantics, including menuitem and gridcell.
 * No extra wrapper between a row and its columns. */
export function RowAction({ className, ...props }: ActionProps) {
  return <ButtonBase {...props} data-orbit-row="" variant="ghost"
    className={className} />;
}

export function InlineAction({ className, ...props }: ActionProps) {
  return <ButtonBase {...props} variant="link"
    className={className} />;
}

export function IconAction({ children, "aria-label": label, ...props }: ActionProps & { "aria-label": string }) {
  return <IconButton {...props} label={label} icon={children} />;
}

/** The native dashboard includes form submitters as well as toolbar actions. */
export function PanelAction({ type = "submit", tone, className, ...props }: ActionProps & { tone: "primary" | "secondary" | "ghost" }) {
  return <Button {...props} data-action={tone} type={type} variant={tone === "primary" ? "default" : tone}
    className={className} />;
}

export function PanelLink({ tone, className, ...props }: ComponentProps<"a"> & { tone: "primary" | "secondary" | "link" }) {
  return <Button asChild data-action={tone} variant={tone === "primary" ? "default" : tone} className={className}><a {...props} /></Button>;
}
