import { RowAction, IconAction } from "../../components/actions";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { frameOf, type MenuItem } from "../../components/data";
import { groupsFor, type MenuKind, type Option } from "./menu-model";
import { SymbolIcon } from "./symbol";
import "./file-menu.css";

type MenuProps = { label: string; items: MenuItem[]; beside?: boolean; buttonClass?: string; align?: "start" | "end"; children: ReactNode };
type Opening = { x?: number; y?: number; last: boolean; sheet: boolean };
type PopupProps = MenuProps & { button: RefObject<HTMLButtonElement | null>; position: Opening; close: (refocus: boolean) => void };

export function FileMenu(props: MenuProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [position, show] = useState<Opening | null>(null);
  const close = useCallback((refocus: boolean) => {
    const node = button.current;
    show(null);
    if (refocus && node) {
      const main = node.closest(".files-entry")?.querySelector<HTMLElement>(".files-name-cell");
      (main ?? node).focus({ preventScroll: true });
    }
  }, []);
  function open(last = false) {
    const point = button.current?.dataset.menuPoint?.split(",").map(Number);
    if (button.current) delete button.current.dataset.menuPoint;
    show({ x: point?.[0], y: point?.[1], last, sheet: matchMedia("(max-width:680px), (pointer:coarse) and (max-width:850px)").matches });
  }
  return (
    <span className="files-menu-holder">
      <RowAction
        type="button"
        ref={button}
        aria-haspopup="menu"
        aria-expanded={!!position}
        aria-label={props.label}
        title={props.label}
        tabIndex={props.beside ? -1 : undefined}
        className={props.buttonClass ?? "files-glyph files-more"}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            e.stopPropagation();
            open(e.key === "ArrowUp");
          }
        }}
        onClick={() => (position ? close(true) : open())}
      >
        {props.children}
      </RowAction>
      {position && <Popup {...props} position={position} button={button} close={close} />}
    </span>
  );
}

