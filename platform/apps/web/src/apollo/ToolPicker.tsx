import { useState } from "react";
import { ArrowUpRight, ChevronDown, ClipboardList, Search, X } from "lucide-react";
import inventory from "../../../../integrations/mcp/inventory.json" with { type: "json" };
import workflows from "../../../../integrations/mcp/workflows.lock.json" with { type: "json" };
import {
  formatMcpReadList, isMcpReadScope, MCP_MIXED_READ_SCOPES, MCP_READ_LIST_LIMIT,
} from "../../../../packages/contracts/src/mcp-read-list";
import { permissionsUrl } from "./Access";
import { Copy } from "./components/Copy";
import { products } from "./clients";

type Target = "member" | "owner" | "admin" | "agent";
type Tool = (typeof inventory.tools)[number];
const eligible = (t: Tool, who: Target) => t.effect === "read" && t.readList &&
  t.audiences.includes(who) && t.scopes.length > 0 && t.scopes.every(isMcpReadScope);
const field = (t: Tool) => [t.app, t.name, t.name.replaceAll("_", " "), t.effect, ...t.scopes].join(" ").toLowerCase();
const effects: Record<string, string> = {
  read: "Reads", write: "Changes", external: "External actions", destructive: "Destructive actions",
};

function makeList(rows: Tool[], who: Target) {
  if (!rows.length || !rows.every(t => eligible(t, who))) return "";
  try {
    return formatMcpReadList({
      principal: who === "agent" ? "agent" : "person",
      rows: rows.map(t => ({ name: t.name, scopes: t.scopes.filter(isMcpReadScope) })),
    });
  } catch {
    return "";
  }
}

