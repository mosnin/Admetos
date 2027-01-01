import { useDestination } from "./destination";
import { useState } from "react";
import { ArrowRight, ArrowUpRight, BookOpen, PencilLine, Send, ShieldAlert } from "lucide-react";
import inventory from "../../../../integrations/mcp/inventory.json" with { type: "json" };
import labels from "../../../../packages/site-kit/tool-labels.json" with { type: "json" };

const effects = [
  { id: "read", title: "Read data", icon: BookOpen, note: "Check the records in scope. Even a read can reveal private data." },
  { id: "write", title: "Change data", icon: PencilLine, note: "Confirm the exact record, fields and intended change." },
  { id: "external", title: "External action", icon: Send, note: "Review the destination, what leaves the workspace and any charge." },
  { id: "destructive", title: "Destructive", icon: ShieldAlert, note: "Confirm the impact, recovery plan and responsible approver first." },
].map(effect => ({ ...effect, tools: inventory.tools.filter(t => t.effect === effect.id) }));

export default function Govern() {
  const { SetupLink, access } = useDestination();
  const [at, pick] = useState(0);
  const [name, choose] = useState("");
  const selected = effects[at]!;
  const tool = selected.tools.find(t => t.name === name) ?? selected.tools[0]!;
  return <section className="policy-room product-form">
    <header><h2>Review an action</h2><span>Admetos MCP</span></header>
    <div className="policy-choices" role="group" aria-label="Effect">
      {effects.map(({ icon: Icon, id, title, tools },i) => <button type="button" key={id} aria-pressed={at === i}
        onClick={() => { pick(i); choose(""); }}><Icon size={17}/>{title}<b>{tools.length}</b></button>)}
    </div>
    <p>{selected.note}</p>
    <label>Tool<select className="orbit-field" value={tool.name} onChange={e => choose(e.currentTarget.value)}>
      {selected.tools.map(t => <option value={t.name} key={t.name}>{t.app} · {labels[t.name as keyof typeof labels] || t.name}</option>)}
    </select></label>
    <dl className="policy-facts">
      <div><dt>Action</dt><dd>{labels[tool.name as keyof typeof labels] || tool.name}</dd></div>
      <div><dt>Scope</dt><dd><code>{tool.scopes.join(" · ") || "Check the live policy"}</code></dd></div>
      <div><dt>Eligible</dt><dd>{tool.audiences.join(", ")}</dd></div>
    </dl>
    <div className="product-hand">
      <SetupLink className="orbit-button" query={"?" + new URLSearchParams({view:"tools",app:tool.id,tool:tool.name})}>Inspect tool<ArrowRight size={15}/></SetupLink>
      <a className="site-link" href={access} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Manage access<ArrowUpRight size={15}/></a>
    </div>
    <small>Catalog only. Your installed apps and current permissions determine what you can run.</small>
  </section>;
}
