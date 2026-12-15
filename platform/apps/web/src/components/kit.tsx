// The dashboard pieces every screen builds from: a section surface, a stat tile, a ticked meter, a status
// chip, tabs that carry counts, a search field, a row menu and pagination. Screens compose these and never
// restyle them by hand, so a table on Home and a table in Governance are the same table.
// Anatomy follows the owner's chosen reference (a sectioned card, an "up next" strip and a dense table with
// tabs, filters, chips, inline meters, row menus and pagination), rebuilt in Admetos tokens.
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { LiveWork } from "../client/types";
import { ChevronDown, ChevronLeft, ChevronRight, CheckCircle, Clock, ErrorCircle, Hourglass, type Icon, More, Play, Search, Stopped } from "./icons";
import { LiveNumber } from "./live-number";
import { PageHeader } from "./page";
import { useCrumb } from "./ui";

/** A section of a page: one outlined surface with a heading row (title, a quiet count line, actions). */
export function Section({ title, meta, actions, children, flush, className = "", id }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean; className?: string; id?: string }) {
  const h = useId();
  return (
    <section className={`surf rounded-xl ${className}`} aria-labelledby={h} id={id}>
      <div className="surf-h">
        <div className="min-w-0">
          <h2 id={h} className="surf-t">
            {title}
          </h2>
          {meta ? <div className="surf-m">{meta}</div> : null}
        </div>
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </div>
      <div className={flush ? "" : "surf-b"}>{children}</div>
    </section>
  );
}

/**
 * A page's header: Podium's 52px view header, drawn above the card's scroll (components/page.tsx). `back` is the
 * way up, shown before the title; `sub` is one quiet line beside it; the actions sit at the right end.
 */
export function PageHead({ title, sub, actions, crumb, back }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; crumb?: string; back?: ReactNode }) {
  useCrumb(crumb ?? (typeof title === "string" ? title : null));
  return (
    <PageHeader title={title} subtitle={typeof sub === "string" && !sub.trim() ? undefined : sub} lead={back ? <><span className="ph-back shrink-0">{back}</span><span className="shrink-0 text-faint" aria-hidden>/</span></> : undefined}>
      {actions}
    </PageHeader>
  );
}

/** A KPI tile: label, a value that rolls when it changes, an optional meter, and one line of context. */
export function StatTile({ icon: I, label, value, meter, foot, tone, href }: { icon: Icon; label: string; value: ReactNode; meter?: ReactNode; foot?: ReactNode; tone?: "attention" | "danger"; href?: string }) {
  const body = (
    <>
      <div className="st-l">
        <I size={16} className="text-faint" />
        <span className="truncate">{label}</span>
      </div>
      <div className="st-v tabular" data-tone={tone}>
        {value}
      </div>
      {meter ? <div className="st-meter">{meter}</div> : null}
      {foot ? <div className="st-f">{foot}</div> : null}
    </>
  );
  return href ? (
    <a href={href} className="st rounded-xl press-soft">
      {body}
    </a>
  ) : (
    <div className="st rounded-xl">{body}</div>
  );
}

/** A meter drawn as ticks, filled up to `value` of `max`. Over the max, the overflow ticks turn danger. */
export function TickMeter({ value, max, ticks = 24, label, tone }: { value: number; max: number; ticks?: number; label: string; tone?: "accent" | "ink" | "success" | "warning" | "danger" }) {
  const share = max > 0 ? value / max : 0;
  const lit = Math.min(ticks, Math.round(Math.min(1, share) * ticks));
  const over = share > 1;
  return (
    <span className="tm" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.round(value * 100) / 100} data-tone={over ? "danger" : tone}>
      {Array.from({ length: ticks }, (_, i) => (
        <i key={i} data-on={i < lit ? "" : undefined} />
      ))}
    </span>
  );
}

