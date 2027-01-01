import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import LabelInput from "../../platform/apps/web/src/apollo/bencho/label-input";
import { LocalActions } from "./actions";

type Lead = { id: number; account: string; date: string; next: string };

export default function Scalar() {
  const [account, company] = useState("");
  const [next, setNext] = useState("");
  const [date, choose] = useState("");
  const [list, queue] = useState<Lead[]>([]);
  const [forward, order] = useState(true);
  const ready = !!account.trim() && !!date && !!next.trim();
  function add() {
    if (!ready) return;
    queue(rows => [...rows, { id: (rows.at(-1)?.id ?? 0) + 1, date, account: account.trim(), next: next.trim() }]);
    company(""); setNext(""); choose("");
  }
  const sorted = [...list].sort((a,b) => a.date.localeCompare(b.date) * (forward ? 1 : -1));
  const output = sorted.map(item => [item.date, item.account, item.next].join(" · ")).join("\n");
  return <section className="queue-room product-form">
    <header><h2>Follow-up queue</h2><span aria-live="polite">{list.length} planned</span></header>
    <LabelInput label="Company or alias" maxLength={100} autoComplete="off" value={account} onChange={company}/>
    <LabelInput label="Next action" maxLength={180} autoComplete="off" value={next} onChange={setNext}/>
    <div className="queue-add">
      <label>Follow up on<input type="date" className="orbit-field" value={date} max="9999-12-31" onChange={e => choose(e.target.value)}/></label>
      <button className="orbit-button" disabled={!ready} onClick={add}><Plus size={15}/>Add</button>
    </div>
    {sorted.length > 0 && <div className="queue-body">
      <button className="site-link" type="button" onClick={() => order(!forward)}>
        {forward ? <ArrowDown size={14}/> : <ArrowUp size={14}/>}{forward ? "Soonest first" : "Latest first"}
      </button>
      <ul>{sorted.map(lead => <li key={lead.id}>
        <time dateTime={lead.date}>{lead.date}</time>
        <div><strong>{lead.account}</strong><p>{lead.next}</p></div>
        <button aria-label={"Remove " + lead.account} className="orbit-button" data-icon data-variant="ghost"
          data-size="sm" onClick={() => queue(list.filter(l => l.id !== lead.id))}><X size={14}/></button>
      </li>)}</ul>
    </div>}
    <p>Plan a list to take to Scalar. Use aliases for private leads. This queue stays in the tab and sends no messages.</p>
    <LocalActions value={output} name="scalar-follow-ups.txt" copy="Copy queue"
      reset={() => {company("");setNext("");choose("");queue([]);order(true);}}/>
  </section>;
}
