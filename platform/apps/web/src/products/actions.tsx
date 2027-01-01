import { useState } from "react";
import { useDestination } from "./destination";
import { Check, Download, FileText, LockKeyhole } from "lucide-react";
import { Copy } from "../apollo/components/Copy";
import { SegmentedControl } from "../apollo/components/SegmentedControl";
import LabelInput from "../apollo/bencho/label-input";
import { agentInstalls, type AgentId } from "../../../../packages/site-kit/src/agents";
import { brand } from "../../../../packages/site-kit/src/ecosystem";
import { ChecklistItem } from "../apollo/bencho/checklist";

export function SaveText({ content, name, label = "Save text" }: {
  content: string; name: string; label?: string;
}) {
  function save() {
    const url = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
  return <button type="button" className="orbit-button" data-size="sm" disabled={!content} onClick={save}>
    <Download size={15}/>{label}
  </button>;
}

export function LocalActions({ value, name, copy, reset }: {
  value: string; name: string; copy: string; reset: () => void;
}) {
  const { Save } = useDestination();
  return <footer className="product-end">
    {value && <details><summary><FileText size={14}/>Review text</summary><pre tabIndex={0}>{value}</pre></details>}
    <div className="product-hand">
      {value ? <><Copy label={copy} text={value}/><SaveText content={value} name={name}/></> :
        <span><LockKeyhole size={14}/>Only on this page</span>}
      <button className="orbit-button" type="button" data-variant="ghost" data-size="sm" onClick={reset}>Clear</button>
    </div>
    {Save && value && <Save name={name} text={value}/>}
  </footer>;
}

export function Direct({ id }: { id: "companyos" | "operate" }) {
  const [host, select] = useState<AgentId>("claude");
  const product = brand(id);
  const clients = agentInstalls(product);
  const item = clients?.find(c => c.id === host);
  if (!clients || !item || !product.mcp) return null;
  return <div className="direct-tool">
    <div className="product-hand">
      <SegmentedControl label="Connection instructions" options={clients.map(c => ({ value: c.id,
        label: c.id === "claude" ? "Claude Code" : c.id === "grok" ? "xAI API" : c.name }))}
        value={host} onChange={select}/>
    </div>
    <div className="product-terminal">
      <small>{item.language === "shell" ? "Run in your terminal" : "Merge into your server-side request"}</small>
      <pre tabIndex={0}><code>{item.command}</code></pre>
      <Copy text={item.command} label={item.language === "shell" ? "Copy command" : "Copy settings"}/>
    </div>
    <p>Check that your client shows <strong>{product.mcp}</strong> before you authorize access. This connection has its own login and permissions.</p>
  </div>;
}

export function Operate() {
  const { workspace } = useDestination();
  const [tab, choose] = useState<"setup" | "scope">("scope");
  const [task, setTask] = useState("");
  const [scope, setScope] = useState("");
  const [review, setReview] = useState("");
  const output = task.trim() && ["Work request", task.trim(),
    "", "Scope", scope.trim() || "Ask me to define the boundaries before starting.",
    "", "What to return", review.trim() || "Show me the proposed change for review.",
    "", "Ask before making a change outside this scope or sharing a result."].join("\n");
  return <section className="operate-room">
    <header><h2>{workspace ? "Draft a task" : "Work in Operate"}</h2>
      {!workspace && <nav aria-label="Operate">
        <button aria-pressed={tab === "scope"} onClick={() => choose("scope")}>Draft a task</button>
        <button aria-pressed={tab === "setup"} onClick={() => choose("setup")}>Connect</button>
      </nav>}
    </header>
    {tab === "setup" ? <Direct id="operate"/> : <div className="product-form">
      <LabelInput autoComplete="off" label="What needs to happen?" maxLength={160} value={task} onChange={setTask}/>
      <label>What can the worker use?<textarea className="orbit-field" rows={2} value={scope}
        maxLength={700} onChange={e => setScope(e.target.value)} placeholder="Include only approved resources."/></label>
      <LabelInput autoComplete="off" label="What should come back?" maxLength={200} value={review} onChange={setReview}/>
      <p>Copy this into a task in Operate when it’s ready. Nothing is assigned here.</p>
      <LocalActions value={output} name="operate-task.txt" copy="Copy task"
        reset={() => { setTask(""); setScope(""); setReview(""); }}/>
    </div>}
  </section>;
}

export function Company() {
  const { workspace, localArtwork } = useDestination();
  const [decision, write] = useState("");
  const [why, explain] = useState("");
  const [owner, assign] = useState("");
  const note = decision.trim() && [
    "Decision",decision.trim(),"","Reason",why.trim() || "To discuss",
    "", "Follow-up owner",owner.trim() || "Unassigned",
  ].join("\n");
  return <section className="decision-room">
    {!workspace && !localArtwork && <div className="decision-cover"><img src="/editorial/scene-2.jpg" alt=""/><span>Company OS</span></div>}
    <div className="product-form">
      <h2>Record a decision</h2>
      <LabelInput label="What did the team decide?" value={decision} maxLength={200} autoComplete="off" onChange={write}/>
      <label>Reason<textarea rows={2} className="orbit-field" placeholder="What evidence changed the plan?" maxLength={900}
        value={why} onChange={e => explain(e.target.value)}/></label>
      <LabelInput label="Follow-up owner" value={owner} autoComplete="off" maxLength={100} onChange={assign}/>
      <p>Draft privately, then paste the note into Company OS. {workspace ? "This won’t change records there." : <>For a direct assistant connection, <a href="#direct">choose a client</a>.</>}</p>
      <LocalActions value={note} name="company-decision.txt" copy="Copy decision"
        reset={() => { write(""); explain(""); assign(""); }}/>
    </div>
  </section>;
}

const evidence = ["The change meets the requirement", "Someone reviewed the interface",
  "Evidence is attached", "The release owner approved the change"];
export function Symbolic() {
  const [marked, note] = useState<boolean[]>([]);
  const [change, name] = useState("");
  const [evidenceNote, cite] = useState("");
  const remaining = evidence.filter((_,i) => !marked[i]);
  const text = change.trim() && [
    "Release review", change.trim(), "", ...evidence.map((v,i) => (marked[i] ? "[x] " : "[ ] ") + v),
    "", "Evidence", evidenceNote.trim() || "Missing", "", "Personal checklist. Confirm actual sign-off in Symbolic.",
  ].join("\n");
  return <section className="release-room product-form">
    <header><h2>Release review</h2>
      <span aria-live="polite">{remaining.length ? remaining.length + " open" : "All marked"}</span></header>
    <LabelInput label="Change under review" value={change} maxLength={160} onChange={name} autoComplete="off"/>
    <div className="connect-checklist">{evidence.map((label,i) =>
      <ChecklistItem key={label} label={label} on={!!marked[i]} toggle={() => note(old => evidence.map((_,n) => n === i ? !old[n] : !!old[n]))}/>
    )}</div>
    <label>Evidence reference<textarea className="orbit-field" rows={2} value={evidenceNote}
      onChange={e => cite(e.target.value)} placeholder="Record a review or build reference." maxLength={500}/></label>
    <p><Check size={14}/> Mark only what you’ve verified. This personal list cannot approve or publish a release.</p>
    <LocalActions value={text} name="symbolic-review.txt" copy="Copy review"
      reset={() => { note([]); name(""); cite(""); }}/>
  </section>;
}