/** Weekly bars, oldest first, 0..1; a missing week is an empty slot, never a zero. */
export function Sparkbars({ values, label }: { values: (number | null)[]; label: string }) {
  return (
    <span className="sb" role="img" aria-label={label}>
      {values.map((v, i) => (
        <i key={i} style={{ height: v === null ? undefined : `${Math.max(12, Math.round(v * 100))}%` }} data-empty={v === null ? "" : undefined} data-last={i === values.length - 1 ? "" : undefined} />
      ))}
    </span>
  );
}

const STATE: Record<LiveWork["state"], { word: string; icon: Icon; tone: "accent" | "warning" | "success" | "danger" | "neutral" }> = {
  running: { word: "Running", icon: Play, tone: "accent" },
  waiting: { word: "Waiting on you", icon: Hourglass, tone: "warning" },
  queued: { word: "Queued", icon: Clock, tone: "neutral" },
  succeeded: { word: "Done", icon: CheckCircle, tone: "success" },
  failed: { word: "Failed", icon: ErrorCircle, tone: "danger" },
  canceled: { word: "Canceled", icon: Stopped, tone: "neutral" },
};
export const stateWord = (s: LiveWork["state"]) => STATE[s].word;

/** A state as a word with a glyph on a tint: never colour alone, never a dot. */
export function StatusChip({ state }: { state: LiveWork["state"] }) {
  const s = STATE[state];
  return <Chip tone={s.tone} icon={s.icon}>{s.word}</Chip>;
}

