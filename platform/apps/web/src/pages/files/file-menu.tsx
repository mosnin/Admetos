import type { ReactElement, ReactNode } from "react";
import { ContextMenu, DropdownMenu, WorkspaceButton, type DropdownMenuItem } from "../../../.apollo/build/controls";
import { groupsFor, type FileMenuItem, type MenuKind } from "./menu-model";
import { SymbolIcon } from "./symbol";

type MenuProps = {
  label: string;
  items: FileMenuItem[];
  beside?: boolean;
  buttonClass?: string;
  align?: "start" | "end";
  children: ReactNode;
};

function choose({href, newTab, onSelect}: FileMenuItem) {
  if (!href) return onSelect?.();
  if (newTab) window.open(href, "_blank", "noopener,noreferrer");
  else window.location.assign(href);
}

export function commands(kind:MenuKind, label:string, items:FileMenuItem[]):DropdownMenuItem[] {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  return groupsFor(kind,items).flatMap((group, index) =>
    group.items.map((item, i) => ({
      label:item.label, checked:item.checked, danger:item.danger,
      icon:<SymbolIcon name={item.symbol} size={16}/>,
      divider: (index > 0 && i === 0) || item.separator,
      shortcut:label === "Folder actions" ? undefined : item.shortcut?.replace("mod",mod),
      ...(item.items?.length ? {submenu:commands("branch",item.label,item.items)} : {onSelect:() => choose(item)}),
    })),
  );
}

export function FileContext({items, label, children}: Pick<MenuProps,"items"|"label"> & {children:ReactElement}) {
  return <ContextMenu items={commands("row",label,items)} aria-label={label}>{children}</ContextMenu>;
}

export function FileMenu({label,items,beside,align="end",children}:MenuProps) {
  const kind = beside ? "row" : label === "New" ? "create" : label === "Files settings" ? "settings" : "bulk";
  return <DropdownMenu aria-label={label} align={align} items={commands(kind,label,items)}
    trigger={({triggerProps}) => <WorkspaceButton {...triggerProps} aria-label={label}
      size="sm" variant={label === "New" ? "primary" : "ghost"}>{children}</WorkspaceButton>}/>;
}