const focusables = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>('[role="menuitem"]'));
function Popup({ label, items, button, position, close, beside, align }: PopupProps) {
  const [parent, enter] = useState<string>();
  const active = items.find((i) => i.label === parent && i.items?.length);
  const shown = active?.items ?? items;
  const kind: MenuKind = active ? "branch" : beside ? "row" : label === "New" ? "create" : label === "Files settings" ? "settings" : "bulk";
  const groups = groupsFor(kind, shown);
  if (label === "Folder actions") {
    for (const group of groups) {
      if (group.title === "File") group.title = "Folder";
      for (const item of group.items) delete item.shortcut;
    }
  }
  const single = shown.length < 8;
  const root = useRef<HTMLDivElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const backTo = useRef<string>(""),
    type = useRef({ at: 0, text: "" });
  const { sheet } = position;
  const title = active?.label ?? (beside ? label.slice("Actions for ".length) : label === "New" ? "New in Files" : label);
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const back = () => {
    if (active) {
      backTo.current = active.label;
      enter(undefined);
    } else close(true);
  };
  useLayoutEffect(() => {
    const box = root.current;
    const anchor = button.current;
    if (!box || !anchor) return;
    const modal = dialog.current;
    const pop = !sheet && typeof box.showPopover === "function";
    if (modal && !modal.open) modal.showModal();
    if (pop && !box.matches(":popover-open")) box.showPopover();
    const place = (e?: Event) => {
      if (sheet || (e?.target instanceof Node && box.contains(e.target))) return;
      const edge = 10,
        gap = 6;
      const a = anchor.getBoundingClientRect();
      const frame = pop ? { left: 0, top: 0 } : frameOf(box);
      const { innerHeight: h, innerWidth: w } = window;
      const { width, height } = box.getBoundingClientRect();
      let x = align === "start" ? a.left : a.right - width,
        y = a.bottom + gap;
      if (position.x !== undefined && position.y !== undefined) {
        x = position.x + gap + width + edge <= w ? position.x + gap : position.x - gap - width;
        y = position.y;
      } else if (beside && a.left > width + edge + gap) {
        x = a.left - width - gap;
        y = a.top;
      } else if (y + height > h - edge && a.top - height - gap > edge) y = a.top - height - gap;
      box.style.left = Math.round(Math.max(edge, Math.min(w - width - edge, x)) - frame.left) + "px";
      box.style.top = Math.round(Math.max(edge, Math.min(h - height - edge, y)) - frame.top) + "px";
    };
    const outside = (e: Event) => {
      if (e.target instanceof Node && !box.contains(e.target) && !anchor.contains(e.target) && !modal?.contains(e.target)) close(false);
    };
    place();
    const all = focusables(box);
    const restore = all.find((el) => el.getAttribute("aria-label") === backTo.current);
    const focus = restore ?? (position.last && !active ? all.at(-1) : active ? all[1] : all[0]);
    backTo.current = "";
    box.scrollTop = 0;
    if (sheet && box.parentElement) box.parentElement.scrollTop = 0;
    focus?.focus({ preventScroll: true });
    if (restore || position.last) focus?.scrollIntoView({ block: "nearest" });
    if (!sheet) {
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("focusin", outside, true);
      window.addEventListener("resize", place);
      window.addEventListener("scroll", place, true);
    }
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      if (pop && box.matches(":popover-open")) box.hidePopover();
      modal?.close();
    };
  }, [position, active?.label, button, sheet, close, beside, align, single]);
  useEffect(() => {
    if (!root.current || !button.current) return;
    const panel = button.current.closest(".files-panel");
    const prev = panel?.getAttribute("data-files-menu");
    if (sheet) panel?.setAttribute("data-files-menu", "sheet");
    return () => {
      if (sheet && panel) {
        if (prev === null || prev === undefined) panel.removeAttribute("data-files-menu");
        else panel.setAttribute("data-files-menu", prev);
      }
    };
  }, [sheet, button]);
  function key(e: KeyboardEvent) {
    if (!root.current || e.defaultPrevented || e.nativeEvent.isComposing) return;
    const all = focusables(root.current),
      at = all.indexOf(document.activeElement as HTMLElement);
    const here = all[at];
    const to = (i: number) => {
      e.preventDefault();
      e.stopPropagation();
      const target = all[(i + all.length) % all.length];
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest" });
    };
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      back();
      return;
    }
    if (e.key === "Tab") {
      if (!sheet) close(true);
      return;
    }
    if (e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      e.stopPropagation();
      const search = button.current?.closest(".files-panel")?.querySelector<HTMLInputElement>(".files-search input");
      close(false);
      requestAnimationFrame(() => {
        search?.focus();
        search?.select();
      });
      return;
    }
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === "Home") return to(0);
    if (e.key === "End") return to(-1);
    if (e.key === "ArrowRight" && here?.getAttribute("aria-haspopup") === "menu") {
      e.preventDefault();
      here.click();
      return;
    }
    if (e.key === "ArrowLeft" && active) {
      e.preventDefault();
      back();
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") return to(at + (e.key === "ArrowRight" ? 1 : -1));
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const dir = e.key === "ArrowDown" ? 1 : -1;
      if (here) {
        const r = here.getBoundingClientRect();
        let best = Infinity,
          next = -1;
        for (let j = at + dir; j >= 0 && j < all.length; j += dir) {
          const rect = all[j]!.getBoundingClientRect();
          if (Math.abs(rect.top - r.top) < 2) continue;
          const score = Math.abs(rect.top - r.top) * 1000 + Math.abs(rect.left - r.left);
          if (score > best) break;
          next = j;
          best = score;
        }
        if (next >= 0) return to(next);
      }
      return to(dir > 0 ? 0 : -1);
    }
    if (e.key === " " && here?.tagName === "A") {
      e.preventDefault();
      here.click();
      return;
    }
    if (e.key.length !== 1 || !e.key.trim()) return;
    const now = performance.now(),
      key = e.key.toLocaleLowerCase();
    const prefix = now - type.current.at < 700 && type.current.text !== key ? type.current.text + key : key;
    type.current = { at: now, text: prefix };
    for (let i = 1; i <= all.length; i++) {
      const index = (at + i) % all.length;
      if (all[index]?.getAttribute("aria-label")?.toLocaleLowerCase().startsWith(prefix)) return to(index);
    }
  }
  function action(item: Option, i: number) {
    const attributes = {
      "aria-label": item.label,
      role: "menuitem",
      tabIndex: -1,
      className: "files-command",
      "data-danger": item.danger || undefined,
      "data-tone": item.tone,
    };
    const content = (
      <>
        <SymbolIcon name={item.symbol} size={17} />
        <span dir="auto">{item.label}</span>
        {item.items ? (
          <SymbolIcon name="right" size={14} />
        ) : item.shortcut ? (
          <kbd aria-hidden data-key={item.shortcut.replace("mod", mod)} />
        ) : null}
      </>
    );
    return item.href ? (
      <a
        {...attributes}
        key={i}
        href={item.href}
        target={item.newTab ? "_blank" : undefined}
        rel={item.newTab ? "noopener noreferrer" : undefined}
        onClick={() => close(true)}
      >
        {content}
      </a>
    ) : (
      <RowAction
        {...attributes}
        key={i}
        type="button"
        aria-haspopup={item.items ? "menu" : undefined}
        onClick={() => {
          if (item.items) {
            enter(item.label);
            return;
          }
          if (dialog.current?.open) dialog.current.close();
          close(true);
          item.onSelect?.();
        }}
      >
        {content}
      </RowAction>
    );
  }
  const body = (
    <div
      ref={root}
      role="menu"
      aria-label={active?.label ?? label}
      className="files-command-list"
      data-kind={kind}
      data-single={single || undefined}
      popover={sheet ? undefined : "manual"}
      onKeyDown={key}
    >
      {active && (
        <RowAction role="menuitem" aria-label="Back" type="button" tabIndex={-1} className="files-command files-command-back" onClick={back}>
          <SymbolIcon name="right" size={15} /> Back
        </RowAction>
      )}
      {groups.map(({ title, items }, i) => (
        <div role="group" key={i} aria-label={title || undefined} className="files-command-group">
          {title && groups.length > 1 && <p aria-hidden="true">{title}</p>}
          {items.map(action)}
        </div>
      ))}
    </div>
  );
  if (!sheet) return body;
  return (
    <dialog
      ref={dialog}
      aria-label={label}
      className="files-command-sheet"
      onClick={(e) => {
        if (e.target === dialog.current) close(true);
      }}
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
    >
      <div className="files-command-sheet-body">
        <div className="files-command-heading">
          <strong dir="auto">{title}</strong>
          <IconAction type="button" className="files-glyph" aria-label="Close menu" onClick={() => close(true)}>
            <SymbolIcon name="close" size={18} />
          </IconAction>
        </div>
        {body}
      </div>
    </dialog>
  );
}