export function Chip({ children, tone = "neutral", icon: I }: { children: ReactNode; tone?: "accent" | "warning" | "success" | "danger" | "neutral"; icon?: Icon }) {
  return (
    <span className="chip rounded-lg" data-tone={tone}>
      {I ? <I size={12} /> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** Tabs that carry counts. One tab stop; the arrows move within it (STANDARD section 9). */
export function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; count?: number }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="tabs rounded-lg">
      {options.map((o, i) => (
        <button
          key={o.value}
          role="tab"
          type="button"
          aria-selected={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (!d) return;
            const n = (i + d + options.length) % options.length;
            onChange(options[n]!.value);
            (e.currentTarget.parentElement?.children[n] as HTMLElement | undefined)?.focus();
          }}
          onClick={() => onChange(o.value)}
          className="tab rounded-lg"
        >
          {o.label}
          {o.count !== undefined ? (
            <span className="tab-n tabular">
              <LiveNumber value={o.count} />
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export function SearchField({ value, onChange, label, placeholder, className = "" }: { value: string; onChange: (v: string) => void; label: string; placeholder?: string; className?: string }) {
  return (
    <label className={`field rounded-lg ${className}`}>
      <Search size={16} className="shrink-0 text-faint" />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} placeholder={placeholder ?? label} />
    </label>
  );
}

export interface MenuItem {
  label: string;
  href?: string;
  onSelect?: () => void;
  danger?: boolean;
  checked?: boolean;
  /** The rarer actions behind one item ("More"): choosing it shows these in place of the menu. */
  items?: MenuItem[];
  /** Draw a rule above this item, to start a new group. */
  separator?: boolean;
}

/** Where a fixed element's coordinates start: the viewport, or the nearest ancestor that contains fixed elements. */
function frameOf(el: HTMLElement): { top: number; left: number } {
  for (let a = el.parentElement; a; a = a.parentElement) {
    const c = getComputedStyle(a);
    if (c.transform !== "none" || c.filter !== "none" || c.perspective !== "none" || c.backdropFilter !== "none" || /paint|layout|strict|content/.test(c.contain)) {
      const r = a.getBoundingClientRect();
      return { top: r.top, left: r.left };
    }
  }
  return { top: 0, left: 0 };
}

/** Room kept between a menu and the edge of the viewport, and between a menu and its trigger. */
const MENU_EDGE = 8;
const MENU_GAP = 6;

/**
 * A menu anchored to its trigger: opens from it, closes on Escape and outside click, returns focus. It is placed in
 * the viewport rather than in its container, so a sheet or a scrolling list never cuts it off: it opens upward when
 * there is more room above, is held inside the viewport sideways, and scrolls within itself when even the larger
 * side is too short, so every item can be reached.
 */
export function Menu({ trigger, items, label, align = "end", beside = false }: { trigger: (p: { open: boolean; toggle: () => void; ref: React.Ref<HTMLButtonElement> }) => ReactNode; items: MenuItem[]; label: string; align?: "start" | "end"; beside?: boolean }) {
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<MenuItem | null>(null);
  const [up, setUp] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const shown = sub?.items ?? items;
  useEffect(() => {
    if (!open) {
      setSub(null);
      setUp(false);
      return;
    }
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e instanceof PointerEvent && (box.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node))) return;
      setOpen(false);
      if (e instanceof KeyboardEvent) {
        // Escape closes the menu alone, not a sheet the menu sits in (a dialog cancels on the same key).
        e.preventDefault();
        btn.current?.focus();
      }
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", close);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (!open || !box.current || !btn.current) return;
    // Measured from the trigger, so a menu that grows (its "More" list) is placed again from the same point.
    const place = (e?: Event) => {
      const el = box.current;
      if (e?.target instanceof Node && el?.contains(e.target)) return;
      const anchor = btn.current?.getBoundingClientRect();
      if (!el || !anchor) return;
      el.style.maxHeight = "";
      const height = el.scrollHeight;
      const width = el.offsetWidth;
      // Beside its trigger (a row's menu): it opens to the left of the column of row buttons, level with the row, so
      // it never covers the next rows' buttons. Where there is no room on the left it opens below, as any menu does.
      const sideLeft = anchor.left - MENU_GAP - width;
      if (beside && sideLeft >= MENU_EDGE) {
        const frame = frameOf(el);
        const room = window.innerHeight - 2 * MENU_EDGE;
        const top = Math.max(MENU_EDGE, Math.min(anchor.top, window.innerHeight - MENU_EDGE - Math.min(height, room)));
        el.style.maxHeight = height > room ? `${room}px` : "";
        el.style.top = `${top - frame.top}px`;
        el.style.left = `${sideLeft - frame.left}px`;
        setUp(false);
        return;
      }
      const below = window.innerHeight - anchor.bottom - MENU_GAP - MENU_EDGE;
      const above = anchor.top - MENU_GAP - MENU_EDGE;
      const opensUp = height > below && above > below;
      const room = Math.max(0, opensUp ? above : below);
      const shown = Math.min(height, room);
      const left = Math.min(Math.max(MENU_EDGE, align === "end" ? anchor.right - width : anchor.left), window.innerWidth - MENU_EDGE - width);
      const top = opensUp ? anchor.top - MENU_GAP - shown : anchor.bottom + MENU_GAP;
      // An ancestor that is a containing block for fixed elements (a transform, a filter) moves the frame of reference.
      const frame = frameOf(el);
      el.style.maxHeight = height > room ? `${room}px` : "";
      el.style.top = `${top - frame.top}px`;
      el.style.left = `${left - frame.left}px`;
      setUp(opensUp);
    };
    place();
    (box.current.querySelector("[role=menuitem], [role=menuitemradio]") as HTMLElement | null)?.focus({ preventScroll: true });
    // The trigger moves when what holds it scrolls or the viewport changes: the menu follows it.
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open, sub, align]);
  return (
    <span className="relative inline-flex min-w-0">
      {trigger({ open, toggle: () => setOpen((o) => !o), ref: btn })}
      {open ? (
        <div
          ref={box}
          role="menu"
          aria-label={sub ? sub.label : label}
          className="menu t-pop rounded-xl"
          data-align={align}
          data-up={up || undefined}
          style={{ ["--origin" as string]: `${up ? "bottom" : "top"} ${align === "end" ? "right" : "left"}` }}
          onKeyDown={(e) => {
            // Arrows walk the items (wrapping), Home and End jump; Right opens a sub-list, Left goes back.
            const all = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem], [role=menuitemradio]") ?? [])];
            const at = all.indexOf(document.activeElement as HTMLElement);
            const to = (i: number) => {
              e.preventDefault();
              all[(i + all.length) % all.length]?.focus();
            };
            if (e.key === "ArrowDown") to(at + 1);
            else if (e.key === "ArrowUp") to(at < 0 ? -1 : at - 1);
            else if (e.key === "Home") to(0);
            else if (e.key === "End") to(-1);
            else if (e.key === "ArrowLeft" && sub) {
              e.preventDefault();
              setSub(null);
            } else if (e.key === "ArrowRight" && at >= 0 && all[at]!.getAttribute("aria-haspopup")) {
              e.preventDefault();
              all[at]!.click();
            }
          }}
        >
          {sub ? (
            <button type="button" role="menuitem" className="menu-i hit rounded-lg text-muted-foreground" onClick={() => setSub(null)}>
              <ChevronLeft size={14} />
              Back
            </button>
          ) : null}
          {shown.map((it) => {
            const role = it.checked === undefined ? "menuitem" : "menuitemradio";
            const cls = `menu-i hit rounded-lg${it.danger ? " text-destructive" : ""}`;
            const rule = it.separator ? <div key={`${it.label}-rule`} role="separator" className="menu-sep" /> : null;
            const item = it.href ? (
              <a key={it.label} role={role} aria-checked={it.checked} className={cls} href={it.href} onClick={() => setOpen(false)}>
                {it.label}
              </a>
            ) : (
              <button
                key={it.label}
                role={role}
                aria-checked={it.checked}
                aria-haspopup={it.items ? "menu" : undefined}
                type="button"
                className={cls}
                onClick={() => {
                  if (it.items) return setSub(it);
                  setOpen(false);
                  it.onSelect?.();
                  btn.current?.focus();
                }}
              >
                {it.label}
                {it.checked ? <span className="ml-auto text-faint">Selected</span> : null}
                {it.items ? <ChevronRight size={14} className="ml-auto text-faint" /> : null}
              </button>
            );
            return rule ? [rule, item] : item;
          })}
        </div>
      ) : null}
    </span>
  );
}

/** The row's own menu: one quiet button at the end of a table row. */
export function RowMenu({ items, label }: { items: MenuItem[]; label: string }) {
  return (
    <Menu
      label={label}
      items={items}
      beside
      trigger={({ open, toggle, ref }) => (
        <button ref={ref} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={toggle} className="press hit grid size-7 shrink-0 place-items-center rounded-lg text-faint hover:bg-[var(--section)] hover:text-foreground">
          <More size={16} />
        </button>
      )}
    />
  );
}

/** Pagination: the page you are on of how many, and two arrows. The strip never changes width. */
export function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (n: number) => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <span className="t-meta tabular whitespace-nowrap text-faint">
        Page {page} of {Math.max(1, pages)}
      </span>
      <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)} className="press hit pg rounded-lg">
        <ChevronLeft size={16} />
      </button>
      <button type="button" aria-label="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)} className="press hit pg rounded-lg">
        <ChevronRight size={16} />
      </button>
    </div>
  );
}