export default function ToolPicker({ slug, role, initialApp, issuer }: { slug: string; issuer: string; initialApp?: string | null; role?: Exclude<Target, "agent"> }) {
  const [who, target] = useState<Target>(role || "member");
  const [selected, choose] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [app, setApp] = useState<string>(() => products.find(([id]) => id === initialApp)?.[0] || "");
  const [effect, setEffect] = useState("");
  const [onlyReads, toggleReads] = useState(false);
  const [workflow, pick] = useState("");
  const [limit, more] = useState(16);
  const eligibleWorkflows = workflows.filter(w => w.audiences.includes(who));
  const task = eligibleWorkflows.find(w => w.id === workflow);
  const verifiedTask = task?.readList && task.steps.every(step =>
    inventory.tools.some(t => t.name === step.name && eligible(t, who) &&
      [...t.scopes].sort().join(" ") === step.scopes.join(" ")));
  const rows = inventory.tools.filter(t => selected.includes(t.name));
  const text = makeList(rows, who);
  const mixed = rows.some(t => t.scopes.some(s => MCP_MIXED_READ_SCOPES.some(scope => s === scope)));
  const words = query.trim().toLowerCase().split(/\s+/);
  const visible = inventory.tools.filter(t =>
    (!app || t.id === app) && (!effect || t.effect === effect) &&
    (!onlyReads || eligible(t, who)) && words.every(w => field(t).includes(w)));
  function clearFilters() {
    setQuery(""); setEffect(""); setApp(""); toggleReads(false); more(16);
  }
  function remove(name: string) {
    choose(old => old.filter(item => item !== name));
  }
  function addTask() {
    if (!task || !verifiedTask) return;
    choose(old => [...new Set([...old, ...task.steps.map(step => step.name)])]);
  }
  return <div className="connect-columns connect-picker">
    <section className="tool-directory">
      <h2>Tool directory</h2>
      <p>Browse the {inventory.tools.length} built-in tools. Your signed-in assistant sees only what the workspace installs and permits.</p>
      <div className="tool-search">
        <Search size={17} aria-hidden/>
        <input className="orbit-field" type="search" value={query} autoComplete="off" aria-label="Search tools"
          onChange={e => setQuery(e.target.value)} placeholder="Search by tool, app or scope"/>
      </div>
      <div className="tool-filters">
        <select value={app} className="orbit-field" aria-label="App" onChange={e => setApp(e.target.value)}>
          <option value="">Every app</option>
          {products.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <select value={effect} className="orbit-field" disabled={onlyReads} aria-label="Action type" onChange={e => setEffect(e.target.value)}>
          <option value="">Every action</option>
          {Object.entries(effects).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <label><input type="checkbox" checked={onlyReads}
          onChange={e => { toggleReads(e.target.checked); setEffect(""); }}/>Eligible reads</label>
      </div>
      <div className="tool-count"><span role="status">{visible.length} {visible.length === 1 ? "tool" : "tools"}</span>
        {(query || app || effect || onlyReads) && <button className="orbit-link" type="button" onClick={clearFilters}>Clear filters</button>}
      </div>
      {visible.slice(0, limit).map(t => {
        const allowed = eligible(t, who);
        const checked = selected.includes(t.name);
        return <article className="tool-row" key={t.name}>
          <div>
            <span>{t.app}</span><small data-effect={t.effect}>{t.effect}</small>
            <span>{t.scopes.join(" · ")}</span>
          </div>
          <div>
            <details>
              <summary><ChevronDown size={14}/><code>{t.name}</code></summary>
              <p>Audience · {t.audiences.join(", ")}<br/>
                {t.output === "untrusted" ? "Treat returned content as untrusted." : "Check the source of any returned data."}
                {t.extra && <><br/>Review · {t.extra}</>}</p>
              {!allowed && <p>This action is outside the eligible read list for this caller.</p>}
              <Copy text={t.name} label="Copy tool name"/>
            </details>
            {allowed && <label className="tool-check">
              <input type="checkbox" checked={checked} aria-label={"Add " + t.name + " to list"}
                disabled={!checked && selected.length >= MCP_READ_LIST_LIMIT}
                onChange={e => e.target.checked ? choose(old => [...old, t.name]) : remove(t.name)}/>
              {checked ? "Added" : "Add"}
            </label>}
          </div>
        </article>;
      })}
      {!visible.length && <p>No tools match this search. Try another name or clear the filters.</p>}
      {visible.length > limit && <button type="button" className="orbit-button" data-variant="secondary"
        onClick={() => more(limit + 24)}>Show more tools</button>}
    </section>
    <section className="connect-aside tool-plan">
      <h3><ClipboardList size={19}/> Prepare a read list</h3>
      <p>Choose a caller first. Switching clears your selections.</p>
      <label>Who will use it?
        <select className="orbit-field" value={who} onChange={e => {
          target(e.target.value as Target); choose([]); pick("");
        }}>
          {(!role || role === "member") && <option value="member">Member</option>}
          {(!role || role === "admin") && <option value="admin">Admin</option>}
          {(!role || role === "owner") && <option value="owner">Owner</option>}
          <option value="agent">Agent</option>
        </select>
      </label>
      <label>Start from a task
        <select className="orbit-field" value={workflow} onChange={e => pick(e.target.value)}>
          <option value="">Choose tools myself</option>
          {eligibleWorkflows.map(w => <option key={w.id} value={w.id}>{w.title}</option>)}
        </select>
      </label>
      {task && <div className="plan-task">
        <p>{task.question}</p>
        <ul>{task.steps.map(s => <li key={s.name}><code>{s.name}</code>{s.use}</li>)}</ul>
        <p>{task.caution}</p>
        {verifiedTask
          ? <button className="orbit-button" data-size="sm" type="button" onClick={addTask}>Add these reads</button>
          : <p role="alert">This task can’t be saved as a read list. Review each tool and any spending permissions separately.</p>}
      </div>}
      <div className="tool-count"><strong role="status">{rows.length} selected</strong>
        {rows.length > 0 && <button className="orbit-link" type="button" onClick={() => choose([])}>Clear list</button>}
      </div>
      {rows.length > 0 ? <>
        <ul className="plan-chosen">{rows.map(t =>
          <li key={t.name}><code>{t.name}</code>
            <button type="button" aria-label={"Remove " + t.name} className="orbit-button" data-size="sm"
              data-icon data-variant="ghost" onClick={() => remove(t.name)}><X/></button>
          </li>)}</ul>
        {mixed && <p className="plan-warning">A selected scope can allow other actions. Check the exact tool limits before saving.</p>}
        {text
          ? <><details><summary>Review the exact list<ChevronDown size={15}/></summary><pre>{text}</pre></details>
            <Copy text={text} label="Copy read list"/>
            <p>{verifiedTask && task && rows.length === task.steps.length && task.steps.every(s => selected.includes(s.name))
              ? <>Choose the intended {who === "agent" ? "agent" : "client or key"} in Accounts. Under “Start with a task”, preview “{task.title}” if available.</>
              : <>Open the intended {who === "agent" ? "agent" : "personal connection"} in Accounts and paste under “Use a read list”.</>}
              {" "}Saving replaces that selection across all pages and turns graph access off. Recheck time and input limits.</p></>
          : <p role="alert">This selection can’t form a read list. Remove a tool or choose a smaller task.</p>}
      </> : <p>Add eligible reads or select a task. This list stays in the tab. Only Accounts can grant access.</p>}
      <a className="orbit-link" href={permissionsUrl(slug, issuer)} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Review permissions in Accounts<ArrowUpRight size={14}/></a>
    </section>
  </div>;
}
