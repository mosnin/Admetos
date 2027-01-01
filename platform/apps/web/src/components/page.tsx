import type { CSSProperties, ReactNode } from "react";
import { EmptyState, SectionHead } from "../../.apollo/build/controls";
import { InboxBell } from "./collab";
export { cx } from "./ui";

export function PageHeader({
  title,
  subtitle,
  lead,
  children,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  lead?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header>
      {lead}
      <h1 className="ui-as-page-title">{title}</h1>
      {subtitle && <p className="ui-as-page-sub">{subtitle}</p>}
      {children}
      <InboxBell />
    </header>
  );
}

export function PageIntro({
  title,
  children,
}: {
  title: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <header>
      <h2 className="ui-as-page-title">{title}</h2>
      {children && <p className="ui-as-page-sub">{children}</p>}
    </header>
  );
}

export function Panel({
  label,
  action,
  children,
}: {
  label?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  style?: CSSProperties;
}) {
  return (
    <section>
      {label && <SectionTitle action={action}>{label}</SectionTitle>}
      {children}
    </section>
  );
}

export function Card({
  children,
}: {
  className?: string;
  children: ReactNode;
  inset?: boolean;
}) {
  return <section>{children}</section>;
}

export function SectionTitle({
  children,
  action,
}: {
  children: ReactNode;
  action?: ReactNode;
}) {
  return typeof children === "string" ? (
    <SectionHead title={children} right={action} />
  ) : (
    <SectionHead title="" left={children} right={action} />
  );
}

export function EmptyNote({
  children,
}: {
  children: ReactNode;
  className?: string;
}) {
  return typeof children === "string" ? (
    <EmptyState bare title={children} />
  ) : (
    <p>{children}</p>
  );
}
