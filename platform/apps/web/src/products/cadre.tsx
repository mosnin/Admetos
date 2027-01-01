import { useDestination } from "./destination";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import workflows from "../../../../integrations/mcp/workflows.lock.json" with { type: "json" };
import { firstPrompt } from "../apollo/task-prompt";
import { Copy } from "../apollo/components/Copy";
import { SegmentedControl } from "../apollo/components/SegmentedControl";
const tasks = workflows.filter(t => t.audiences.includes("agent"));

export default function Cadre() {
  const { SetupLink } = useDestination();
  const [selected, choose] = useState("file-discussion");
  const task = tasks.find(t => t.id === selected) ?? tasks[0]!;
  const [view, select] = useState<"steps" | "prompt">("steps");
  const prompt = firstPrompt(task);
  return <section className="cadre-room product-form">
    <header><h2>Brief a worker</h2><span>Read only</span></header>
    <label>Admetos task<select className="orbit-field" value={task.id} onChange={e => choose(e.target.value)}>
      {tasks.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
    </select></label>
    <h3>{task.question}</h3>
    <SegmentedControl label="Assignment" value={view} onChange={select}
      options={[{value:"steps",label:"Required reads"},{value:"prompt",label:"Instructions"}]}/>
    {view === "steps" ? <ol className="cadre-plan">{task.steps.map((step,i) =>
      <li key={step.name}><b>{i+1}</b><div><code>{step.name}</code><p>{step.use}</p></div></li>
    )}</ol> : <pre key={selected} tabIndex={0}>{prompt}</pre>}
    <small>Review the worker’s access first. Copying a brief starts no work.</small>
    <div className="product-hand">
      <Copy text={prompt} label="Copy brief"/>
      <SetupLink className="site-link" query={"?view=tasks&task=" + task.id}>Check access<ChevronRight size={15}/></SetupLink>
    </div>
  </section>;
}
