import { RowAction } from "./actions";
import { Loading, Skeleton } from "../../.apollo/build/controls";
// Grouped lists: the one way a page lists things. Ported from Podium's apps/web/src/components/group-list.tsx (our
// own code). Groups sit under 36px sticky headers (a chevron that folds them, the title, a count, and an add and a
// hide control that appear on hover); rows are 40px, title first, meta as outlined pills, a value on the right.
// Folded and hidden groups last the visit: Admetos keeps nothing in browser storage but the theme.
// Adapted from yoji (Apache-2.0); see THIRD_PARTY_NOTICES.md.
import { type ReactNode, useCallback, useState } from "react";
import { Link } from "react-router";
import { Plus, ChevronDown, X } from "@orbit/core/icons";
import { cx } from "./ui";

/** Folded and hidden groups for one list, for this visit (Admetos keeps nothing in browser storage but the theme). */
export function useGroupState() {
  const [folded, setFolded] = useState(() => new Set<string>());
  const [hidden, setHidden] = useState(() => new Set<string>());
  const toggle = useCallback(
    (id: string) =>
      setFolded((s) => {
        const n = new Set(s);
        if (!n.delete(id)) n.add(id);
        return n;
      }),
    [],
  );
  const hide = useCallback(
    (id: string, on: boolean) =>
      setHidden((s) => {
        const n = new Set(s);
        if (on) n.add(id);
        else n.delete(id);
        return n;
      }),
    [],
  );
  return { folded, hidden, toggle, hide };
}

type GroupState = ReturnType<typeof useGroupState>;

