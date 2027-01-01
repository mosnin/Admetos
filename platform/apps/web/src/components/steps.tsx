import { type ReactNode, useEffect, useRef } from "react";
import { Badge, WorkspaceButton } from "../../.apollo/build/controls";

export function Steps({
  step,
  children,
}: {
  step: string;
  direction?: 1 | -1;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current
      ?.querySelector<HTMLElement>(
        "[data-autofocus],input:not([type=hidden]),textarea,select",
      )
      ?.focus({ preventScroll: true });
  }, [step]);
  return (
    <div key={step} ref={ref}>
      {children}
    </div>
  );
}

export function StepProgress({
  at,
  of,
}: {
  at: number;
  of: number;
  className?: string;
}) {
  return (
    <Badge>
      Step {at + 1} of {of}
    </Badge>
  );
}

export function StepHead({
  title,
  children,
}: {
  title: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header>
      <h1 className="ui-as-page-title">{title}</h1>
      {children && <p className="ui-as-page-sub">{children}</p>}
    </header>
  );
}

export function Choice({
  selected,
  onClick,
  title,
  children,
  icon,
}: {
  selected?: boolean;
  onClick: () => void;
  title: ReactNode;
  children?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <WorkspaceButton
      type="button"
      icon={icon}
      variant={selected ? "primary" : "secondary"}
      onClick={onClick}
      aria-pressed={selected}
    >
      {title}
      {children}
    </WorkspaceButton>
  );
}
