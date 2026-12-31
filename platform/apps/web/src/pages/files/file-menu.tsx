import { useState, type ReactElement, type ReactNode } from "react";
import { ContextMenu, Dialog, DropdownMenu, type DropdownMenuItem } from "../../../.apollo/build/controls";
import { IconAction, RowAction } from "../../components/actions";
import { groupsFor, type FileMenuItem, type MenuKind, type Option } from "./menu-model";
import { SymbolIcon } from "./symbol";
import "./file-menu.css";

type MenuProps = {
  label: string;
  items: FileMenuItem[];
  beside?: boolean;
  buttonClass?: string;
  align?: "start" | "end";
  children: ReactNode;
};

export function prefersSheet() {
  return matchMedia("(max-width:680px), (pointer:coarse) and (max-width:850px)").matches;
}

function order(kind: MenuKind, label: string, items: FileMenuItem[]) {
  const groups = groupsFor(kind, items);
  if (label === "Folder actions") {
    for (const group of groups) {
      if (group.title === "File") group.title = "Folder";
      for (const item of group.items) delete item.shortcut;
    }
  }
  return groups;
}

function choose({ href, newTab, onSelect }: FileMenuItem) {
  if (!href) return onSelect?.();
  if (newTab) window.open(href, "_blank", "noopener,noreferrer");
  else window.location.assign(href);
}

function glyph(item: Option) {
  return <span className="files-menu-icon" data-tone={item.tone}><SymbolIcon name={item.symbol} size={16} /></span>;
}

// All three interactions use the same permission-filtered command list.
// Orbit owns the pointer target, keyboard navigation, typeahead and focus return.
function commands(kind: MenuKind, label: string, items: FileMenuItem[]): DropdownMenuItem[] {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  return order(kind, label, items).flatMap((group, groupIndex) =>
    group.items.map((item, i) => ({
      label: item.label,
      icon: glyph(item),
      checked: item.checked,
      danger: item.danger,
      divider: (groupIndex > 0 && i === 0) || item.separator,
      shortcut: item.shortcut?.replace("mod", mod),
      ...(item.items?.length
        ? { submenu: commands("branch", item.label, item.items) }
        : { onSelect: () => choose(item) }),
    })),
  );
}

export function FileContext({ items, label, children }: Pick<MenuProps, "items" | "label"> & { children: ReactElement }) {
  return <ContextMenu
    disabled={!items.length}
    items={target => prefersSheet() || target.closest('[role="menu"]') ? [] : commands("row", label, items)}
    aria-label={label}
    menuClassName="files-orbit-menu"
    width={282}
  >{children}</ContextMenu>;
}

export function FileMenu({ label, items, beside, buttonClass, align = "end", children }: MenuProps) {
  const [mode, setMode] = useState<"menu" | "sheet" | null>(null);
  const kind = beside ? "row" : label === "New" ? "create" : label === "Files settings" ? "settings" : "bulk";
  const title = beside ? label.slice("Actions for ".length) : label === "New" ? "New in Files" : label;
  return <>
    <DropdownMenu
      aria-label={label}
      align={align}
      open={mode === "menu"}
      onOpenChange={open => setMode(open ? (prefersSheet() ? "sheet" : "menu") : null)}
      items={mode === "menu" ? commands(kind, label, items) : []}
      className="files-menu-holder"
      menuClassName="files-orbit-menu"
      width={282}
      trigger={({triggerProps}) => {
        const props = {
          ...triggerProps, title:label, tabIndex:beside ? -1 : undefined,
          "aria-label": label, "aria-expanded": !!mode,
          className:buttonClass ?? "files-glyph files-more",
        };
        return buttonClass && !buttonClass.includes("files-glyph")
          ? <RowAction type="button" {...props}>{children}</RowAction>
          : <IconAction type="button" {...props}>{children}</IconAction>;
      }}
    />
    {mode === "sheet" && <ActionSheet {...{kind, label, title, items}} close={() => setMode(null)} />}
  </>;
}

function ActionSheet({ kind, label, title, items, close }: Pick<MenuProps, "items" | "label"> & { kind: MenuKind; title: string; close: () => void }) {
  const [branch, enter] = useState<string>();
  const parent = items.find(item => item.label === branch && item.items?.length);
  const groups = order(parent ? "branch" : kind, label, parent?.items ?? items);
  return <Dialog open title={<bdi>{parent?.label ?? title}</bdi>}
    className="admetos-dialog files-action-sheet" closeLabel="Close menu"
    onOpenChange={shown => { if (!shown) close(); }}>
    <div className="files-sheet-commands" aria-label={parent?.label ?? label}>
      {parent && <RowAction type="button" onClick={() => enter(undefined)}><SymbolIcon name="left" size={16} />Back</RowAction>}
      {groups.map(group => <div key={group.title} role="group" aria-label={group.title || undefined}>
        {group.title && groups.length > 1 && <h3>{group.title}</h3>}
        {group.items.map(item =>
          <RowAction key={item.label} type="button" data-danger={item.danger || undefined}
            aria-pressed={item.checked}
            onClick={() => {
              if (item.items?.length) return enter(item.label);
              close();
              choose(item);
            }}>
            {glyph(item)}<span dir="auto">{item.label}</span>
            {!!item.items?.length && <SymbolIcon name="right" size={16} />}
          </RowAction>)}
      </div>)}
    </div>
  </Dialog>;
}
