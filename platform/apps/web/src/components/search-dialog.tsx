import { useEffect, useRef, useState } from "react";
import { Bot, ChevronRight, Search, X } from "lucide-react";
import { useNavigate } from "react-router";
import type { WorkspaceAgent } from "../client/types";
import type { Destination } from "../shell";

export function SearchDialog({ open, onClose, places, agents }: {
  open: boolean; onClose: () => void; places: Destination[]; agents: WorkspaceAgent[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [at, highlight] = useState(0);
  const term = q.trim().toLowerCase();
  const items = [
    ...places,
    ...agents.map(a => ({ label: a.name, to: "/agents/" + encodeURIComponent(a.id), icon: Bot })),
  ].filter(item => item.label.toLowerCase().includes(term));
  if (term.length > 1) {
    items.push({ label: "Search activity for “" + q.trim() + "”", to: "/work?q=" + encodeURIComponent(q.trim()), icon: Search });
  }
  useEffect(() => {
    const dialog = ref.current;
    if (open && dialog && !dialog.open) {
      setQ(""); highlight(0); dialog.showModal(); input.current?.focus();
    }
    if (!open) dialog?.close();
  }, [open]);
  function go(where: number) {
    const item = items[where];
    if (!item) return;
    onClose(); navigate(item.to);
  }
  function move(delta: number) {
    if (!items.length) return;
    const index = (at + delta + items.length) % items.length;
    highlight(index);
    document.getElementById("destination-" + index)?.scrollIntoView({ block: "nearest" });
  }
  return <dialog className="workspace-search" ref={ref} onClose={onClose} aria-label="Search workspace"
    onClick={e => e.target === ref.current && onClose()}>
    <div>
      <div className="workspace-search-input"><Search size={19}/>
        <input ref={input} type="text" role="combobox" aria-label="Search pages, agents and activity"
          aria-expanded={open} aria-controls="destinations" aria-activedescendant={items[at] ? "destination-" + at : undefined}
          placeholder="Search pages, agents and activity" value={q} onChange={e => { setQ(e.target.value); highlight(0); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
            if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
            if (event.key === "Enter") { event.preventDefault(); go(at); }
          }}/>
        <button type="button" className="orbit-button" data-variant="ghost" data-icon data-size="sm" onClick={onClose} aria-label="Close search"><X/></button>
      </div>
      <div role="listbox" id="destinations" aria-label="Destinations">
        {items.map(({ label, to, icon: Icon }, index) =>
          <button type="button" id={"destination-" + index} role="option" aria-selected={at === index}
            key={to} onMouseMove={() => highlight(index)} onClick={() => go(index)}>
            <Icon size={17}/><span>{label}</span><ChevronRight size={15}/>
          </button>)}
        {!items.length && <p role="status">No matching destinations</p>}
      </div>
    </div>
  </dialog>;
}
