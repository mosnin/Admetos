// Search from anywhere (Cmd K or Ctrl K): pages, agents, and a search across work. Ported from Podium's
// SearchDialog (pages/Shell.tsx there, our own code). Arrow keys move, Enter opens, Escape closes.
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { Agent } from "../client/types";
import { Orb } from "./agent";
import { type Icon, Search } from "./icons";
import { cx } from "./ui";

export interface Place {
  to: string;
  label: string;
  icon: Icon;
}

interface Item {
  key: string;
  label: string;
  hint: string;
  lead: ReactNode;
  go: () => void;
}

export function SearchDialog({ open, onClose, places, agents }: { open: boolean; onClose: () => void; places: Place[]; agents: Agent[] }) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setQ("");
      setAt(0);
      d.showModal();
      requestAnimationFrame(() => input.current?.focus());
    }
    if (!open && d.open) d.close();
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const t = q.trim().toLowerCase();
    const all: Item[] = [
      ...places.map((p) => ({ key: p.to, label: p.label, hint: "Page", lead: <p.icon size={16} />, go: () => p.to.startsWith("/dashboard/") ? window.location.assign(p.to) : nav(p.to) })),
      ...agents.map((a) => ({ key: a.id, label: a.name, hint: `Agent in ${a.home.label}`, lead: <Orb agent={a} size={16} />, go: () => nav(`/agents/${encodeURIComponent(a.id)}`) })),
    ];
    const found = t ? all.filter((i) => i.label.toLowerCase().includes(t)) : all.slice(0, 12);
    if (t.length >= 2) found.push({ key: "q", label: `Search work for "${q.trim()}"`, hint: "Work", lead: <Search size={16} />, go: () => nav(`/work?q=${encodeURIComponent(q.trim())}`) });
    return found;
  }, [q, places, agents, nav]);

  const pick = (i: Item | undefined) => {
    if (!i) return;
    onClose();
    i.go();
  };

  return (
    <dialog ref={ref} onClose={onClose} onClick={(e) => e.target === e.currentTarget && onClose()} aria-label="Search" className="t-modal mx-auto mt-[12vh] w-[min(560px,calc(100vw-16px))] overflow-hidden rounded-2xl bg-card p-0 text-foreground shadow-modal">
      {open ? (
        <>
          <div className="flex items-center gap-2.5 border-b border-border px-4">
            <Search size={18} className="shrink-0 text-faint" />
            <input
              ref={input}
              autoFocus
              value={q}
              onChange={(e) => (setQ(e.target.value), setAt(0))}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") (e.preventDefault(), setAt((n) => Math.min(n + 1, items.length - 1)));
                if (e.key === "ArrowUp") (e.preventDefault(), setAt((n) => Math.max(n - 1, 0)));
                if (e.key === "Enter") (e.preventDefault(), pick(items[at]));
              }}
              role="combobox"
              aria-expanded
              aria-controls="search-results"
              aria-activedescendant={items[at] ? `sr-${items[at].key}` : undefined}
              aria-label="Search pages, agents and work"
              placeholder="Search pages, agents and work"
              className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
            />
            <kbd className="rounded-lg bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">esc</kbd>
          </div>
          <ul id="search-results" role="listbox" className="max-h-[50vh] overflow-y-auto p-1.5">
            {items.map((it, i) => (
              <li key={it.key} id={`sr-${it.key}`} role="option" aria-selected={i === at}>
                <button type="button" onMouseEnter={() => setAt(i)} onClick={() => pick(it)} className={cx("press flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-[13px]", i === at && "bg-muted")}>
                  <span className="flex w-5 justify-center text-muted-foreground">{it.lead}</span>
                  <span className="truncate font-medium">{it.label}</span>
                  <span className="ml-auto shrink-0 truncate text-xs text-faint">{it.hint}</span>
                </button>
              </li>
            ))}
            {items.length === 0 ? <li className="px-3 py-8 text-center text-sm text-faint">Nothing matches "{q}".</li> : null}
          </ul>
        </>
      ) : null}
    </dialog>
  );
}