/** The list: groups stop at an 1100px line, so values stay near their titles. Hidden groups wait in a tray at the end. */
export function GroupList({ state, hiddenLabels, children, className }: { state?: GroupState; hiddenLabels?: Record<string, string>; children: ReactNode; className?: string }) {
  const tray = state ? [...state.hidden].filter((id) => hiddenLabels?.[id]) : [];
  return (
    <div className={cx("max-w-275 pb-12 pt-2.5", className)}>
      {children}
      {tray.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-6 pb-6 pt-3.5 text-xs text-faint max-[980px]:px-4">
          <span className="mr-1">Hidden</span>
          {tray.map((id) => (
            <RowAction key={id} type="button" onClick={() => state?.hide(id, false)} className="press inline-flex h-6.5 items-center rounded-lg border border-border px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground" aria-label={`Show ${hiddenLabels?.[id]}`}>
              {hiddenLabels?.[id]}
            </RowAction>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * One group. The header's button is the fold toggle (`aria-expanded`); the count follows the title. Without rows the
 * group shows its one-line `empty`, or nothing at all when there is no `empty` to say.
 */
export function Group({
  id,
  title,
  count,
  state,
  onAdd,
  addLabel,
  note,
  empty,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  state?: GroupState;
  onAdd?: () => void;
  addLabel?: string;
  note?: ReactNode;
  empty?: ReactNode;
  children?: ReactNode;
}) {
  const has = Array.isArray(children) ? children.some(Boolean) : !!children;
  if (state?.hidden.has(id)) return null;
  if (!has && !empty) return null;
  const folded = !!state?.folded.has(id);
  const bodyId = `group-${id}`;
  return (
    <section className={cx("mt-1.5 first:mt-0", folded && "group-folded")}>
      <div className="group/gh sticky top-0 z-10 flex h-9 items-center gap-1 bg-background pl-6 pr-3.5 max-[980px]:pl-4">
        <h2 className="min-w-0">
          <RowAction type="button" onClick={() => state?.toggle(id)} aria-expanded={!folded} aria-controls={bodyId} className="press -ml-4 flex h-7 min-w-0 items-center gap-1.5 rounded-lg pr-1.5 text-[13px] font-medium text-foreground" disabled={!state}>
            <ChevronDown className={cx("group-chevron size-3 shrink-0 text-faint", !state && "invisible")} />
            <span className="truncate">{title}</span>
            {count !== undefined && <span className="tabular text-xs font-normal text-faint">{count}</span>}
          </RowAction>
        </h2>
        {onAdd && (
          <RowAction type="button" onClick={onAdd} className="press flex size-6 shrink-0 items-center justify-center rounded-lg text-faint opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/gh:opacity-100 [@media(hover:none)]:opacity-100" aria-label={addLabel} title={addLabel}>
            <Plus className="size-3.5" />
          </RowAction>
        )}
        <span className="ml-auto flex min-w-0 items-center gap-1">
          {note && <span className="truncate text-xs text-faint">{note}</span>}
          {state && (
            <RowAction type="button" onClick={() => state.hide(id, true)} className="press flex size-6 shrink-0 items-center justify-center rounded-lg text-faint opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover/gh:opacity-100" aria-label={`Hide ${title}`} title={`Hide ${title}`}>
              <X className="size-3.5" />
            </RowAction>
          )}
        </span>
      </div>
      <div className="group-rows" id={bodyId}>
        <div inert={folded}>{has ? children : <div className="px-6 py-7 text-[13px] text-faint max-[980px]:px-4">{empty}</div>}</div>
      </div>
    </section>
  );
}

/**
 * One row: a leading mark, the title, meta pills, and a value or actions on the right. 40px; on phones the pills drop
 * under the title. With `to` or `onClick` the title is a link or button stretched over the whole row, so actions in
 * `right` stay real buttons beside it.
 */
export function GroupRow({
  lead,
  title,
  meta,
  right,
  to,
  onClick,
  label,
  tone,
}: {
  lead?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  right?: ReactNode;
  to?: string;
  onClick?: () => void;
  label?: string;
  tone?: "error";
}) {
  const stretch = "text-left outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent";
  const text = cx("min-w-0 max-w-full truncate text-[13px]", tone === "error" ? "text-destructive" : "text-foreground");
  return (
    <div className="group/row relative flex min-h-10 w-full items-center gap-3 px-6 py-1.5 transition-colors duration-(--orbit-duration-fast) hover:bg-row-hover max-[980px]:px-4 [@media(pointer:coarse)]:min-h-11">
      {lead && <span className="flex w-5 shrink-0 justify-center text-muted-foreground [&_svg]:size-4">{lead}</span>}
      <span className="flex min-w-0 flex-1 items-center gap-x-3 gap-y-1 max-sm:flex-col max-sm:items-start">
        {to ? (
          <Link to={to} className={cx(text, stretch)} aria-label={label}>
            {title}
          </Link>
        ) : onClick ? (
          <RowAction type="button" onClick={onClick} className={cx(text, stretch)} aria-label={label}>
            {title}
          </RowAction>
        ) : (
          <span className={text}>{title}</span>
        )}
        {meta && <span className="flex min-w-0 max-w-full shrink items-center gap-1.5 overflow-hidden">{meta}</span>}
      </span>
      {right && <span className="pointer-events-none relative z-10 flex shrink-0 items-center gap-2 [&_a]:pointer-events-auto [&_button]:pointer-events-auto">{right}</span>}
    </div>
  );
}

/** A meta pill: 22px, outlined, 12px. `tone` colours the text and its icon for a state that matters (late, live). */
export function MetaPill({ icon, children, tone }: { icon?: ReactNode; children: ReactNode; tone?: "live" | "warn" | "late" }) {
  return (
    <span
      className={cx(
        "inline-flex h-5.5 max-w-full min-w-0 items-center gap-1.25 rounded-full border border-border px-2 text-xs whitespace-nowrap",
        "[&_svg]:size-3 [&_svg]:shrink-0",
        tone === "live" ? "text-floor" : tone === "warn" ? "text-queued" : tone === "late" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

/** Loading: rows in the real row geometry, bars shimmering. */
export function GroupSkeleton({ rows = 3, title = true, label = "Loading" }: { rows?: number; title?: boolean; label?: string }) {
  return (
    <Loading label={label} className="mt-1.5">
      {title && (
        <div className="flex h-9 items-center pl-6 max-[980px]:pl-4">
          <Skeleton width={96} height={10} />
        </div>
      )}
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex h-10 items-center gap-3 px-6 max-[980px]:px-4">
          <Skeleton width={16} height={16} radius={5} />
          <Skeleton width={`${38 - (i % 4) * 7}%`} height={10} />
          <Skeleton width={48} height={10} className="ml-auto" />
        </div>
      ))}
    </Loading>
  );
}