/** One column of a DataTable. Widths sit on the header; `hide` drops it below a width, `phone` places it in
 *  the two-line phone row (title and end on the first line, meta and meta-end on the second). */
export interface Column<T> {
  key: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  width?: string;
  align?: "end";
  hide?: "lg" | "md";
  phone?: "title" | "end" | "meta" | "meta-end" | "menu" | "hide";
  strong?: boolean;
}

/** What a row may carry besides its cells: keys, dragging and dropping, and data attributes for its state. */
export type RowProps = React.HTMLAttributes<HTMLTableRowElement> & { draggable?: boolean } & { [data: `data-${string}`]: string | boolean | undefined };

/** The one table: fixed layout, quiet header, 52px rows, and a phone layout that turns rows into two lines. */
export function DataTable<T>({ columns, rows, rowKey, label, rowState, rowProps, lead }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; label: string; rowState?: (row: T) => string | undefined; rowProps?: (row: T) => RowProps; lead?: number }) {
  return (
    <table className="dt" aria-label={label} style={lead === undefined ? undefined : ({ "--dt-lead": `${lead}px` } as React.CSSProperties)}>
      <thead>
        <tr>
          {columns.map((c) => (
            <th key={c.key} scope="col" style={c.width ? { width: c.width } : undefined} className={c.align === "end" ? "num" : undefined} data-hide={c.hide} data-phone={c.phone}>
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)} data-state={rowState?.(row)} {...rowProps?.(row)}>
            {columns.map((c) => (
              <td key={c.key} className={`${c.align === "end" ? "num tabular" : ""}${c.strong ? " strong" : ""}`} data-hide={c.hide} data-phone={c.phone ?? "hide"}>
                {c.cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A listing's state: tabs with counts, a search over each row's text, and pages. Filters that are not tabs
 *  (a date range, an owner) narrow `items` before they get here, so the counts always agree with the rows. */
export function useListing<T, K extends string>(items: T[], opts: { tabs: Record<K, (x: T) => boolean>; initial: K; text: (x: T) => string; size?: number }) {
  const size = opts.size ?? 10;
  const [tab, setTabRaw] = useState<K>(opts.initial);
  const [q, setQRaw] = useState("");
  const [page, setPage] = useState(1);
  const { text, tabs } = opts;
  const needle = q.trim().toLowerCase();
  const matched = needle ? items.filter((x) => text(x).toLowerCase().includes(needle)) : items;
  const rows = matched.filter(tabs[tab]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, pages);
  return {
    tab,
    setTab: (t: K) => {
      setTabRaw(t);
      setPage(1);
    },
    q,
    setQ: (v: string) => {
      setQRaw(v);
      setPage(1);
    },
    count: (t: K) => matched.filter(tabs[t]).length,
    rows,
    shown: rows.slice((at - 1) * size, at * size),
    page: at,
    pages,
    setPage,
    reset: () => setPage(1),
  };
}

/** A filter that is a choice: the button says what is chosen, the menu offers the rest. */
export function FilterMenu<T extends string | number>({ label, value, options, onChange, icon: I }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; icon?: Icon }) {
  const chosen = options.find((o) => o.value === value) ?? options[0]!;
  return (
    <Menu
      label={label}
      items={options.map((o) => ({ label: o.label, checked: o.value === value, onSelect: () => onChange(o.value) }))}
      trigger={({ open, toggle, ref }) => (
        <button ref={ref} type="button" className="btn btn-secondary press rounded-lg" aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${chosen.label}`} onClick={toggle}>
          {I ? <I size={16} className="text-faint" /> : null}
          <span className="truncate">{chosen.label}</span>
          <ChevronDown size={14} className="text-faint" />
        </button>
      )}
    />
  );
}

/** The listing's footer: what is shown of how many, one more fact, and the pager. */
export function TableFoot({ shown, total, note, page, pages, onPage }: { shown: number; total: number; note?: ReactNode; page: number; pages: number; onPage: (n: number) => void }) {
  return (
    <div className="tfoot">
      <span className="t-meta tabular text-faint">
        {shown} of {total}
        {note ? <span className="max-sm:hidden"> · {note}</span> : null}
      </span>
      <Pager page={page} pages={pages} onPage={onPage} />
    </div>
  );
}

/** A record's facts in a detail view: a label column and a value column, one row each. */
/** A detail's facts. `flush` drops the side padding where the surface already gives it (a sheet's body). */
export function Facts({ rows, flush }: { rows: [label: string, value: ReactNode][]; flush?: boolean }) {
  return (
    <dl className="facts" style={flush ? { paddingInline: 0 } : undefined}>
      {rows.map(([k, v]) => (
        <div key={k} className="facts-r">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
