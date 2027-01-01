import { useEffect, useRef, useState } from "react";
import { Activity, Blocks, Bot, ChevronRight, FolderSearch, LayoutGrid, ListChecks, Search, SlidersHorizontal, X } from "lucide-react";
import { useNavigate } from "react-router";
import type { WorkspaceAgent } from "../client/types";
import type { Destination } from "../shell";
import labels from "../../../../packages/site-kit/tool-labels.json" with { type: "json" };
import tasks from "../../../../integrations/mcp/workflows.lock.json" with { type: "json" };
import ecosystem from "../../../../packages/site-kit/ecosystem.json" with { type: "json" };
import actions from "../products/titles.json" with { type: "json" };
import { hosts } from "../apollo/clients";
import { appName } from "../lib/format";
import { useShell } from "../lib/shell-context";

type Result = Destination & { detail?: string };
const titles = new Map(Object.entries(actions));
const names = new Map([...ecosystem.brands.filter(b => b.id !== "admetos" && b.domain),
  ...ecosystem.workspaceApps].map(a => [a.id, a.name]));
const catalog = tasks.map(task => ({
  label: task.title, icon: ListChecks, detail: task.question,
  to: "/mcp?view=tasks&task=" + encodeURIComponent(task.id),
  keywords: task.products.map(p => p.app).join(" "),
}));
const tools = Object.entries(labels).map(([key, label]) => {
  const app = key.split("_")[0]!;
  return { label, icon: SlidersHorizontal, keywords: key.replaceAll("_", " ") + " " + key,
    to: "/mcp?view=tools&app=" + encodeURIComponent(app) + "&tool=" + encodeURIComponent(key),
    detail: (names.get(app) || app) + " · View tool" };
});

export function SearchDialog({ open, onClose, places, agents }: {
  open: boolean; onClose: () => void; places: Destination[]; agents: WorkspaceAgent[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [at, highlight] = useState(0);
  const { setup } = useShell();
  const term = q.trim().toLowerCase();
  const words = term.split(/\s+/);
  const match = ({ label, detail, keywords }: Result & { keywords?: string }) => {
    const text = [label, detail, keywords].join(" ").toLowerCase();
    return words.every(word => text.includes(word));
  };
  const items: Result[] = places.filter(match);
  if (term) {
    const live = new Set(setup?.products || []);
    const apps = new Map(names);
    for (const app of setup?.available ?? []) apps.set(app.id, app.name);
    for (const id of live) if (!apps.has(id)) apps.set(id, appName(id));
    items.push(...agents.map(a => ({
      label: a.name, to: "/agents/" + encodeURIComponent(a.id), icon: Bot, detail: "Workspace agent",
    })).filter(match));
    items.push(...hosts.map(h => ({ label: "Set up " + h.title, detail: h.kind, icon: Blocks,
      to: "/mcp?client=" + h.id, keywords: "assistant connect " + h.id,
    })).filter(match));
    items.push(...Array.from(apps, ([id, label]) => ({
      label, detail: [live.has(id) ? "Installed app" : "App directory", titles.get(id)].filter(Boolean).join(" · "), icon: LayoutGrid,
      to: "/apps?app=" + encodeURIComponent(id),
    })).filter(match));
    items.push(...catalog.filter(match));
  }
  if (term.length > 1) {
    // Choosing a result only opens the reviewed tool. Nothing executes in search.
    items.push(...tools.filter(match).slice(0, 7));
    const query = encodeURIComponent(q.trim());
    if (setup?.driveEnabled !== false) items.push({ label: "Search Drive for “" + q.trim() + "”", to: "/drive?q=" + query, icon: FolderSearch });
    items.push({ label: "Search activity for “" + q.trim() + "”", to: "/work?q=" + query, icon: Activity });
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
        <input ref={input} type="text" role="combobox" aria-label="Search apps, tasks, agents and tools" maxLength={160} autoComplete="off" spellCheck={false}
          aria-expanded={open} aria-controls="destinations" aria-activedescendant={items[at] ? "destination-" + at : undefined}
          placeholder="Search apps, tasks and tools" value={q} onChange={e => { setQ(e.target.value); highlight(0); document.getElementById("destinations")?.scrollTo(0, 0); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
            if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
            if (event.key === "Enter") { event.preventDefault(); go(at); }
          }}/>
        <button type="button" className="orbit-button" data-variant="ghost" data-icon data-size="sm" onClick={onClose} aria-label="Close search"><X/></button>
      </div>
      <div role="listbox" id="destinations" aria-label="Destinations">
        {items.map(({ label, to, icon: Icon, detail }, index) =>
          <button type="button" id={"destination-" + index} role="option" aria-selected={at === index}
            key={to} onMouseMove={() => highlight(index)} onClick={() => go(index)}>
            <Icon size={17}/><span>{label}{detail && <small>{detail}</small>}</span><ChevronRight size={15}/>
          </button>)}
        {!items.length && <p role="status">No matching destinations</p>}
      </div>
    </div>
  </dialog>;
}
